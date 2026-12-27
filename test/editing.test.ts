// Adding, typing, moving and layering.

import { expect, test } from "bun:test";
import { add, dragBy, drawn, inBrowsers, layers, middle, paste, press, type } from "./browser";
import { screenshot, sticker } from "./images";

inBrowsers("dev", (kit) => {
    const start = async () => {
        const page = await kit.open();
        await paste(page, "image.png", screenshot);
        await page.waitForFunction("editing");
        await drawn(page);
        return page;
    };

    test("paste, and you're typing", async () => {
        const page = await start();
        expect(await page.evaluate("document.activeElement.id")).toBe("typing");
        expect(await layers(page)).toEqual(["Text", "background"]);
        await type(page, "when the build passes on the first try and nobody knows why it did");
        expect((await layers(page))[0]).toStartWith("when the build");
        expect(await page.evaluate("typing.scrollHeight <= typing.clientHeight + 2")).toBe(true);
    });

    test("the canvas breaks lines where the text box does", async () => {
        const page = await start();
        const wrong = await page.evaluate(`(() => {
            const wrong = [], l = selected();
            const texts = ["well-known hyphen-ated words go here ok", "日本語のテキストを折り返す テスト", "a".repeat(46) + " b",
                "hi 😂😂😂😂 👨‍👩‍👧 family of emoji here", "trailing   spaces    in the   middle of it"];
            for (const text of texts) for (let w = 200; w < 1100; w += 37) {
                Object.assign(l, { text, w });
                typing.value = text;
                draw();
                typing.style.height = "0px";
                const lines = Math.round(typing.scrollHeight / (l.size * scale * LINE));
                if (lines !== layout(l).length) wrong.push([text.slice(0, 8), w, lines, layout(l).length]);
            }
            return wrong;
        })()`);
        expect(wrong).toEqual([]);
    });

    test("drag, undo and redo", async () => {
        const page = await start();
        const y = () => page.evaluate("selected().y") as Promise<number>;
        const before = await y();
        await dragBy(page, await middle(page, "#frame"), 0, 150);
        const after = await y();
        expect(after).toBeGreaterThan(before + 100);
        await press(page, "ControlOrMeta+z");
        expect(await y()).toBeCloseTo(before);
        await press(page, "ControlOrMeta+Shift+z");
        expect(await y()).toBeCloseTo(after);
    });

    test("corners scale text, sides rewrap it", async () => {
        const page = await start();
        await type(page, "enough words to need a second line of text here");
        const shape = () => page.evaluate("[selected().size, layout(selected()).length]") as Promise<[number, number]>;
        const before = await shape();
        const box = (await page.locator("#frame").boundingBox())!;
        await dragBy(page, await middle(page, "#frame [data-h=se]"), -box.width * 0.3, -box.height * 0.3);
        const scaled = await shape();
        expect(scaled[0]).toBeLessThan(before[0] * 0.8);
        expect(scaled[1]).toBe(before[1]);
        await dragBy(page, await middle(page, "#frame [data-h=e]"), -box.width * 0.35, 0);
        const wrapped = await shape();
        expect(wrapped[0]).toBe(scaled[0]);
        expect(wrapped[1]).toBeGreaterThan(scaled[1]);
    });

    test("a second image is a layer you can reorder, resize and remove", async () => {
        const page = await start();
        await add(page, "b.png", sticker);
        expect(await layers(page)).toEqual(["image", "Text", "background"]);

        const rows = page.locator("#layers li");
        const [top, next] = [(await rows.nth(0).boundingBox())!, (await rows.nth(1).boundingBox())!];
        await dragBy(page, { x: top.x + 80, y: top.y + 20 }, 0, next.y + 30 - top.y - 20);
        expect(await layers(page)).toEqual(["Text", "image", "background"]);
        await page.click("#up");
        await drawn(page);
        expect(await layers(page)).toEqual(["image", "Text", "background"]);

        const size = () => page.evaluate("[selected().w, selected().h]") as Promise<[number, number]>;
        const before = await size();
        await dragBy(page, await middle(page, "#frame [data-h=se]"), 60, 60);
        const after = await size();
        expect(after[0]).toBeGreaterThan(before[0]);
        expect(after[0] / after[1]).toBeCloseTo(before[0] / before[1]);

        await press(page, "Delete");
        expect(await layers(page)).toEqual(["Text", "background"]);
        await press(page, "ControlOrMeta+z");
        expect(await layers(page)).toHaveLength(3);
    });

    test("one click puts the caret where you clicked", async () => {
        const page = await start();
        await type(page, "click here");
        await press(page, "Escape", "Escape");
        expect(await page.locator("#frame").isHidden()).toBe(true);
        const stage = (await page.locator("#stage").boundingBox())!;
        const [x, y] = (await page.evaluate(
            "(() => { const l = doc.layers[1]; return [(l.x + l.w / 2) * scale, (l.y + l.size * 0.6) * scale]; })()",
        )) as [number, number];
        await page.mouse.click(stage.x + x, stage.y + y);
        await drawn(page);
        const [editing, from, to] = (await page.evaluate("[editing, typing.selectionStart, typing.selectionEnd]")) as [boolean, number, number];
        expect(editing).toBe(true);
        expect(from).toBe(to);
        expect(from).toBeGreaterThan(2);
        expect(from).toBeLessThan(8);
    });

    test("new starts over, and undo brings it back", async () => {
        const page = await start();
        await page.click("#new");
        await page.waitForSelector("#empty:visible");
        await press(page, "ControlOrMeta+z");
        expect(await page.locator("#editor").isVisible()).toBe(true);
    });

    test("things that aren't images say so", async () => {
        const page = await kit.open();
        await page.setInputFiles("#file", { name: "a.txt", mimeType: "text/plain", buffer: Buffer.from("hi") });
        expect(await page.innerText("#error")).toBe("That isn't an image.");
        await page.setInputFiles("#file", { name: "a.png", mimeType: "image/png", buffer: Buffer.from("<html>") });
        await page.waitForFunction(() => document.getElementById("error")!.textContent!.startsWith("Couldn't open"));
    });

    test("a GIF copied as a still is pointed out", async () => {
        const page = await kit.open();
        await paste(page, "image.png", sticker, '<img src="https://example.com/cat.gif?a=1">');
        expect(await page.innerText("#error")).toContain("copied as a still");
    });
});
