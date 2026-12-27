// The meme survives a refresh, but a broken one doesn't haunt you.

import { expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright";
import { add, inBrowsers, layers, press, save, type } from "./browser";
import { gif, screenshot, sticker } from "./images";

inBrowsers("built", (kit) => {
    const shown = (page: Page) => page.waitForSelector("#editor:visible");
    const start = async (context?: BrowserContext) => {
        const page = await kit.open({ context });
        await add(page, "a.png", screenshot);
        await type(page, "keep me");
        return page;
    };
    const cameBack = async (context: BrowserContext) => {
        const page = await kit.open({ context });
        await page.waitForTimeout(500);
        return page.locator("#editor").isVisible();
    };

    test("a refresh keeps everything, even right after a change", async () => {
        const page = await start();
        await add(page, "b.png", sticker);
        await page.keyboard.press("ArrowLeft");
        const before = await save(page);
        await page.reload();
        await shown(page);
        expect(await layers(page)).toEqual(["image", "keep me", "background"]);
        expect((await save(page)).data.equals(before.data)).toBe(true);
    });

    test("several images come back in order", async () => {
        const page = await start();
        for (let i = 0; i < 4; i++) await add(page, `${i}.png`, sticker);
        await add(page, "a.gif", await gif("plain.gif"));
        await page.reload();
        await shown(page);
        expect(await layers(page)).toEqual([...Array(5).fill("image"), "keep me", "background"]);
        expect((await save(page)).name).toBe("meme.gif");
    });

    test("closing the tab and coming back keeps it", async () => {
        const page = await start();
        await page.close();
        expect(await cameBack(page.context())).toBe(true);
    });

    test("each tab has its own", async () => {
        const first = await start();
        const second = await kit.open({ context: first.context() });
        await second.waitForTimeout(300);
        expect(await second.locator("#empty").isVisible()).toBe(true);
        await add(second, "b.png", sticker);
        await type(second, "other");
        await second.reload();
        await shown(second);
        expect((await layers(second))[0]).toBe("other");
        await first.reload();
        await shown(first);
        expect((await layers(first))[0]).toBe("keep me");
    });

    test("[new] clears it", async () => {
        const page = await start();
        await press(page, "Escape", "Shift+N");
        await page.close();
        expect(await cameBack(page.context())).toBe(false);
    });

    const stuck = "window.createImageBitmap = () => new Promise(() => {})";

    test("refreshing before it has opened never loses it", async () => {
        const page = await start();
        await page.close();
        const hasty = await kit.open({ context: page.context(), init: stuck });
        for (let i = 0; i < 4; i++) {
            await hasty.waitForTimeout(100);
            await hasty.reload();
        }
        await hasty.close();
        expect(await cameBack(page.context())).toBe(true);
    });

    if (kit.name === "webkit") return; // it has no way to crash a tab on purpose

    const crash = async (context: BrowserContext) => {
        const page = await kit.open({ context, init: stuck });
        await page.waitForTimeout(250);
        await Promise.all([page.waitForEvent("crash"), page.goto("chrome://crash", { timeout: 1500 }).catch(() => {})]);
        await page.close();
    };

    test("one crash keeps the draft, two in a row drop it", async () => {
        const page = await start();
        const context = page.context();
        await page.close();
        await crash(context);
        const back = await kit.open({ context });
        await shown(back);
        await back.waitForTimeout(1200); // open long enough to count as fine
        await back.close();
        await crash(context);
        await crash(context);
        expect(await cameBack(context)).toBe(false);
    });
});
