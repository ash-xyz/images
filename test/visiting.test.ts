// Loading the real site: first visit, offline, updates, and on a phone.

import { expect, test } from "bun:test";
import { cp, rm } from "node:fs/promises";
import type { BrowserContext, Page } from "playwright";
import { serve } from "../serve";
import { add, inBrowsers, save, type } from "./browser";
import { gif, screenshot } from "./images";

inBrowsers("built", (kit) => {
    const settled = (page: Page) => page.evaluate(() => navigator.serviceWorker.ready.then(() => {}));

    test("a visit loads the page and little else", async () => {
        const context = await kit.browser.newContext();
        const seen: string[] = [];
        context.on("request", (r) => seen.push(new URL(r.url()).pathname));
        const page = await kit.open({ context, init: "delete Navigator.prototype.serviceWorker" });
        await add(page, "a.png", screenshot);
        expect(seen.some((f) => f.includes("gif."))).toBe(false); // only for GIFs
        expect(seen.filter((f) => !/^\/(font|icon|encode|anton)\.|^\/$|^\/\w+-\w+/.test(f))).toEqual([]);
        await add(page, "b.gif", await gif("plain.gif"));
        expect(seen.some((f) => f.includes("gif."))).toBe(true);
    });

    // Its own server, so it can be switched off and changed.
    const site = async (run: (at: { url: string; dir: string; stop: () => Promise<void>; start: () => void }) => Promise<void>) => {
        const dir = `${kit.dir}-own`;
        await cp(kit.dir, dir, { recursive: true });
        let server = serve(dir, { maxAge: 600 });
        const port = server.port!;
        const stop = () => server.stop(true);
        try {
            await run({ url: server.url.href, dir, stop, start: () => void (server = serve(dir, { port, maxAge: 600 })) });
        } finally {
            await stop();
            await rm(dir, { recursive: true, force: true });
        }
    };

    test("after one visit it works offline, GIFs included", () =>
        site(async ({ url, stop }) => {
            const first = await kit.open({ url });
            await settled(first);
            await first.close();
            await stop();
            const page = await kit.open({ url, context: first.context() });
            expect(await page.locator("#empty").isVisible()).toBe(true);
            await add(page, "a.gif", await gif("plain.gif"));
            await type(page, "offline");
            expect((await save(page)).name).toBe("meme.gif");
        }));

    test("a new version shows on the next visit, and never interrupts", () =>
        site(async ({ url, dir }) => {
            const ship = async (n: number) => {
                const edit = async (f: string, from: RegExp, to: string) =>
                    Bun.write(`${dir}/${f}`, (await Bun.file(`${dir}/${f}`).text()).replaceAll(from, to));
                await edit("index.html", /<title>[^<]*/g, `<title>v${n}`);
                await edit("sw.js", /images-[0-9a-f]{8}/g, `images-${`${n}`.repeat(8)}`);
            };
            const versions = (page: Page) => page.evaluate(() => caches.keys());
            const visit = (context?: BrowserContext) => kit.open({ url, context });

            const first = await visit();
            await settled(first);
            await add(first, "a.png", screenshot);
            const context = first.context();
            await first.close();
            for (const n of [2, 3]) {
                await ship(n);
                const old = await visit(context);
                await old.evaluate("window.stayed = true");
                while (!(await versions(old)).includes(`images-${`${n}`.repeat(8)}`)) await old.waitForTimeout(50);
                await old.waitForTimeout(500);
                expect(await old.title()).not.toBe(`v${n}`);
                expect(await old.evaluate("window.stayed")).toBe(true);
                await old.close();
                const next = await visit(context);
                expect(await next.title()).toBe(`v${n}`);
                await next.waitForSelector("#editor:visible"); // the meme is still there
                if (n === 3) expect(await versions(next)).toHaveLength(2); // and old versions aren't
                await next.close();
            }
        }));

    const phone = {
        viewport: { width: 390, height: 760 },
        deviceScaleFactor: 3,
        hasTouch: true,
        isMobile: true,
        userAgent:
            "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
    };

    test("on a phone: paste button, share sheet, nothing sideways", async () => {
        const page = await kit.open({
            ...phone,
            init: `window.shared = []; let refuse = true;
                navigator.canShare = () => true;
                navigator.share = async ({ files: [f] }) => {
                    if (refuse) { refuse = false; throw new DOMException("too late", "NotAllowedError"); }
                    shared.push(f.name + " " + f.type);
                };
                navigator.clipboard.read = async () => [{ types: ["image/png"], getType: async () => window.picture }];`,
        });
        expect(await page.locator("#paste").isVisible()).toBe(true);
        expect(await page.locator(".desk").isHidden()).toBe(true);
        await page.evaluate((s) => {
            Object.assign(window, { picture: new Blob([Uint8Array.from(atob(s), (c) => c.charCodeAt(0))], { type: "image/png" }) });
        }, screenshot.toString("base64"));
        await page.tap("#paste");
        await page.waitForSelector("#editor:visible");
        expect(await page.evaluate("document.documentElement.scrollWidth <= innerWidth")).toBe(true);
        // A slow export outlives the tap, so it asks for another.
        await page.tap("#save");
        await page.waitForFunction(() => document.getElementById("save")!.textContent === "[share]");
        await page.tap("#save");
        await page.waitForFunction(() => document.getElementById("save")!.textContent === "[save]");
        expect(await page.evaluate("shared")).toEqual(["meme.png image/png"]);
    });
});
