// Dragging near a middle or an edge sticks to it, and shows a line.

import { expect, test } from "bun:test";
import type { Page } from "playwright";
import { add, drawn, inBrowsers, middle, press, type } from "./browser";
import { scene, sticker } from "./images";

inBrowsers("dev", (kit) => {
    const start = async () => {
        const page = await kit.open();
        await add(page, "a.png", scene(2400, 1600));
        await type(page, "centred");
        return page;
    };
    // Screen pixels from the middle of the image.
    const off = (page: Page) =>
        page.evaluate(
            "(() => { const l = selected(); return [(l.x + l.w / 2 - doc.w / 2) * scale, (l.y + heightOf(l) / 2 - doc.h / 2) * scale]; })()",
        ) as Promise<[number, number]>;
    const put = (page: Page, x: number, y: number) =>
        page.evaluate(
            `(() => { const l = selected(); l.x = doc.w / 2 - l.w / 2 + ${x} / scale; l.y = doc.h / 2 - heightOf(l) / 2 + ${y} / scale; draw(); })()`,
        );
    const lines = (page: Page) => page.locator("#guides div").count();
    const centreLine = (page: Page) =>
        page.evaluate("drag.guides.some((g) => g.axis === 'x' && Math.abs(g.at - doc.w / 2) < 0.01)");
    const grab = async (page: Page, selector = "#frame") => {
        const at = await middle(page, selector);
        await page.mouse.move(at.x, at.y);
        await page.mouse.down();
        return async (x: number, y: number) => {
            await page.mouse.move(at.x + x, at.y + y);
            await drawn(page);
        };
    };

    test("text sticks to the middle within 8 pixels", async () => {
        const page = await start();
        await put(page, 100, 100);
        const move = await grab(page);
        await move(-50, -50);
        expect((await off(page))[0]).toBeCloseTo(50, 0);
        expect(await lines(page)).toBe(0);
        await move(-93, -50);
        expect((await off(page))[0]).toBeCloseTo(0);
        expect(await lines(page)).toBe(1);
        await move(-93, -106);
        expect((await off(page)).map(Math.round).map(Math.abs)).toEqual([0, 0]);
        expect(await lines(page)).toBe(2);

        const stage = (await page.locator("#stage").boundingBox())!;
        const line = (await page.locator("#guides div").first().boundingBox())!;
        expect(Math.abs(line.x + 0.5 - stage.x - stage.width / 2)).toBeLessThan(1);

        await page.keyboard.down("Meta"); // turns it off
        await move(-94, -106);
        expect((await off(page))[0]).toBeCloseTo(6, 0);
        expect(await lines(page)).toBe(0);
        await page.keyboard.up("Meta");
        await move(-120, -50);
        expect((await off(page))[0]).toBeCloseTo(-20, 0);
        await move(-95, -50);
        await page.mouse.up();
        await drawn(page);
        expect((await off(page))[0]).toBeCloseTo(0);
        expect(await lines(page)).toBe(0);
    });

    for (const handle of ["e", "w", "se", "nw"]) {
        test(`resizing from ${handle} sticks too`, async () => {
            const page = await start();
            const side = handle.includes("e") ? 1 : -1;
            await put(page, 20 * side, 0);
            const move = await grab(page, `#frame [data-h=${handle}]`);
            await move(-10 * side, 0);
            expect(await centreLine(page)).toBe(false);
            await move(-37 * side, 0);
            expect(await centreLine(page)).toBe(true);
            expect((await off(page))[0]).toBeCloseTo(0);
        });
    }

    test("with a caption bar, the middle is still the image's", async () => {
        const page = await start();
        await page.click("#caption");
        await press(page, "Escape");
        await page.click("#add-text");
        await drawn(page);
        await put(page, 60, 60);
        const move = await grab(page);
        await move(-58, -58);
        expect(await lines(page)).toBe(2);
        expect((await off(page)).map(Math.round).map(Math.abs)).toEqual([0, 0]);
    });

    test("images stick to each other's edges and the image's corners", async () => {
        const page = await start();
        await press(page, "Escape", "Delete");
        await add(page, "b.png", sticker);
        await page.evaluate("(() => { window.A = selected(); Object.assign(A, { x: 300, y: 250, w: 500, h: 500 }); save(); draw(); })()");
        await add(page, "c.png", sticker);
        await page.evaluate("(() => { window.B = selected(); Object.assign(B, { x: 1300, y: 900, w: 400, h: 400 }); save(); draw(); })()");
        const scale = (await page.evaluate("scale")) as number;
        // Aims B's top left corner a few pixels away from a spot.
        const aim = async (x: number, y: number, dx: number, dy: number) => {
            const [bx, by] = (await page.evaluate("[B.x, B.y]")) as [number, number];
            const move = await grab(page);
            await move(30, 30);
            await move((x - bx) * scale + dx, (y - by) * scale + dy);
            await page.mouse.up();
            await drawn(page);
            return page.evaluate("[B.x, B.y].map(Math.round)");
        };
        expect(await aim(800, 250, -6, 6)).toEqual([800, 250]); // flush beside A
        expect(await aim(2000, 1200, 5, -5)).toEqual([2000, 1200]); // the bottom right corner
    });

    test("text centres over a pasted image", async () => {
        const page = await start();
        await press(page, "Escape", "Delete");
        await add(page, "b.png", sticker);
        await page.evaluate("(() => { window.A = selected(); Object.assign(A, { x: 300, y: 300, w: 700, h: 700 }); save(); draw(); })()");
        await page.click("#add-text");
        await type(page, "over A");
        const [x, y] = (await page.evaluate(
            "(() => { const l = selected(); return [(A.x + A.w / 2 - l.x - l.w / 2) * scale, (A.y + A.h / 2 - l.y - heightOf(l) / 2) * scale]; })()",
        )) as [number, number];
        const move = await grab(page);
        await move(x + 4, y - 3);
        const gap = (await page.evaluate(
            "(() => { const l = selected(); return [l.x + l.w / 2 - 650, l.y + heightOf(l) / 2 - 650].map(Math.abs); })()",
        )) as number[];
        expect(Math.max(...gap)).toBeLessThan(0.01);
    });
});
