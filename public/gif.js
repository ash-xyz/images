"use strict";

// Reads and writes GIFs. Runs in a worker, and only loads once there's a GIF.

onmessage = ({ data: { id, decode, frame } }) => {
    try {
        if (decode) {
            const gif = readGIF(new Uint8Array(decode));
            postMessage({ id, result: gif }, gif ? gif.frames.map((f) => f.pixels.buffer) : []);
        } else {
            const result = writeFrame(frame);
            postMessage({ id, result }, [result.buffer]);
        }
    } catch {
        postMessage({ id });
    }
};

/* ---------- reading ----------
   Frames stay as palette indexes, a quarter of the memory of full colour.
   The page turns them into pixels as they play. Times are in 1/100s. */
const MOST = 2 ** 30; // pixels over all frames; a tiny file can claim any size

function readGIF(b) {
    if (b[0] !== 0x47 || b[1] !== 0x49 || b[2] !== 0x46) throw new Error("not a GIF");
    const u16 = (p) => b[p] | (b[p + 1] << 8);
    const palette = (p, n) => {
        const colors = new Uint32Array(256); // 0xAABBGGRR; missing entries stay clear
        for (let i = 0; i < n; i++, p += 3) {
            colors[i] = (0xff000000 | (b[p + 2] << 16) | (b[p + 1] << 8) | b[p]) >>> 0;
        }
        return colors;
    };
    let w = u16(6);
    let h = u16(8);
    let p = 13;
    let shared = new Uint32Array(256);
    if (b[10] & 0x80) {
        const n = 2 << (b[10] & 7);
        shared = palette(p, n);
        p += n * 3;
    }
    const skip = () => {
        while (p < b.length && b[p]) p += b[p] + 1;
        p++;
    };

    const frames = [];
    let size = 0;
    let control = { delay: 0, disposal: 0, clear: -1 };
    while (p < b.length) {
        const block = b[p++];
        if (block === 0x21) {
            if (b[p++] === 0xf9) {
                const flags = b[p + 1];
                control = { delay: u16(p + 2), disposal: (flags >> 2) & 7, clear: flags & 1 ? b[p + 4] : -1 };
            }
            skip();
        } else if (block === 0x2c) {
            const f = { x: u16(p), y: u16(p + 2), w: u16(p + 4), h: u16(p + 6), disposal: control.disposal };
            const flags = b[p + 8];
            p += 9;
            f.colors = shared.slice();
            if (flags & 0x80) {
                const n = 2 << (flags & 7);
                f.colors = palette(p, n);
                p += n * 3;
            }
            if (control.clear >= 0) f.colors[control.clear] = 0;
            f.delay = control.delay < 2 ? 10 : control.delay; // as browsers do
            const min = b[p++];
            size += f.w * f.h;
            if (min > 8 || size > MOST) return null; // not a real GIF
            const from = p;
            skip();
            const packed = new Uint8Array(p - from);
            let n = 0;
            for (let q = from; q < b.length && b[q]; q += b[q] + 1) {
                const part = b.subarray(q + 1, q + 1 + b[q]);
                packed.set(part, n);
                n += part.length;
            }
            f.pixels = unpack(packed.subarray(0, n), min, f.w * f.h);
            if (flags & 0x40) f.pixels = uninterlace(f.pixels, f.w, f.h);
            w = w || f.w;
            h = h || f.h;
            frames.push(f);
            control = { delay: 0, disposal: 0, clear: -1 };
        } else if (block === 0x3b) {
            break;
        }
    }
    let total = 0;
    const starts = frames.map((f) => (total += f.delay) - f.delay);
    return { w, h, frames, starts, total };
}

function uninterlace(from, w, h) {
    const to = new Uint8Array(from.length);
    let row = 0;
    for (const [start, step] of [[0, 8], [4, 8], [2, 4], [1, 2]]) {
        for (let y = start; y < h; y += step, row++) to.set(from.subarray(row * w, (row + 1) * w), y * w);
    }
    return to;
}

const prefix = new Uint16Array(4096);
const suffix = new Uint8Array(4096);
const length = new Uint16Array(4096);

function unpack(data, min, n) {
    const out = new Uint8Array(n);
    const clear = 1 << min;
    for (let i = 0; i < clear; i++) {
        suffix[i] = i;
        length[i] = 1;
    }
    let size = min + 1;
    let next = clear + 2;
    let prev = -1;
    let buffer = 0;
    let bits = 0;
    let p = 0;
    let o = 0;
    while (o < n) {
        while (bits < size) {
            if (p >= data.length) return out; // cut short: keep what there is
            buffer |= data[p++] << bits;
            bits += 8;
        }
        const code = buffer & ((1 << size) - 1);
        buffer >>>= size;
        bits -= size;
        if (code === clear) {
            size = min + 1;
            next = clear + 2;
            prev = -1;
            continue;
        }
        if (code === clear + 1 || code > next || (prev < 0 && code > clear)) break;
        if (prev < 0) {
            out[o++] = code;
            prev = code;
            continue;
        }
        // Strings are stored back to front.
        let q = code === next ? prev : code;
        let end = o + length[q];
        let k = end;
        while (q > clear) {
            if (--k < n) out[k] = suffix[q];
            q = prefix[q];
        }
        if (--k < n) out[k] = q;
        if (code === next) {
            if (end < n) out[end] = q;
            end++;
        }
        if (next < 4096) {
            prefix[next] = prev;
            suffix[next] = q;
            length[next] = length[prev] + 1;
            next++;
            if (next === 1 << size && size < 12) size++;
        }
        o = end;
        prev = code;
    }
    return out;
}

/* ---------- writing ----------
   One frame at a time, each with its own colours, so frames can be shared out
   between workers. Clear pixels mean "same as the last frame". */
function writeFrame({ pixels, x, y, w, h, delay, disposal }) {
    const { colors, indexes } = reduce(new Uint32Array(pixels));
    const clear = colors.length;
    let bits = 2;
    while (1 << bits < clear + 1) bits++;

    const packed = pack(indexes, bits);
    const table = 3 << bits;
    const out = new Uint8Array(8 + 10 + table + 1 + packed.length + Math.ceil(packed.length / 255) + 1);
    out.set([
        0x21, 0xf9, 4, (disposal << 2) | 1, delay & 255, delay >> 8, clear, 0,
        0x2c, x & 255, x >> 8, y & 255, y >> 8, w & 255, w >> 8, h & 255, h >> 8, 0x80 | (bits - 1),
    ]);
    colors.forEach((c, i) => out.set([c & 255, (c >> 8) & 255, (c >> 16) & 255], 18 + i * 3));
    let p = 18 + table;
    out[p++] = bits;
    for (let i = 0; i < packed.length; i += 255) {
        const part = packed.subarray(i, i + 255);
        out[p++] = part.length;
        out.set(part, p);
        p += part.length;
    }
    return out;
}

const HASH = 8192;
const keys = new Int32Array(HASH);
const values = new Uint16Array(HASH);

function pack(indexes, min) {
    const out = new Uint8Array(indexes.length * 1.5 + 64);
    const clear = 1 << min;
    let size = min + 1;
    let next = clear + 2;
    let buffer = 0;
    let bits = 0;
    let o = 0;
    const emit = (code) => {
        buffer |= code << bits;
        bits += size;
        while (bits >= 8) {
            out[o++] = buffer;
            buffer >>>= 8;
            bits -= 8;
        }
    };
    keys.fill(-1);
    emit(clear);
    let run = indexes[0];
    for (let i = 1; i < indexes.length; i++) {
        const c = indexes[i];
        const key = (run << 8) | c;
        let slot = Math.imul(key, 0x9e3779b1) >>> 19;
        while (keys[slot] !== key && keys[slot] !== -1) slot = (slot + 1) & (HASH - 1);
        if (keys[slot] === key) {
            run = values[slot];
            continue;
        }
        emit(run);
        run = c;
        if (next < 4096) {
            keys[slot] = key;
            values[slot] = next;
            if (next === 1 << size) size++;
            next++;
        } else {
            emit(clear);
            keys.fill(-1);
            size = min + 1;
            next = clear + 2;
        }
    }
    emit(run);
    if (next === 1 << size && size < 12) size++;
    emit(clear + 1);
    if (bits) out[o++] = buffer;
    return out.subarray(0, o);
}

// At most 255 colours, leaving one for clear.
function reduce(pixels) {
    return exact(pixels) || nearest(pixels);
}

function exact(pixels) {
    const indexes = new Uint8Array(pixels.length);
    const seen = new Int32Array(1024).fill(-1);
    const at = new Uint8Array(1024);
    const colors = [];
    const clear = [];
    for (let i = 0; i < pixels.length; i++) {
        const c = pixels[i] & 0xffffff;
        if (pixels[i] >>> 31 === 0) {
            clear.push(i);
            continue;
        }
        let slot = Math.imul(c, 0x9e3779b1) >>> 22;
        while (seen[slot] !== c && seen[slot] !== -1) slot = (slot + 1) & 1023;
        if (seen[slot] === -1) {
            if (colors.length === 255) return null;
            seen[slot] = c;
            at[slot] = colors.length;
            colors.push(c);
        }
        indexes[i] = at[slot];
    }
    for (const i of clear) indexes[i] = colors.length;
    return { colors, indexes };
}

// Keep splitting the group of colours with the most spread.
const count = new Float64Array(65536);
const sums = [0, 1, 2].map(() => new Float64Array(65536));
const group = new Uint8Array(65536);

function nearest(pixels) {
    const bin = (c) => ((c & 0xf8) << 8) | ((c >> 5) & 0x7e0) | ((c >> 19) & 0x1f);
    count.fill(0);
    for (const s of sums) s.fill(0);
    const used = [];
    for (let i = 0; i < pixels.length; i++) {
        const c = pixels[i];
        if (c >>> 31 === 0) continue;
        const k = bin(c);
        if (!count[k]++) used.push(k);
        sums[0][k] += c & 255;
        sums[1][k] += (c >> 8) & 255;
        sums[2][k] += (c >> 16) & 255;
    }
    const measure = (bins) => {
        const g = { bins, spread: 0, axis: 0, mean: [0, 0, 0] };
        let n = 0;
        for (const k of bins) n += count[k];
        let widest = -1;
        for (let a = 0; a < 3; a++) {
            const s = sums[a];
            let sum = 0;
            let squares = 0;
            for (const k of bins) {
                sum += s[k];
                squares += (s[k] * s[k]) / count[k];
            }
            const spread = squares - (sum * sum) / n;
            g.mean[a] = sum / n;
            g.spread += spread;
            if (spread > widest) {
                widest = spread;
                g.axis = a;
            }
        }
        if (bins.length < 2) g.spread = 0;
        return g;
    };
    const groups = [measure(used)];
    while (groups.length < 255) {
        let pick = 0;
        for (let i = 1; i < groups.length; i++) if (groups[i].spread > groups[pick].spread) pick = i;
        const { bins, axis, mean, spread } = groups[pick];
        if (spread < 1e-6) break;
        const low = [];
        const high = [];
        for (const k of bins) (sums[axis][k] / count[k] <= mean[axis] ? low : high).push(k);
        if (!low.length || !high.length) {
            groups[pick].spread = 0;
            continue;
        }
        groups[pick] = measure(low);
        groups.push(measure(high));
    }
    const colors = groups.map(({ bins, mean: [r, g, b] }, i) => {
        for (const k of bins) group[k] = i;
        return Math.round(r) | (Math.round(g) << 8) | (Math.round(b) << 16);
    });
    const indexes = new Uint8Array(pixels.length);
    for (let i = 0; i < pixels.length; i++) {
        indexes[i] = pixels[i] >>> 31 === 0 ? colors.length : group[bin(pixels[i])];
    }
    return { colors, indexes };
}
