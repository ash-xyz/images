"use strict";

const $ = (id) => document.getElementById(id);
const canvas = $("canvas");
const ctx = canvas.getContext("2d");
const stage = $("stage");
const frame = $("frame");
const typing = $("typing");
const mirror = $("mirror");
const list = $("layers");

const LINE = 1.15; // line height, as a multiple of font size
const SNAP = 8; // screen pixels within which a drag sticks
const PREVIEW = 2560; // longest side of the copy we draw while editing
const GIF_SIDE = 1000; // longest side of a GIF made from a still background
const HINT = "#66b2a6"; // text nobody has typed over yet
const IOS = /iP(hone|ad|od)/.test(navigator.userAgent) ||
    (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

/* ---------- state ----------
   Units are pixels of the first image. y = 0 is the top of that image, so the
   caption bar sits at negative y and nothing moves when it comes and goes.
   Layers are plain objects, bottom first. Image pixels live in `asset`, which
   never changes, so a snapshot for undo is a shallow copy. */
let doc = { w: 0, h: 0, layers: [], sel: 0 };
let editing = false;
let scale = 1; // CSS pixels per unit
let nextId = 1;

const selected = () => doc.layers.find((l) => l.id === doc.sel);
const caption = (d = doc) => d.layers.find((l) => l.caption);
const isText = (l) => !!l && l.type === "text";

let history = [];
let at = -1;
let lastTag = "";
let lastTime = 0;

const clone = (d) => ({ ...d, layers: d.layers.map((l) => ({ ...l })) });

// Call after a change. Quick repeats with the same tag become one undo step.
function save(tag = "") {
    const now = performance.now();
    const merge = tag && tag === lastTag && now - lastTime < 600 && at === history.length - 1;
    history.length = merge ? at : at + 1;
    history.push(clone(doc));
    if (history.length > 100) history.shift();
    at = history.length - 1;
    lastTag = tag;
    lastTime = now;
    changed();
}

function changed() {
    keepDraft();
    unsent = null;
    if (!saving) $("save").textContent = "[save]";
}

function travel(step) {
    if (!history[at + step]) return;
    at += step;
    lastTag = "";
    const wasEditing = editing;
    editing = false;
    doc = clone(history[at]);
    const l = selected();
    if (wasEditing && isText(l)) edit(l);
    else typing.blur();
    changed();
    render();
}

/* ---------- text layout ---------- */
const font = (l, size) =>
    l.caption
        ? `700 ${size}px "Helvetica Neue", Helvetica, Arial, sans-serif`
        : `400 ${size}px Meme, Impact, sans-serif`;

const layouts = new Map();
const layoutKey = (l) => `${l.caption ? 1 : 0}|${l.size}|${l.w}|${l.text}`;

// The browser breaks the lines, so they match the textarea exactly.
function layout(l) {
    const key = layoutKey(l);
    let out = layouts.get(key);
    if (out) return out;

    const px = l.size * scale;
    mirror.style.font = font(l, px);
    mirror.style.lineHeight = LINE;
    mirror.style.width = l.w * scale + "px";
    out = []; // [text, index of its first character]
    const range = document.createRange();
    let base = 0;
    for (const para of l.text.split("\n")) {
        mirror.textContent = para;
        if (!para || mirror.offsetHeight < px * LINE * 1.5) {
            out.push([para, base]);
        } else {
            const node = mirror.firstChild;
            let start = 0;
            let top = null;
            let i = 0;
            for (const ch of para) {
                range.setStart(node, i);
                range.setEnd(node, i + ch.length);
                const rects = range.getClientRects();
                if (rects.length) {
                    const y = rects[rects.length - 1].top;
                    if (top === null) top = y;
                    else if (y > top + px * LINE * 0.5) {
                        out.push([para.slice(start, i).trimEnd(), base + start]);
                        start = i;
                        top = y;
                    }
                }
                i += ch.length;
            }
            out.push([para.slice(start), base + start]);
        }
        base += para.length + 1;
    }
    if (layouts.size > 300) layouts.clear();
    layouts.set(key, out);
    return out;
}

const heightOf = (l) => (isText(l) ? layout(l).length * l.size * LINE : l.h);

// Keeps the caption in its bar and returns the bar's height.
function barHeight(d = doc) {
    const c = caption(d);
    if (!c) return 0;
    c.x = d.w * 0.03;
    c.w = d.w * 0.94;
    const h = Math.round(heightOf(c) + c.size * 0.8);
    c.y = -h + c.size * 0.4;
    return h;
}

/* ---------- drawing ---------- */
function drawText(c, l) {
    const lines = layout(l);
    c.font = font(l, l.size);
    c.textAlign = "center";
    c.textBaseline = "alphabetic";
    if ("textRendering" in c) c.textRendering = "geometricPrecision";
    const m = c.measureText("x");
    const up = m.fontBoundingBoxAscent;
    const first = l.y + (l.size * LINE - up - m.fontBoundingBoxDescent) / 2 + up;
    const x = l.x + l.w / 2;
    if (l.outline) {
        c.lineJoin = "round";
        c.lineWidth = l.size * 0.14;
        c.strokeStyle = l.color === "#ffffff" && !l.fresh ? "#000000" : "#ffffff";
        lines.forEach(([t], i) => c.strokeText(t, x, first + i * l.size * LINE));
    }
    c.fillStyle = l.fresh ? HINT : l.color;
    lines.forEach(([t], i) => c.fillText(t, x, first + i * l.size * LINE));
}

// Used for both the screen and the export.
function paint(c, s, bar, pixels, d = doc) {
    if (bar) {
        c.setTransform(s, 0, 0, s, 0, 0);
        c.fillStyle = "#ffffff";
        c.fillRect(0, 0, d.w, bar);
    }
    paintLayers(c, s, bar, pixels, d.layers);
}

function paintLayers(c, s, bar, pixels, layers) {
    c.setTransform(s, 0, 0, s, 0, bar * s);
    c.imageSmoothingQuality = "high";
    for (const l of layers) {
        if (isText(l)) drawText(c, l);
        else c.drawImage(pixels(l.asset), l.x, l.y, l.w, l.h);
    }
}

function paintScreen(bar) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    paint(ctx, scale * (devicePixelRatio || 1), bar, (a) => a.preview);
}

let queued = false;
function render() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
        queued = false;
        draw();
    });
}

function draw() {
    const open = doc.layers.length > 0;
    $("empty").hidden = open;
    $("editor").hidden = $("file-actions").hidden = !open;
    if (!open) return;

    let bar = barHeight();
    const narrow = innerWidth <= 700;
    const room = narrow
        ? innerHeight * 0.6
        : innerHeight - (stage.getBoundingClientRect().top + scrollY) - 24;
    const fit = Math.min(
        $("stage-wrap").clientWidth / doc.w,
        Math.max(room, 240) / (doc.h + bar),
        Math.max(1, 480 / doc.w)
    );
    if (fit !== scale) {
        scale = fit;
        bar = barHeight();
    }
    const dpr = devicePixelRatio || 1;
    const w = Math.round(doc.w * scale * dpr);
    const h = Math.round((doc.h + bar) * scale * dpr);
    if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        stage.style.width = w / dpr + "px";
        stage.style.height = h / dpr + "px";
    }
    playGIFs();
    paintScreen(bar);
    placeFrame(bar);
    drawTools();
    drawLayers();
}

function placeFrame(bar) {
    const l = selected();
    frame.hidden = !l;
    drawGuides(bar);
    typing.hidden = !editing;
    if (!l) return;
    const x = l.x * scale;
    const y = (l.y + bar) * scale;
    const w = l.w * scale;
    const h = heightOf(l) * scale;
    frame.style.transform = `translate(${x}px, ${y}px)`;
    frame.style.width = w + "px";
    frame.style.height = h + "px";
    frame.dataset.handles = l.base || l.caption ? "none" : l.type;
    if (editing) {
        typing.style.font = font(l, l.size * scale);
        typing.style.lineHeight = LINE;
        typing.style.width = w + "px";
        // Impact is taller than its line; without the slack the textarea scrolls.
        typing.style.height = h + l.size * scale * 0.3 + "px";
        typing.style.transform = `translate(${x}px, ${y}px)`;
    }
}

function drawGuides(bar) {
    const px = (n) => n * scale + "px";
    $("guides").replaceChildren(...(drag?.guides || []).map(({ axis, at, from, to }) => {
        const div = document.createElement("div");
        const s = div.style;
        if (axis === "x") [s.left, s.top, s.width, s.height] = [px(at - 0.5 / scale), px(from + bar), "1px", px(to - from)];
        else [s.left, s.top, s.width, s.height] = [px(from), px(at + bar - 0.5 / scale), px(to - from), "1px"];
        return div;
    }));
}

/* ---------- playing GIFs ----------
   Each GIF has one canvas, moved on to whichever frame is due. */
class Player {
    constructor(gif) {
        this.gif = gif;
        this.canvas = document.createElement("canvas");
        this.canvas.width = gif.w;
        this.canvas.height = gif.h;
        this.ctx = this.canvas.getContext("2d");
        this.image = this.ctx.createImageData(gif.w, gif.h);
        this.pixels = new Uint32Array(this.image.data.buffer);
        this.at = -1;
        this.under = null; // what a "restore previous" frame covered
    }

    // Frames build on each other, so going back means starting over.
    show(i) {
        if (i === this.at) return false;
        if (i < this.at) {
            this.pixels.fill(0);
            this.at = -1;
        }
        while (this.at < i) this.next();
        this.ctx.putImageData(this.image, 0, 0);
        return true;
    }

    next() {
        const { gif, pixels } = this;
        const last = gif.frames[this.at];
        if (last && last.disposal === 2) {
            const right = Math.min(gif.w, last.x + last.w);
            const bottom = Math.min(gif.h, last.y + last.h);
            for (let y = last.y; y < bottom; y++) pixels.fill(0, y * gif.w + last.x, y * gif.w + right);
        } else if (last && last.disposal === 3) {
            pixels.set(this.under);
        }
        const f = gif.frames[++this.at];
        if (f.disposal === 3) this.under = pixels.slice();
        const w = Math.min(f.w, gif.w - f.x);
        const h = Math.min(f.h, gif.h - f.y);
        for (let y = 0; y < h; y++) {
            let from = y * f.w;
            let to = (f.y + y) * gif.w + f.x;
            for (let x = 0; x < w; x++, from++, to++) {
                const c = f.colors[f.pixels[from]];
                if (c) pixels[to] = c;
            }
        }
    }
}

const gifsIn = (d) => [...new Set(d.layers.map((l) => l.asset).filter((a) => a && a.gif))];

function frameAt(gif, time) {
    const t = time % gif.total;
    let i = gif.frames.length - 1;
    while (gif.starts[i] > t) i--;
    return i;
}

let playTimer;

// Shows the frames that are due, and comes back when the next one is.
function playGIFs() {
    clearTimeout(playTimer);
    const gifs = gifsIn(doc);
    if (!gifs.length) return false;
    const now = performance.now() / 10;
    let moved = false;
    let wait = Infinity;
    for (const { gif, player } of gifs) {
        const i = frameAt(gif, now);
        if (player.show(i)) moved = true;
        wait = Math.min(wait, gif.starts[i] + gif.frames[i].delay - (now % gif.total));
    }
    playTimer = setTimeout(() => {
        requestAnimationFrame(() => {
            if (doc.layers.length && playGIFs()) paintScreen(barHeight());
        });
    }, wait * 10);
    return moved;
}

/* ---------- toolbar and layer list ---------- */
function press(id, on, enabled) {
    $(id).setAttribute("aria-pressed", on);
    $(id).disabled = !enabled;
}

function drawTools() {
    const l = selected();
    const t = isText(l);
    $("smaller").disabled = $("bigger").disabled = !t;
    press("white", t && l.color === "#ffffff", t);
    press("black", t && l.color === "#000000", t);
    press("outline", t && l.outline, t);
    press("caption", !!caption(), true);
    const i = doc.layers.indexOf(l);
    $("up").disabled = !l || i === doc.layers.length - 1;
    $("down").disabled = !l || i === 0;
}

const rows = new Map();

function drawLayers() {
    const n = doc.layers.length;
    const seen = new Set();
    for (let k = 0; k < n; k++) {
        const l = doc.layers[n - 1 - k]; // top layer first
        seen.add(l.id);
        let li = rows.get(l.id);
        if (!li) {
            li = document.createElement("li");
            li.dataset.id = l.id;
            if (l.asset) li.append(l.asset.thumb);
            const name = document.createElement("button");
            name.type = "button";
            name.className = "name";
            li.append(name);
            if (!l.base) {
                const x = document.createElement("button");
                x.type = "button";
                x.className = "remove";
                x.textContent = "[x]";
                x.setAttribute("aria-label", "remove layer");
                li.append(x);
            }
            rows.set(l.id, li);
        }
        const label = isText(l) ? l.text.replace(/\s+/g, " ") || " " : l.base ? "background" : "image";
        const name = li.querySelector(".name");
        if (name.textContent !== label) name.textContent = label;
        li.classList.toggle("selected", l.id === doc.sel);
        li.classList.toggle("hint", !!l.fresh);
        if (list.children[k] !== li) list.insertBefore(li, list.children[k] || null);
    }
    for (const [id, li] of rows) {
        if (!seen.has(id)) {
            li.remove();
            rows.delete(id);
        }
    }
}

/* ---------- editing ---------- */
function edit(l, from = l.text.length, to = from) {
    doc.sel = l.id;
    editing = true;
    typing.hidden = false; // can't focus it while it's hidden
    if (typing.value !== l.text) typing.value = l.text;
    typing.focus({ preventScroll: true });
    if (l.fresh) typing.select();
    else typing.setSelectionRange(from, to);
    render();
}

function stopEditing() {
    if (!editing) return;
    editing = false;
    const l = selected();
    if (isText(l)) {
        const text = l.text.trimEnd();
        if (!text) {
            doc.layers = doc.layers.filter((o) => o !== l);
            doc.sel = 0;
            save();
        } else {
            l.text = text;
        }
    }
    typing.blur();
    render();
}

function select(id) {
    if (doc.sel !== id) stopEditing();
    doc.sel = id;
    render();
}

function remove(l) {
    if (!l || l.base) return;
    editing = false;
    typing.blur();
    doc.layers = doc.layers.filter((o) => o !== l);
    if (doc.sel === l.id) doc.sel = 0;
    save();
    render();
}

function moveLayer(l, to) {
    const from = doc.layers.indexOf(l);
    to = Math.max(0, Math.min(doc.layers.length - 1, to));
    if (from < 0 || from === to) return false;
    doc.layers.splice(from, 1);
    doc.layers.splice(to, 0, l);
    render();
    return true;
}

function textLayer(place) {
    const size = Math.max(12, Math.min(doc.w, doc.h) * 0.13);
    const h = size * LINE;
    const y = { top: doc.h * 0.03, bottom: doc.h * 0.97 - h, middle: (doc.h - h) / 2 }[place];
    return {
        id: nextId++, type: "text", text: "Text", fresh: true,
        x: doc.w * 0.05, y, w: doc.w * 0.9, size, color: "#ffffff", outline: true,
    };
}

function addText() {
    stopEditing();
    // Top, then bottom, then the middle.
    const texts = doc.layers.filter((l) => isText(l) && !l.caption);
    const mid = (l) => l.y + heightOf(l) / 2;
    const place = !texts.some((l) => mid(l) < doc.h / 3) ? "top"
        : !texts.some((l) => mid(l) > (doc.h * 2) / 3) ? "bottom" : "middle";
    const l = textLayer(place);
    doc.layers.push(l);
    doc.sel = l.id;
    save();
    edit(l);
}

function toggleCaption() {
    const old = caption();
    if (old) {
        const { size, y } = textLayer("top");
        Object.assign(old, { caption: false, size, y, x: doc.w * 0.05, w: doc.w * 0.9, color: "#ffffff", outline: true });
        save();
        render();
        return;
    }
    let l = selected();
    if (!isText(l)) {
        l = textLayer("top");
        doc.layers.push(l);
    }
    Object.assign(l, { caption: true, size: Math.max(12, doc.w * 0.07), color: "#000000", outline: false });
    doc.sel = l.id;
    save();
    edit(l);
}

function style(change, tag) {
    const l = selected();
    if (!isText(l)) return;
    change(l);
    save(tag);
    render();
}

const paintText = (color) => style((l) => (l.color = color));
const toggleOutline = () => style((l) => (l.outline = !l.outline));
const resizeText = (f) =>
    style((l) => {
        l.size = Math.max(8, Math.min(doc.w, l.size * f));
    }, "size" + doc.sel);

function startOver() {
    stopEditing();
    doc = { w: 0, h: 0, layers: [], sel: 0 };
    fail("");
    save(); // so undo brings the old one back
    render();
}

/* ---------- images in ---------- */
async function decode(blob) {
    try {
        return await createImageBitmap(blob);
    } catch {
        // SVGs, mostly. From a blob address, one with HTML inside can't be saved.
        const img = new Image();
        img.src = blob.type === "image/svg+xml"
            ? "data:image/svg+xml," + encodeURIComponent(await blob.text())
            : URL.createObjectURL(blob);
        try {
            await img.decode();
        } finally {
            URL.revokeObjectURL(img.src);
        }
        return img;
    }
}

function shrink(src, w, h) {
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    const x = c.getContext("2d");
    x.imageSmoothingQuality = "high";
    x.drawImage(src, 0, 0, c.width, c.height);
    return c;
}

async function load(blob) {
    const bytes = await blob.arrayBuffer(); // for the draft
    if (blob.type === "image/gif") {
        const gif = await gifWorker(0)({ decode: bytes });
        if (gif === null) throw new Error("not a real GIF"); // undefined may be a misnamed PNG
        if (gif && gif.frames.length > 1) {
            const player = new Player(gif);
            player.show(0);
            const { w, h } = gif;
            return { id: nextId++, blob, bytes, gif, player, preview: player.canvas, thumb: thumbnail(player.canvas, w, h), w, h };
        }
    }
    const src = await decode(blob);
    const w = src.naturalWidth || src.width;
    const h = src.naturalHeight || src.height;
    if (!w || !h) throw new Error("empty image");
    const f = Math.min(1, PREVIEW / Math.max(w, h));
    const preview = f < 1 ? shrink(src, w * f, h * f) : src;
    if (f < 1 && src.close) src.close(); // exporting decodes the original again
    return { id: nextId++, blob, bytes, preview, reduced: f < 1, thumb: thumbnail(preview, w, h), w, h };
}

function thumbnail(src, w, h) {
    const thumb = document.createElement("canvas");
    thumb.width = thumb.height = 56;
    const t = Math.min(56 / w, 56 / h);
    const c = thumb.getContext("2d");
    c.imageSmoothingQuality = "high";
    c.drawImage(src, (56 - w * t) / 2, (56 - h * t) / 2, w * t, h * t);
    return thumb;
}

function place(asset) {
    getEncoder(); // so it's ready by the time they save
    stopEditing();
    const l = { id: nextId++, type: "image", asset, x: 0, y: 0, w: asset.w, h: asset.h };
    if (!doc.layers.length) {
        l.base = true;
        doc = { w: asset.w, h: asset.h, layers: [l], sel: 0 };
        const t = textLayer("top");
        doc.layers.push(t);
        doc.sel = t.id;
        save();
        $("empty").hidden = true;
        $("editor").hidden = false; // so the text can take focus now
        edit(t);
    } else {
        const f = Math.min(1, (doc.w * 0.5) / asset.w, (doc.h * 0.5) / asset.h);
        l.w = asset.w * f;
        l.h = asset.h * f;
        l.x = (doc.w - l.w) / 2;
        l.y = (doc.h - l.h) / 2;
        doc.layers.push(l);
        doc.sel = l.id;
        save();
        render();
    }
}

function fail(message) {
    $("error").textContent = message;
    $("error").hidden = !message;
}

function addImages(files) {
    const images = [...files].filter((f) => f.type.startsWith("image/"));
    fail(images.length ? "" : "That isn't an image.");
    for (const f of images) {
        loading = loading
            .then(() => load(f))
            .then(place)
            .catch(() => fail("Couldn't open that image."));
    }
}

addEventListener("paste", (e) => {
    const data = e.clipboardData;
    if (editing && data.getData("text/plain")) return; // ordinary text paste
    const files = [...data.files];
    if (files.length) {
        e.preventDefault();
        addImages(files);
        // Browsers only copy a GIF's current frame.
        if (files[0].type === "image/png" && /<img[^>]+src=["'][^"']*\.gif/i.test(data.getData("text/html").slice(0, 5000))) {
            fail("That GIF was copied as a still. Save it and drop the file in to keep it moving.");
        }
    } else if (!editing) {
        fail("There's no image on the clipboard.");
    }
});

// For phones, which have no key to paste with.
async function pasteImage() {
    try {
        const files = [];
        for (const item of await navigator.clipboard.read()) {
            const type = item.types.find((t) => t.startsWith("image/"));
            if (type) files.push(await item.getType(type));
        }
        if (files.length) addImages(files);
        else fail("There's no image on the clipboard.");
    } catch {
        fail("Couldn't read the clipboard.");
    }
}

addEventListener("dragover", (e) => e.preventDefault());
addEventListener("drop", (e) => {
    e.preventDefault();
    addImages(e.dataTransfer.files);
});

$("file").addEventListener("change", (e) => {
    if (e.target.files.length) addImages(e.target.files);
    e.target.value = "";
});

/* ---------- images out ---------- */

// Starts a worker and returns a function that asks it things. The answer is
// undefined if it fails.
function service(file) {
    const worker = new Worker(file);
    const waiting = new Map();
    let n = 0;
    const answer = (id, result) => {
        waiting.get(id)?.(result);
        waiting.delete(id);
    };
    worker.onmessage = ({ data }) => answer(data.id, data.result);
    worker.onerror = () => [...waiting.keys()].forEach((id) => answer(id));
    return (question, transfer = []) =>
        new Promise((done) => {
            waiting.set(++n, done);
            worker.postMessage({ id: n, ...question }, transfer);
        });
}

// What to export: everything but the text nobody typed over.
function finished() {
    const d = clone(doc);
    d.layers = d.layers.filter((l) => !l.fresh);
    return d;
}

// Chrome runs toBlob in idle time and can sit on it for seconds, so images are
// encoded in a worker. toBlob is the fallback.
let encoder;
function getEncoder() {
    if (window.Worker && window.OffscreenCanvas) encoder ??= service("encode.js");
    return encoder;
}

async function encode(c, type) {
    const options = { type, quality: 0.92 }; // PNGs ignore the quality
    let blob;
    if (getEncoder()) {
        const bitmap = await createImageBitmap(c);
        blob = await encoder({ bitmap, options }, [bitmap]);
    }
    return blob || new Promise((done) => c.toBlob(done, type, options.quality));
}

// A photo is several times bigger as a PNG, and was a JPEG to begin with.
const photo = () => doc.layers.find((l) => l.base).asset.blob.type === "image/jpeg";

async function exportStill(type) {
    const d = finished();
    const bar = barHeight(d);
    const full = new Map();
    for (const { asset } of d.layers) {
        if (asset && asset.reduced && !full.has(asset)) full.set(asset, await decode(asset.blob));
    }
    const area = d.w * (d.h + bar);
    const s = IOS ? Math.min(1, Math.sqrt(16777216 / area)) : 1; // iOS canvas limit
    const c = document.createElement("canvas");
    c.width = Math.floor(d.w * s);
    c.height = Math.floor((d.h + bar) * s);
    paint(c.getContext("2d"), s, bar, (a) => full.get(a) || a.preview, d);
    for (const src of full.values()) if (src.close) src.close();
    const blob = await encode(c, type);
    if (!blob) throw new Error("export failed");
    return blob;
}

const gifWorkers = [];
const gifWorker = (i) => (gifWorkers[i] ??= service("gif.js"));

// When something changes, over one loop of the longest GIF: [time, how long].
function timeline(gifs) {
    const total = Math.max(...gifs.map((g) => g.total));
    const times = new Set();
    for (const g of gifs) {
        for (let loop = 0; loop < total; loop += g.total) {
            for (const start of g.starts) if (loop + start < total) times.add(loop + start);
        }
    }
    const kept = [];
    for (const t of [...times].sort((a, b) => a - b)) {
        // Browsers slow down frames shorter than 2/100s.
        if (!kept.length || (t - kept.at(-1) >= 2 && total - t >= 2)) kept.push(t);
    }
    return kept.map((t, i) => [t, (kept[i + 1] ?? total) - t]);
}

async function exportGIF(progress) {
    const d = finished();
    const bar = barHeight(d);
    const still = !d.layers.find((l) => l.base).asset.gif;
    const s = still ? Math.min(1, GIF_SIDE / Math.max(d.w, d.h + bar)) : 1;
    const w = Math.max(1, Math.round(d.w * s));
    const h = Math.max(1, Math.round((d.h + bar) * s));
    const surface = (options) => {
        const c = document.createElement("canvas");
        c.width = w;
        c.height = h;
        return c.getContext("2d", options);
    };

    // Everything between two GIFs never changes, so it's drawn only once.
    const parts = [];
    for (const l of d.layers) {
        if (l.asset && l.asset.gif) {
            parts.push({ l });
            continue;
        }
        if (!parts.length || parts.at(-1).l) parts.push({ c: surface() });
        paintLayers(parts.at(-1).c, s, bar, (a) => a.preview, [l]);
    }
    const gifs = gifsIn(d);
    const players = new Map(gifs.map((a) => [a, new Player(a.gif)]));
    const x = surface({ willReadFrequently: true });
    const compose = (time) => {
        x.setTransform(1, 0, 0, 1, 0, 0);
        x.clearRect(0, 0, w, h);
        for (const [a, player] of players) player.show(frameAt(a.gif, time));
        paint(x, s, bar, null, { w: d.w, layers: [] });
        for (const { l, c } of parts) {
            if (l) {
                paintLayers(x, s, bar, (a) => players.get(a).canvas, [l]);
            } else {
                x.setTransform(1, 0, 0, 1, 0, 0);
                x.drawImage(c.canvas, 0, 0);
            }
        }
        return new Uint32Array(x.getImageData(0, 0, w, h).data.buffer);
    };

    const frames = timeline(gifs.map((a) => a.gif));
    const crew = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));

    // Normally each frame holds only what changed. That can't turn a pixel
    // see-through again, so if one needs to, every frame is written whole.
    const write = async (whole) => {
        const chunks = [];
        const running = new Set();
        let before = null;
        let held = null; // the last frame, until we know how long it lasts
        const send = async () => {
            while (running.size >= crew) await Promise.race(running);
            const i = chunks.length;
            chunks.push(null);
            const job = gifWorker(i % crew)({ frame: held }, [held.pixels]).then((bytes) => {
                chunks[i] = bytes;
                running.delete(job);
            });
            running.add(job);
        };
        for (let k = 0; k < frames.length; k++) {
            const [time, delay] = frames[k];
            const now = compose(time);
            const box = before ? difference(before, now, w, h) : [0, 0, w, h];
            if (!box) {
                held.delay += delay;
                continue;
            }
            const [bx, by, bw, bh] = whole ? [0, 0, w, h] : box;
            const pixels = new Uint32Array(bw * bh);
            for (let y = 0, o = 0; y < bh; y++) {
                for (let i = (by + y) * w + bx, end = i + bw; i < end; i++, o++) {
                    if (!whole && now[i] >>> 31 === 0 && (!before || before[i] >>> 31)) {
                        await Promise.all(running);
                        return null;
                    }
                    pixels[o] = !whole && before && now[i] === before[i] ? 0 : now[i];
                }
            }
            if (held) await send();
            held = { pixels: pixels.buffer, x: bx, y: by, w: bw, h: bh, delay, disposal: whole ? 2 : 1 };
            before = now;
            progress(Math.round((k / frames.length) * 100));
        }
        await send();
        await Promise.all(running);
        return chunks;
    };
    const chunks = (await write(false)) || (await write(true));
    if (!chunks.every(Boolean)) throw new Error("export failed");
    const head = new Uint8Array([w & 255, w >> 8, h & 255, h >> 8, 0, 0, 0, 0x21, 0xff, 11]);
    const forever = new Uint8Array([3, 1, 0, 0, 0]);
    return new Blob(["GIF89a", head, "NETSCAPE2.0", forever, ...chunks, ";"], { type: "image/gif" });
}

// The box around every pixel that changed, or null if none did.
function difference(a, b, w, h) {
    let top = 0;
    let bottom = h - 1;
    const same = (y) => {
        for (let i = y * w, end = i + w; i < end; i++) if (a[i] !== b[i]) return false;
        return true;
    };
    while (top < h && same(top)) top++;
    if (top === h) return null;
    while (same(bottom)) bottom--;
    let left = w;
    let right = 0;
    for (let y = top; y <= bottom; y++) {
        const row = y * w;
        for (let x = 0; x < left; x++) if (a[row + x] !== b[row + x]) left = x;
        for (let x = w - 1; x > right; x--) if (a[row + x] !== b[row + x]) right = x;
    }
    right = Math.max(left, right);
    return [left, top, right - left + 1, bottom - top + 1];
}

let flashTimer;
function flash(word) {
    clearTimeout(flashTimer);
    $("copy").textContent = `[${word}]`;
    flashTimer = setTimeout(() => ($("copy").textContent = "[copy]"), 1500);
}

async function copyImage() {
    try {
        // Safari needs the promise handed over during the click itself.
        await navigator.clipboard.write([new ClipboardItem({ "image/png": exportStill("image/png") })]);
        fail("");
        flash(gifsIn(doc).length ? "copied one frame" : "copied"); // clipboards don't take GIFs
    } catch {
        fail("Couldn't copy the image. Save it instead.");
    }
}

let saving = false;
let unsent = null; // on iOS, a finished file waiting for another tap

async function saveImage() {
    if (saving) return;
    saving = true;
    try {
        let file = unsent;
        unsent = null;
        if (!file) {
            const moving = gifsIn(doc).length > 0;
            const blob = moving
                ? await exportGIF((n) => ($("save").textContent = `[saving ${n}%]`))
                : await exportStill(photo() ? "image/jpeg" : "image/png");
            const ending = { "image/gif": "gif", "image/jpeg": "jpg" }[blob.type] || "png";
            file = new File([blob], "meme." + ending, { type: blob.type });
        }
        if (IOS && navigator.canShare && navigator.canShare({ files: [file] })) await share(file);
        else download(file);
        fail("");
    } catch {
        fail("Couldn't save the image.");
    }
    saving = false;
    $("save").textContent = unsent ? "[share]" : "[save]";
}

function download(file) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(file);
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

async function share(file) {
    try {
        await navigator.share({ files: [file] });
    } catch (e) {
        // A long export outlives the tap that started it, so ask for another.
        if (e.name === "NotAllowedError") unsent = file;
        else if (e.name !== "AbortError") throw e;
    }
}

/* ---------- drafts ----------
   The current meme is kept in IndexedDB, to survive a refresh. Each open tab
   holds a lock on its own draft, so two tabs never write to the same one. */
let db = null;
let draft = null;
const kept = new Set(); // ids of the images already stored

const result = (request) =>
    new Promise((done, failed) => {
        request.onsuccess = () => done(request.result);
        request.onerror = () => failed(request.error);
    });
const blobsOf = (id) => IDBKeyRange.bound([id], [id, []]);

// Runs on every change. Images are only stored once, so it's a tiny write.
function keepDraft() {
    if (!draft) return;
    try {
        const tx = db.transaction(["drafts", "blobs"], "readwrite");
        tx.onabort = () => kept.clear();
        const drafts = tx.objectStore("drafts");
        const blobs = tx.objectStore("blobs");
        const used = new Set();
        const layers = doc.layers.map((l) => {
            if (!l.asset) return l;
            const { id, blob, bytes } = l.asset;
            used.add(id);
            if (!kept.has(id)) blobs.put({ type: blob.type, bytes }, [draft, id]);
            kept.add(id);
            return { ...l, asset: id };
        });
        for (const id of kept) {
            if (!used.has(id)) {
                blobs.delete([draft, id]);
                kept.delete(id);
            }
        }
        if (layers.length) drafts.put({ time: Date.now(), w: doc.w, h: doc.h, sel: doc.sel, layers }, draft);
        else drafts.delete(draft);
        tx.commit(); // don't wait around, the page may be closing
    } catch {
        // Losing the draft is no reason to interrupt.
    }
}

// True if no other tab has it. Held until this tab goes away.
const hold = (id) =>
    new Promise((done) => {
        navigator.locks
            .request("draft-" + id, { ifAvailable: true }, (lock) => {
                done(!!lock);
                return lock && new Promise(() => {});
            })
            .catch(() => done(false));
    });

function dropDraft(id) {
    const tx = db.transaction(["drafts", "blobs"], "readwrite");
    tx.objectStore("drafts").delete(id);
    tx.objectStore("blobs").delete(blobsOf(id));
}

async function restoreDraft() {
    const opening = indexedDB.open("images", 1);
    opening.onupgradeneeded = () => {
        opening.result.createObjectStore("drafts");
        opening.result.createObjectStore("blobs");
    };
    db = await result(opening);
    const drafts = db.transaction("drafts").objectStore("drafts");
    const [ids, saved] = await Promise.all([result(drafts.getAllKeys()), result(drafts.getAll())]);
    const byId = new Map(ids.map((id, i) => [id, saved[i]]));
    const others = ids.sort((a, b) => byId.get(b).time - byId.get(a).time);

    // This tab's own draft, else the latest one no tab has open, else a new one.
    let mine = sessionStorage.getItem("draft");
    for (let i = 0; mine && !(await hold(mine)); i++) {
        if (i === 5) mine = null; // a duplicated tab, not a refresh
        else await new Promise((done) => setTimeout(done, 50));
    }
    for (const id of others) {
        if (mine) break;
        if (await hold(id)) mine = id;
    }
    if (!mine) {
        mine = crypto.randomUUID();
        await hold(mine);
    }
    sessionStorage.setItem("draft", mine);
    draft = mine;

    const old = Date.now() - 7 * 24 * 3600 * 1000;
    for (const id of others) {
        if (id !== mine && byId.get(id).time < old && (await hold(id))) dropDraft(id);
    }

    const found = byId.get(mine);
    if (!found) return;

    // A picture too big for this device would crash the tab on every visit, so
    // two crashes in a row drop the draft. Leaving the page isn't a crash.
    const key = "opening-" + mine;
    const crashes = +localStorage.getItem(key) || 0;
    const settled = () => localStorage.removeItem(key);
    if (crashes >= 2) {
        settled();
        dropDraft(mine);
        return;
    }
    localStorage.setItem(key, crashes + 1);
    addEventListener("pagehide", settled, { once: true });

    const blobs = db.transaction("blobs").objectStore("blobs");
    const wanted = [...new Set(found.layers.map((l) => l.asset).filter(Boolean))];
    const stored = await Promise.all(wanted.map((id) => result(blobs.get([mine, id]))));
    nextId = Math.max(nextId, ...wanted, ...found.layers.map((l) => l.id)) + 1;
    const assets = new Map();
    // Three at a time: a phone may not have room to decode a pile of photos.
    for (let i = 0; i < stored.length; i += 3) {
        const some = stored.slice(i, i + 3).map(({ type, bytes }) => load(new Blob([bytes], { type })));
        for (const [k, asset] of (await Promise.all(some)).entries()) {
            asset.id = wanted[i + k];
            kept.add(asset.id);
            assets.set(asset.id, asset);
        }
    }
    doc = {
        w: found.w, h: found.h, sel: found.sel,
        layers: found.layers.map((l) => (l.asset ? { ...l, asset: assets.get(l.asset) } : l)),
    };
    history = [clone(doc)];
    at = 0;
    render();
    setTimeout(settled, 1000);
}

/* ---------- pointer ---------- */
function point(e) {
    const r = stage.getBoundingClientRect();
    return { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale - barHeight() };
}

// Text only catches the pointer where there are words, not across its whole box.
function wordsWidth(l) {
    ctx.font = font(l, l.size);
    return Math.max(l.size, ...layout(l).map(([t]) => ctx.measureText(t).width));
}

function hit(p) {
    const pad = 6 / scale;
    for (let i = doc.layers.length - 1; i >= 0; i--) {
        const l = doc.layers[i];
        if (l.base) continue;
        const w = isText(l) && l.id !== doc.sel ? wordsWidth(l) : l.w;
        const x = l.x + (l.w - w) / 2;
        if (p.x > x - pad && p.x < x + w + pad && p.y > l.y - pad && p.y < l.y + heightOf(l) + pad) return l;
    }
}

/* ---------- sticking ----------
   Edges stick to edges and middles to middles, of the image and every layer.
   A box is { x: [left, middle, right], y: [top, middle, bottom] }. */
function boxOf(l) {
    const w = isText(l) ? wordsWidth(l) : l.w;
    const x = l.x + (l.w - w) / 2;
    const h = heightOf(l);
    return { x: [x, x + w / 2, x + w], y: [l.y, l.y + h / 2, l.y + h] };
}

// Calls back with every pair of lines close enough to stick.
function eachNear(box, targets, axis, fn) {
    for (const t of targets) {
        for (const i of [0, 1, 2]) {
            for (const j of i === 1 ? [1] : [0, 2]) {
                const gap = t[axis][j] - box[axis][i];
                if (Math.abs(gap) * scale <= SNAP) fn(gap, i, t[axis][j], t);
            }
        }
    }
}

// Lowest wins: the nearest line, except that text would rather be centred.
const cost = (l, gap, i) => Math.abs(gap) + (isText(l) && i !== 1 ? SNAP / scale : 0);

// How far to shift along an axis to reach the best line.
function pull(l, box, targets, axis) {
    let best = Infinity;
    let by = 0;
    eachNear(box, targets, axis, (gap, i) => {
        if (cost(l, gap, i) >= best) return;
        best = cost(l, gap, i);
        by = gap;
    });
    return by;
}

// The lines that now match, each long enough to reach what it matches.
function guidesFor(box, targets, middlesOnly) {
    const found = new Map();
    for (const axis of middlesOnly ? ["x"] : ["x", "y"]) {
        const across = axis === "x" ? "y" : "x";
        eachNear(box, targets, axis, (gap, i, at, t) => {
            if (Math.abs(gap) * scale > 0.05 || (middlesOnly && i !== 1)) return;
            const key = axis + Math.round(at * scale);
            const g = found.get(key) || { axis, at, from: Infinity, to: -Infinity };
            g.from = Math.min(g.from, box[across][0], t[across][0]);
            g.to = Math.max(g.to, box[across][2], t[across][2]);
            found.set(key, g);
        });
    }
    return [...found.values()];
}

function caretAt(l, p) {
    const lines = layout(l);
    const row = Math.max(0, Math.min(lines.length - 1, Math.floor((p.y - l.y) / (l.size * LINE))));
    const [text, start] = lines[row];
    ctx.font = font(l, l.size);
    const left = l.x + (l.w - ctx.measureText(text).width) / 2;
    let i = 0;
    let before = 0;
    for (const ch of text) {
        const after = ctx.measureText(text.slice(0, i + ch.length)).width;
        if (p.x < left + (before + after) / 2) break;
        before = after;
        i += ch.length;
    }
    return start + i;
}

let drag = null;
let clicked = null;

// Keeps focus in the textarea while using the canvas or toolbar.
stage.addEventListener("mousedown", (e) => e.preventDefault());
for (const el of document.querySelectorAll(".tools, .header-row")) {
    el.addEventListener("mousedown", (e) => e.preventDefault());
}

stage.addEventListener("pointerdown", (e) => {
    if (e.button || !e.isPrimary) return;
    clicked = null;
    const p = point(e);
    const h = e.target.dataset.h;
    const l = h ? selected() : hit(p);
    if (!l) {
        select(0);
        return;
    }
    select(l.id);
    stage.setPointerCapture(e.pointerId);
    drag = { l, h, p, orig: { ...l }, height: heightOf(l), key: isText(l) && layout(l), moved: false,
        box: boxOf(l), targets: doc.layers.filter((o) => o !== l && !o.caption).map(boxOf), guides: [] };
});

stage.addEventListener("pointermove", (e) => {
    if (!drag) {
        if (!e.target.dataset.h) stage.style.cursor = hit(point(e)) ? "move" : "default";
        return;
    }
    const { l, h, p, orig, height } = drag;
    const q = point(e);
    const dx = q.x - p.x;
    const dy = q.y - p.y;
    if (!drag.moved && Math.hypot(dx, dy) * scale < 4) return;
    drag.moved = true;
    if (l.caption) return;

    // Cmd or Ctrl turns sticking off.
    const targets = e.metaKey || e.ctrlKey ? [] : drag.targets;

    if (!h) {
        const shift = (by, axis) => drag.box[axis].map((v) => v + by);
        const box = { x: shift(dx, "x"), y: shift(dy, "y") };
        l.x = orig.x + dx + pull(l, box, targets, "x");
        l.y = orig.y + dy + pull(l, box, targets, "y");
    } else if (h === "e" || h === "w") {
        // The words rewrap as this moves, so only the middle can stick.
        const side = h === "e" ? 1 : -1;
        const fixed = side > 0 ? orig.x : orig.x + orig.w;
        l.w = Math.max(orig.size, orig.w + dx * side);
        const mid = fixed + (l.w / 2) * side;
        let best = SNAP / scale;
        for (const t of targets) {
            const w = (t.x[1] - fixed) * side * 2;
            const gap = Math.abs(t.x[1] - mid);
            if (w >= orig.size && gap <= best) {
                best = gap;
                l.w = w;
            }
        }
        l.x = side > 0 ? fixed : fixed - l.w;
    } else {
        // Scale from the opposite corner.
        const sx = h.includes("w") ? -1 : 1;
        const sy = h.includes("n") ? -1 : 1;
        const fixed = { x: sx < 0 ? orig.x + orig.w : orig.x, y: sy < 0 ? orig.y + height : orig.y };
        const min = 16 / scale / Math.min(orig.w, height);
        const d = (dx * sx * orig.w + dy * sy * height) / (orig.w ** 2 + height ** 2);
        let f = Math.max(1 + d, min);
        const grown = (axis) => drag.box[axis].map((v) => fixed[axis] + (v - fixed[axis]) * f);
        const box = { x: grown("x"), y: grown("y") };
        let best = Infinity;
        let stuck = f;
        for (const axis of ["x", "y"]) {
            eachNear(box, targets, axis, (gap, i, at) => {
                const reach = drag.box[axis][i] - fixed[axis];
                const to = (at - fixed[axis]) / reach;
                if (Math.abs(reach) * scale < 1 || to < min || cost(l, gap, i) >= best) return;
                best = cost(l, gap, i);
                stuck = to;
            });
        }
        f = stuck;
        l.w = orig.w * f;
        if (isText(l)) {
            l.size = orig.size * f;
            layouts.set(layoutKey(l), drag.key); // same line breaks at any size
        } else {
            l.h = orig.h * f;
        }
        l.x = sx < 0 ? fixed.x - l.w : fixed.x;
        l.y = sy < 0 ? fixed.y - height * f : fixed.y;
    }
    drag.guides = guidesFor(boxOf(l), targets, h === "e" || h === "w");
    render();
});

stage.addEventListener("pointerup", () => {
    if (!drag) return;
    if (drag.moved) save();
    else if (isText(drag.l) && !drag.h) clicked = drag.l;
    drag = null;
    render(); // clears the guides
});

stage.addEventListener("pointercancel", () => {
    if (drag) Object.assign(drag.l, drag.orig);
    drag = null;
    render();
});

// Focusing on click, not pointerup, is what gets iOS to show its keyboard.
stage.addEventListener("click", (e) => {
    const l = clicked;
    clicked = null;
    if (!l || !doc.layers.includes(l)) return;
    let from = caretAt(l, point(e));
    let to = from;
    if (e.detail === 2) {
        while (from > 0 && /\S/.test(l.text[from - 1])) from--;
        while (to < l.text.length && /\S/.test(l.text[to])) to++;
    } else if (e.detail > 2) {
        from = 0;
        to = l.text.length;
    }
    edit(l, from, to);
});

/* ---------- layer list ---------- */
let sorting = null;

const layerOf = (el) => {
    const li = el.closest("li");
    return li && doc.layers.find((l) => l.id === +li.dataset.id);
};

list.addEventListener("pointerdown", (e) => {
    if (e.button || !e.isPrimary || e.target.closest(".remove")) return;
    const l = layerOf(e.target);
    if (!l) return;
    select(l.id);
    sorting = { l, y: e.clientY, active: false, changed: false };
    list.setPointerCapture(e.pointerId);
});

list.addEventListener("pointermove", (e) => {
    if (!sorting) return;
    if (!sorting.active && Math.abs(e.clientY - sorting.y) < 4) return;
    sorting.active = true;
    list.classList.add("dragging");
    const r = list.getBoundingClientRect();
    const n = doc.layers.length;
    const row = Math.floor(((e.clientY - r.top) / r.height) * n);
    if (moveLayer(sorting.l, n - 1 - row)) sorting.changed = true;
});

function endSort() {
    if (sorting && sorting.changed) save();
    sorting = null;
    list.classList.remove("dragging");
}
list.addEventListener("pointerup", endSort);
list.addEventListener("pointercancel", endSort);

list.addEventListener("click", (e) => {
    const l = layerOf(e.target);
    if (!l) return;
    if (e.target.closest(".remove")) remove(l);
    else select(l.id);
});

function step(by) {
    const l = selected();
    if (l && moveLayer(l, doc.layers.indexOf(l) + by)) save();
}

/* ---------- typing and keys ---------- */
typing.addEventListener("input", () => {
    const l = selected();
    if (!editing || !isText(l)) return;
    l.text = typing.value;
    l.fresh = false;
    save("type" + l.id);
    render();
});

typing.addEventListener("beforeinput", (e) => {
    if (e.inputType === "historyUndo" || e.inputType === "historyRedo") {
        e.preventDefault();
        travel(e.inputType === "historyUndo" ? -1 : 1);
    }
});

typing.addEventListener("blur", () => {
    if (document.hasFocus()) stopEditing(); // not when just switching windows
});

addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    const key = e.key.toLowerCase();
    const l = selected();

    if (e.metaKey || e.ctrlKey) {
        if (key === "z" || (key === "y" && e.ctrlKey)) {
            e.preventDefault();
            travel(key === "y" || e.shiftKey ? 1 : -1);
        } else if (key === "s" && doc.layers.length) {
            e.preventDefault();
            saveImage();
        } else if (key === "c" && !e.shiftKey && doc.layers.length) {
            const words = editing && !l.fresh && typing.selectionStart !== typing.selectionEnd;
            if (words || (!editing && String(getSelection()))) return;
            e.preventDefault();
            copyImage();
        }
        return;
    }

    if (editing) {
        if (e.key === "Escape") stopEditing();
        return;
    }
    if (e.altKey) return;
    const arrow = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (e.key === "Escape") {
        if (!$("keys").hidden) toggleKeys();
        else select(0);
    } else if (arrow && l) {
        e.preventDefault();
        if (l.base || l.caption) return;
        const by = (e.shiftKey ? 10 : 1) / scale;
        l.x += arrow[0] * by;
        l.y += arrow[1] * by;
        save("nudge" + l.id);
        render();
    } else if (e.key === "Enter") {
        if (!isText(l) || e.target.tagName === "BUTTON") return;
        e.preventDefault();
        edit(l);
    } else if (commands[key] && (doc.layers.length || key === "i")) {
        e.preventDefault(); // or "t" would type a t into the new text
        if (!e.repeat || repeats.includes(key)) commands[key](e);
    }
});

// Single keys, for when you're not typing. Listed under [?].
const repeats = "-_=+jk[]";
const commands = {
    t: addText,
    i: () => choose(),
    c: toggleCaption,
    w: () => paintText("#ffffff"),
    b: () => paintText("#000000"),
    o: toggleOutline,
    "-": () => resizeText(1 / 1.1),
    _: () => resizeText(1 / 1.1),
    "=": () => resizeText(1.1),
    "+": () => resizeText(1.1),
    j: () => walk(-1),
    k: () => walk(1),
    "[": () => step(-1),
    "]": () => step(1),
    n: (e) => e.shiftKey && startOver(), // shift, because it clears everything
    delete: () => remove(selected()),
    backspace: () => remove(selected()),
    "?": toggleKeys,
};

// Selects the next layer up or down the list, starting from the top.
function walk(by) {
    const n = doc.layers.length;
    const i = doc.layers.indexOf(selected());
    select(doc.layers[i < 0 ? n - 1 : Math.max(0, Math.min(n - 1, i + by))].id);
}

function toggleKeys() {
    $("keys").hidden = !$("keys").hidden;
    $("help").setAttribute("aria-pressed", !$("keys").hidden);
    render(); // the image has more or less room now
}

if (!/Mac|iP/.test(navigator.userAgent)) {
    for (const el of document.querySelectorAll(".mod")) el.textContent = "ctrl";
}

/* ---------- buttons ---------- */
const on = (id, fn) => $(id).addEventListener("click", fn);
const choose = () => $("file").click();
on("choose", choose);
on("add-image", choose);
on("paste", pasteImage);
on("paste-image", pasteImage);
on("add-text", addText);
on("smaller", () => resizeText(1 / 1.1));
on("bigger", () => resizeText(1.1));
on("white", () => paintText("#ffffff"));
on("black", () => paintText("#000000"));
on("outline", toggleOutline);
on("help", toggleKeys);
on("caption", toggleCaption);
on("up", () => step(1));
on("down", () => step(-1));
on("copy", copyImage);
on("save", saveImage);
on("new", startOver);

new ResizeObserver(render).observe($("stage-wrap"));
addEventListener("resize", render);

save();
// One at a time, so they stack in order. The last draft goes first.
let loading = restoreDraft().catch(() => {});
document.fonts.load("40px Meme").then(() => {
    layouts.clear();
    render();
});

// The built site keeps itself on the device, so later visits skip the network.
// A new version downloads in the background and shows up on the next visit.
if (typeof BUILT !== "undefined" && "serviceWorker" in navigator) {
    addEventListener("load", () => navigator.serviceWorker.register("sw.js"));
}
