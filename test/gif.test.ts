// The GIF reader and writer, without a browser.

import { describe, expect, test } from "bun:test";
import { readGIF, writeFrame } from "../src/gif";
import { fakeGIF, gif, play } from "./images";
import expected from "./images/frames.json"; // hashes of what Pillow makes of each frame

const hash = (pixels: Uint32Array) => new Bun.CryptoHasher("sha256").update(pixels).digest("hex").slice(0, 16);

function write(w: number, h: number, frames: Uint32Array[], disposal = 2) {
    const u16 = (n: number) => [n & 255, n >> 8];
    const parts = frames.map((f) => writeFrame({ pixels: f.slice().buffer, x: 0, y: 0, w, h, delay: 10, disposal }));
    return Buffer.concat([Buffer.from("GIF89a"), Buffer.from([...u16(w), ...u16(h), 0, 0, 0]), ...parts, Buffer.from(";")]);
}

describe("reading", () => {
    for (const [name, hashes] of Object.entries(expected)) {
        test(`${name} matches Pillow, frame by frame`, async () => {
            expect(play(readGIF(await gif(name))!).map(hash)).toEqual(hashes);
        });
    }

    test("keeps the timing", async () => {
        const { frames, starts, total } = readGIF(await gif("plain.gif"))!;
        expect(frames.map((f) => f.delay)).toEqual([7, 12, 7, 12, 7, 12, 7, 12, 7, 12, 7, 12]);
        expect(starts.slice(0, 3)).toEqual([0, 7, 19]);
        expect(total).toBe(114);
    });

    test("a file cut short keeps what there is", async () => {
        const whole = await gif("plain.gif");
        const { frames } = readGIF(whole.subarray(0, whole.length / 2))!;
        expect(frames.length).toBeGreaterThan(2);
        expect(frames.length).toBeLessThan(12);
    });

    test("anything else is refused", () => {
        expect(() => readGIF(new TextEncoder().encode("<html>"))).toThrow();
    });

    test("impossible claims are refused before any work", () => {
        const start = performance.now();
        expect(readGIF(fakeGIF(10, 10, [[10, 10, 30, [1, 1, 1]]]))).toBeNull();
        expect(readGIF(fakeGIF(20, 20, Array(8).fill([20000, 20000, 2, [0x84, 0x51]])))).toBeNull();
        expect(performance.now() - start).toBeLessThan(1500);
    });
});

describe("writing", () => {
    test("up to 255 colours come back exactly", async () => {
        for (const name of ["plain.gif", "clear2.gif", "inter.gif"]) {
            const { w, h, frames } = readGIF(await gif(name))!;
            const shown = play({ w, h, frames, starts: [], total: 0 });
            expect(play(readGIF(write(w, h, shown))!).map(hash)).toEqual(shown.map(hash));
        }
    });

    test("more colours come back close", () => {
        let seed = 7;
        const random = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 16;
        const [w, h] = [300, 200];
        const noise = Uint32Array.from({ length: w * h }, (_, i) =>
            (0xff000000 | (((i % w) * 0.8) << 16) | (((i / w) | 0) << 8) | (random() & 63)) >>> 0);
        const [back] = play(readGIF(write(w, h, [noise]))!);
        let off = 0;
        for (let i = 0; i < noise.length; i++) {
            for (const s of [0, 8, 16]) off += Math.abs(((noise[i]! >> s) & 255) - ((back![i]! >> s) & 255));
        }
        expect(off / noise.length / 3).toBeLessThan(8);
    });
});
