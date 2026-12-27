// Test pictures, made from scratch so they're the same on every run.

import { crc32, deflateSync } from "node:zlib";
import type { Gif } from "../src/types";

type Color = (x: number, y: number) => [number, number, number];

export function png(w: number, h: number, color: Color) {
    const raw = Buffer.alloc((w * 3 + 1) * h);
    for (let y = 0, o = 0; y < h; y++) {
        raw[o++] = 0;
        for (let x = 0; x < w; x++) for (const v of color(x, y)) raw[o++] = v;
    }
    const chunk = (type: string, data: Buffer) => {
        const body = Buffer.concat([Buffer.from(type), data]);
        const out = Buffer.alloc(body.length + 8);
        out.writeUInt32BE(data.length, 0);
        body.copy(out, 4);
        out.writeUInt32BE(crc32(body), body.length + 4);
        return out;
    };
    const head = Buffer.alloc(13);
    head.writeUInt32BE(w, 0);
    head.writeUInt32BE(h, 4);
    head.set([8, 2], 8);
    return Buffer.concat([
        Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
        chunk("IHDR", head),
        chunk("IDAT", deflateSync(raw, { level: 1 })),
        chunk("IEND", Buffer.alloc(0)),
    ]);
}

// Smooth colours with a disc in the middle, so mistakes in position show up.
export const scene = (w: number, h: number) =>
    png(w, h, (x, y) =>
        Math.hypot(x - w / 2, y - h / 2) < Math.min(w, h) * 0.2
            ? [240, 190, 90]
            : [40 + ((x * 90) / w) | 0, 100, 160 - ((y * 90) / h) | 0],
    );

export const screenshot = scene(1200, 800);
export const sticker = scene(400, 400);

// Marks a JPEG with a camera name, the way phones do.
export function withCamera(jpeg: Buffer, name: string) {
    const text = Buffer.from(name + "\0");
    const tiff = Buffer.alloc(26);
    tiff.write("MM\0*", 0, "latin1");
    tiff.writeUInt32BE(8, 4);
    tiff.writeUInt16BE(1, 8);
    tiff.writeUInt16BE(0x010f, 10); // "Make"
    tiff.writeUInt16BE(2, 12);
    tiff.writeUInt32BE(text.length, 14);
    tiff.writeUInt32BE(26, 18);
    const exif = Buffer.concat([Buffer.from("Exif\0\0"), tiff, text]);
    const head = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 0]);
    head.writeUInt16BE(exif.length + 2, 4);
    return Buffer.concat([head, exif, jpeg.subarray(2)]);
}

// GIFs that lie about themselves: [width, height, code size, data] for each frame.
export function fakeGIF(w: number, h: number, frames: [number, number, number, number[]][]) {
    const u16 = (n: number) => [n & 255, n >> 8];
    return Buffer.from([
        ...Buffer.from("GIF89a"), ...u16(w), ...u16(h), 0xf0, 0, 0, 0, 0, 0, 255, 255, 255,
        ...frames.flatMap(([fw, fh, size, data]) => [
            0x21, 0xf9, 4, 0, 10, 0, 0, 0,
            0x2c, 0, 0, 0, 0, ...u16(fw), ...u16(fh), 0, size, data.length, ...data, 0,
        ]),
        0x3b,
    ]);
}

export const gif = (name: string) => Bun.file(`${import.meta.dir}/images/${name}`).bytes();

// Plays a GIF by the book: what's on screen at each frame.
export function play({ w, h, frames }: Gif) {
    const screen = new Uint32Array(w * h);
    return frames.map((f) => {
        const under = screen.slice();
        for (let y = 0; y < f.h; y++) {
            for (let x = 0; x < f.w; x++) {
                const c = f.colors[f.pixels[y * f.w + x]!]!;
                if (c) screen[(f.y + y) * w + f.x + x] = c;
            }
        }
        const shown = screen.slice();
        if (f.disposal === 3) screen.set(under);
        if (f.disposal === 2) for (let y = f.y; y < f.y + f.h; y++) screen.fill(0, y * w + f.x, y * w + f.x + f.w);
        return shown;
    });
}
