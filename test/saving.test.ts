// What comes out: PNG, JPEG, GIF and the clipboard.

import { beforeAll, expect, test } from "bun:test";
import { readGIF } from "../src/gif";
import { add, drawn, eyes, inBrowsers, press, save, type } from "./browser";
import { gif, play, scene, screenshot, sticker, withCamera } from "./images";

inBrowsers("built", (kit) => {
    let look: Awaited<ReturnType<typeof eyes>>;
    let photo: Buffer;
    beforeAll(async () => {
        look = await eyes(kit);
        photo = withCamera(await look.photo(scene(3000, 2000)), "SECRETCAM"); // bigger than the preview
    });
    const start = async (name: string, data: Uint8Array, init?: string) => {
        const page = await kit.open({ init });
        await add(page, name, data);
        return page;
    };
    const near = (color: number[], to: number[]) => to.every((v, i) => Math.abs(v - color[i]!) < 6);

    test("text nobody typed isn't saved", async () => {
        const page = await start("a.png", screenshot);
        const { name, data } = await save(page);
        expect(name).toBe("meme.png");
        expect(await look.size(data)).toEqual([1200, 800]);
        expect((await look.difference(data, screenshot)).most).toBeLessThan(2);
    });

    test("what you see is what's saved", async () => {
        const page = await start("a.png", screenshot);
        await type(page, "words");
        await add(page, "b.png", sticker);
        await press(page, "Escape");
        const seen = await page.evaluate(() => (document.getElementById("canvas") as HTMLCanvasElement).toDataURL().split(",")[1]!);
        const { data } = await save(page);
        const shrunk = await page.evaluate(
            async ([a, b]) => {
                const small = async (s: string) => {
                    const blob = new Blob([Uint8Array.from(atob(s), (c) => c.charCodeAt(0))]);
                    const x = new OffscreenCanvas(120, 80).getContext("2d")!;
                    x.imageSmoothingQuality = "high";
                    x.drawImage(await createImageBitmap(blob), 0, 0, 120, 80);
                    return x.getImageData(0, 0, 120, 80).data;
                };
                const [p, q] = [await small(a!), await small(b!)];
                return p.reduce((sum, v, i) => sum + Math.abs(v - q[i]!), 0) / p.length;
            },
            [seen, data.toString("base64")],
        );
        expect(shrunk).toBeLessThan(3);
    });

    test("the caption bar makes it taller, and is white", async () => {
        const page = await start("a.png", screenshot);
        await press(page, "Escape", "c");
        await type(page, "nobody:\nabsolutely nobody:");
        const { data } = await save(page);
        const [w, h] = await look.size(data);
        expect(w).toBe(1200);
        expect(h).toBeGreaterThan(900);
        expect(await look.pixel(data, 3, 3)).toEqual([255, 255, 255, 255]);
    });

    test("photos save as JPEG, full size, without the camera's details", async () => {
        expect(photo.includes("SECRETCAM")).toBe(true);
        const page = await start("photo.jpg", photo);
        const { name, data } = await save(page);
        expect(name).toBe("meme.jpg");
        expect(data.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
        expect(await look.size(data)).toEqual([3000, 2000]);
        expect((await look.difference(data, photo, [0, 0, 1000, 1000])).mean).toBeLessThan(2);
        expect(data.includes("SECRETCAM")).toBe(false);

        await press(page, "Escape", "c");
        await type(page, "bar");
        const withBar = await save(page);
        expect(near(await look.pixel(withBar.data, 5, 5), [255, 255, 255])).toBe(true); // and not black
    });

    test("only a photo in the background makes it a JPEG", async () => {
        const page = await start("a.png", screenshot);
        await add(page, "photo.jpg", photo);
        expect((await save(page)).name).toBe("meme.png");
    });

    test("saving works without the worker", async () => {
        const page = await start("photo.jpg", photo, "delete window.OffscreenCanvas");
        expect((await save(page)).name).toBe("meme.jpg");
    });

    test("cmd+s saves, cmd+c copies a PNG", async () => {
        const page = await start("photo.jpg", photo, `navigator.clipboard.write = async ([item]) => {
            const png = await item.getType("image/png");
            window.copied = [[...item.types], png.type];
        }`);
        await type(page, "hi");
        expect((await save(page, () => page.keyboard.press("ControlOrMeta+s"))).name).toBe("meme.jpg");
        await press(page, "Escape", "ControlOrMeta+c");
        await page.waitForFunction(() => document.getElementById("copy")!.textContent === "[copied]");
        expect(await page.evaluate("copied")).toEqual([["image/png"], "image/png"]);
    });

    test("SVGs open, save and run nothing", async () => {
        const evil = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" onload="top.ran=1">
            <script>top.ran=1</script><foreignObject width="100" height="50"><body xmlns="http://www.w3.org/1999/xhtml">
            <img src="x" onerror="top.ran=1"/></body></foreignObject><rect width="100" height="100" fill="red"/></svg>`;
        const page = await start("a.svg", Buffer.from(evil));
        const { data } = await save(page);
        expect(await look.size(data)).toEqual([200, 100]);
        expect(await page.evaluate("window.ran")).toBeUndefined();
    });

    test("a GIF comes out as it went in", async () => {
        const page = await start("a.gif", await gif("plain.gif"));
        const { name, data } = await save(page);
        expect(name).toBe("meme.gif");
        const [before, after] = [readGIF(await gif("plain.gif"))!, readGIF(data)!];
        expect(after.frames.map((f) => f.delay)).toEqual(before.frames.map((f) => f.delay));
        expect(data.includes("NETSCAPE2.0")).toBe(true); // it loops
        const [a, b] = [play(before), play(after)];
        for (let i = 0; i < a.length; i++) expect(Buffer.from(b[i]!.buffer).equals(Buffer.from(a[i]!.buffer))).toBe(true);
    });

    test("text goes on every frame of a GIF", async () => {
        const page = await start("a.gif", await gif("plain.gif"));
        await type(page, "hello");
        const frames = play(readGIF((await save(page)).data)!);
        const white = frames.map((f) => f.reduce((n, c) => n + +((c & 0xfafafa) === 0xfafafa), 0));
        expect(frames).toHaveLength(12);
        expect(Math.min(...white)).toBeGreaterThan(100);
        expect(Math.max(...white) - Math.min(...white)).toBeLessThan(60);
    });

    test("see-through GIFs stay see-through", async () => {
        const page = await start("a.gif", await gif("clear2.gif"));
        const clear = (g: Uint8Array) => play(readGIF(g)!).map((f) => f.reduce((n, c) => n + +!(c >>> 24), 0));
        const before = clear(await gif("clear2.gif"));
        expect(Math.min(...before)).toBeGreaterThan(1000);
        expect(clear((await save(page)).data)).toEqual(before);
    });

    test("GIFs of different lengths on a still", async () => {
        const page = await start("a.png", screenshot);
        await add(page, "a.gif", await gif("plain.gif")); // 1.14 s
        await add(page, "b.gif", await gif("clear3.gif")); // 0.8 s
        const { name, data } = await save(page);
        const { w, h, total } = readGIF(data)!;
        expect([name, w, h, total]).toEqual(["meme.gif", 1000, 667, 114]);
    });

    test("GIFs play, and copy as one frame", async () => {
        const page = await start("a.gif", await gif("plain.gif"), "navigator.clipboard.write = ([item]) => item.getType('image/png')");
        const seen = new Set<string>();
        for (let i = 0; i < 6; i++) {
            seen.add(await page.evaluate(() => (document.getElementById("canvas") as HTMLCanvasElement).toDataURL()));
            await page.waitForTimeout(90);
        }
        expect(seen.size).toBeGreaterThan(2);
        await page.click("#copy");
        await page.waitForFunction(() => document.getElementById("copy")!.textContent === "[copied one frame]");
        await drawn(page);
    });
});
