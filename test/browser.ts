// Runs tests in Chromium and WebKit (Safari's engine), against a fresh build.
// BROWSER=webkit runs only one of them.

import { afterAll, afterEach, beforeAll, describe, expect } from "bun:test";
import { rm } from "node:fs/promises";
import { chromium, webkit, type Browser, type BrowserContext, type BrowserContextOptions, type Page } from "playwright";
import { build } from "../build";
import { serve } from "../serve";

interface OpenOptions extends BrowserContextOptions {
    context?: BrowserContext; // to open a second page beside, or after, another
    init?: string; // runs before the page's own code
    url?: string;
}

export interface Kit {
    browser: Browser;
    name: "chromium" | "webkit";
    url: string;
    dir: string;
    open(options?: OpenOptions): Promise<Page>;
}

const keep = new Set<BrowserContext>(); // stays open between tests

// With "dev", tests can reach the names inside app.ts, like `doc`. With
// "built", they get exactly what visitors get.
export function inBrowsers(which: "dev" | "built", define: (kit: Kit) => void) {
    for (const type of [chromium, webkit]) {
        const name = type.name() as Kit["name"];
        if (process.env.BROWSER && process.env.BROWSER !== name) continue;
        describe(name, () => {
            const dir = `${import.meta.dir}/../.cache/test-${name}-${process.pid}`;
            let server: ReturnType<typeof serve>;
            let errors: string[] = [];
            const kit = { name, dir } as Kit;

            kit.open = async ({ context, init, url = kit.url, ...options } = {}) => {
                context ??= await kit.browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, ...options });
                context.setDefaultTimeout(8000);
                const page = await context.newPage();
                page.on("pageerror", (e) => errors.push(e.message));
                page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
                page.on("filechooser", () => {}); // listening from the start, or a quick test can beat it
                if (init) await page.addInitScript(init);
                await page.goto(url);
                // The last draft has to be looked for before anything's added.
                if (which === "dev") await page.evaluate("loading");
                return page;
            };

            beforeAll(async () => {
                await build(dir, { dev: which === "dev" });
                server = serve(dir);
                kit.url = server.url.href;
                kit.browser = await type.launch();
            });
            afterEach(async () => {
                await Promise.all(kit.browser.contexts().map((c) => keep.has(c) || c.close()));
                const found = errors;
                errors = [];
                expect(found).toEqual([]);
            });
            afterAll(async () => {
                await kit.browser.close();
                await server.stop(true);
                await rm(dir, { recursive: true, force: true });
            });
            define(kit);
        });
    }
}

/* ---------- doing things ---------- */

export const file = (name: string, data: Uint8Array) => ({
    name,
    mimeType: { png: "image/png", jpg: "image/jpeg", gif: "image/gif", svg: "image/svg+xml" }[name.split(".").pop()!]!,
    buffer: Buffer.from(data),
});

export const layers = (page: Page) => page.locator("#layers .name").allTextContents();

// Waits until everything asked for so far has been drawn.
export const drawn = (page: Page) =>
    page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

export async function add(page: Page, name: string, data: Uint8Array) {
    const before = await page.locator("#layers li").count();
    await page.setInputFiles("#file", file(name, data));
    await page.waitForFunction((n) => document.querySelectorAll("#layers li").length > n, before);
    await drawn(page);
}

// A paste event as the browser would send it.
export const paste = (page: Page, name: string, data: Uint8Array, html = "") =>
    page.evaluate(
        ([name, type, base64, html]) => {
            const d = new DataTransfer();
            d.items.add(new File([Uint8Array.from(atob(base64!), (c) => c.charCodeAt(0))], name!, { type }));
            const e = new Event("paste", { bubbles: true, cancelable: true });
            const getData = (t: string) => (t === "text/html" ? html : "");
            Object.defineProperty(e, "clipboardData", { value: { files: d.files, getData } });
            dispatchEvent(e);
        },
        [name, file(name, data).mimeType, Buffer.from(data).toString("base64"), html],
    );

export async function press(page: Page, ...keys: string[]) {
    for (const k of keys) await page.keyboard.press(k);
    await drawn(page);
}

export async function type(page: Page, text: string) {
    await page.keyboard.type(text);
    await drawn(page);
}

export async function save(page: Page, how = () => page.click("#save")) {
    const [download] = await Promise.all([page.waitForEvent("download", { timeout: 20000 }), how()]);
    return { name: download.suggestedFilename(), data: Buffer.from(await Bun.file(await download.path()).arrayBuffer()) };
}

export async function dragBy(page: Page, from: { x: number; y: number }, x: number, y: number) {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + x / 2, from.y + y / 2);
    await page.mouse.move(from.x + x, from.y + y);
    await page.mouse.up();
    await drawn(page);
}

export async function middle(page: Page, selector: string) {
    const b = (await page.locator(selector).first().boundingBox())!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

/* ---------- looking at pictures ---------- */

type Area = [x: number, y: number, w: number, h: number];

// Lets the browser decode images, and compares them there.
export async function eyes({ browser }: Kit) {
    const context = await browser.newContext();
    keep.add(context);
    const page = await context.newPage();
    await page.evaluate(() => {
        const read = async (base64: string) => {
            const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
            const image = await createImageBitmap(new Blob([bytes]));
            const c = new OffscreenCanvas(image.width, image.height).getContext("2d", { willReadFrequently: true })!;
            c.drawImage(image, 0, 0);
            return c;
        };
        Object.assign(window, { read });
    });
    const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
    return {
        size: (a: Uint8Array) =>
            page.evaluate(`read("${b64(a)}").then((c) => [c.canvas.width, c.canvas.height])`) as Promise<[number, number]>,
        pixel: (a: Uint8Array, x: number, y: number) =>
            page.evaluate(`read("${b64(a)}").then((c) => [...c.getImageData(${x}, ${y}, 1, 1).data])`) as Promise<number[]>,
        // How far apart two pictures are, per colour channel, out of 255.
        difference: (a: Uint8Array, b: Uint8Array, area?: Area) =>
            page.evaluate(
                `(async () => {
                    const [a, b] = [await read("${b64(a)}"), await read("${b64(b)}")];
                    const area = ${JSON.stringify(area ?? null)} || [0, 0, a.canvas.width, a.canvas.height];
                    const [p, q] = [a.getImageData(...area).data, b.getImageData(...area).data];
                    let most = 0, sum = 0;
                    for (let i = 0; i < p.length; i++) { const d = Math.abs(p[i] - q[i]); sum += d; if (d > most) most = d; }
                    return { most, mean: sum / p.length };
                })()`,
            ) as Promise<{ most: number; mean: number }>,
        // Re-encodes as JPEG, for a test photo.
        photo: async (a: Uint8Array) =>
            Buffer.from(
                (await page.evaluate(`(async () => {
                    const c = await read("${b64(a)}");
                    const bytes = new Uint8Array(await (await c.canvas.convertToBlob({ type: "image/jpeg", quality: 0.95 })).arrayBuffer());
                    let s = "";
                    for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
                    return btoa(s);
                })()`)) as string,
                "base64",
            ),
    };
}
