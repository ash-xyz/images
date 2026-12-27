// Doing it all without the mouse.

import { expect, test } from "bun:test";
import type { Page } from "playwright";
import { add, inBrowsers, press, type } from "./browser";
import { screenshot } from "./images";

inBrowsers("dev", (kit) => {
    const start = async () => {
        const page = await kit.open();
        await add(page, "a.png", screenshot);
        return page;
    };
    const chosen = (page: Page, what: string) => page.evaluate(`selected()?.${what}`);
    const count = (page: Page) => page.locator("#layers li").count();
    const picker = async (page: Page) => {
        await Promise.all([page.waitForEvent("filechooser"), page.keyboard.press("i")]);
    };

    test("on the empty page only i does anything", async () => {
        const page = await kit.open();
        await press(page, "t", "?", "j");
        expect(await page.evaluate("doc.layers.length")).toBe(0);
        expect(await page.locator("#empty").isVisible()).toBe(true);
        await picker(page);
    });

    test("while typing, keys are just letters", async () => {
        const page = await start();
        await type(page, "two bots? [-] +Now");
        expect(await chosen(page, "text")).toBe("two bots? [-] +Now");
        expect(await count(page)).toBe(2);
        expect(await page.locator("#keys").isHidden()).toBe(true);
    });

    test("colour, outline and size", async () => {
        const page = await start();
        await press(page, "Escape", "b");
        expect(await chosen(page, "color")).toBe("#000000");
        await press(page, "w");
        expect(await chosen(page, "color")).toBe("#ffffff");
        await press(page, "o");
        expect(await chosen(page, "outline")).toBe(false);
        const size = (await chosen(page, "size")) as number;
        await press(page, "+");
        expect(await chosen(page, "size")).toBeGreaterThan(size);
        await press(page, "-", "-");
        expect(await chosen(page, "size")).toBeLessThan(size);
        await page.click("#white");
        await press(page, "b"); // still works after using a button
        expect(await chosen(page, "color")).toBe("#000000");
    });

    test("adding, choosing and moving layers", async () => {
        const page = await start();
        await type(page, "first");
        await press(page, "Escape", "t");
        expect(await chosen(page, "text")).toBe("Text"); // and not "t"
        expect(await count(page)).toBe(3);
        await press(page, "Escape", "j");
        expect(await chosen(page, "text")).toBe("first");
        await press(page, "k");
        expect(await chosen(page, "text")).toBe("Text");
        const place = () => page.evaluate("doc.layers.indexOf(selected())");
        await press(page, "[");
        expect(await place()).toBe(1);
        await press(page, "]");
        expect(await place()).toBe(2);
        await press(page, "Backspace");
        expect(await count(page)).toBe(2);
        await press(page, "j");
        expect(await place()).toBe(1);
        await picker(page);
    });

    test("enter edits, c toggles the caption bar", async () => {
        const page = await start();
        await press(page, "Escape", "Enter");
        expect(await page.evaluate("editing")).toBe(true);
        await press(page, "Escape", "c");
        expect(await page.evaluate("!!caption() && editing")).toBe(true);
        await press(page, "Escape", "c");
        expect(await page.evaluate("!!caption()")).toBe(false);
    });

    test("arrows nudge, further with shift", async () => {
        const page = await start();
        await press(page, "Escape");
        const x = (await chosen(page, "x")) as number;
        const scale = (await page.evaluate("scale")) as number;
        await press(page, "ArrowRight");
        expect(await chosen(page, "x")).toBeCloseTo(x + 1 / scale);
        await press(page, "Shift+ArrowLeft");
        expect(await chosen(page, "x")).toBeCloseTo(x - 9 / scale);
    });

    test("? lists the keys, esc closes it first", async () => {
        const page = await start();
        await press(page, "Escape", "?");
        expect(await page.locator("#keys").isVisible()).toBe(true);
        expect(await page.evaluate("innerHeight >= stage.getBoundingClientRect().bottom")).toBe(true);
        await press(page, "Escape");
        expect(await page.locator("#keys").isHidden()).toBe(true);
        expect(await page.evaluate("!!selected()")).toBe(true);
    });

    test("only shift+n starts over", async () => {
        const page = await start();
        await press(page, "Escape", "n");
        expect(await count(page)).toBe(2);
        await press(page, "Shift+N");
        expect(await page.locator("#empty").isVisible()).toBe(true);
        await press(page, "ControlOrMeta+z");
        expect(await count(page)).toBe(2);
    });
});
