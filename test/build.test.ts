// The built site, as files.

import { beforeAll, expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { build } from "../build";

const out = `${import.meta.dir}/../.cache/test-build`;
const text = (name: string) => Bun.file(`${out}/${name}`).text();
const hash = (s: string) => `'sha256-${new Bun.CryptoHasher("sha256").update(s).digest("base64")}'`;
let files: string[];
let html: string;

beforeAll(async () => {
    await build(out);
    files = await readdir(out);
    html = await text("index.html");
});

test("the page stays small, as it's the only thing a first visit waits for", () => {
    expect(Bun.gzipSync(Buffer.from(html), { level: 9 }).length).toBeLessThan(18_000);
});

test("nothing in the page points at a file that isn't there", () => {
    const links = [...html.matchAll(/(?:src|href)="(?!data:)([^"]+)"/g), ...html.matchAll(/url\("?(?!data:)([^")]+)/g)];
    const workers = html.match(/(?:encode|gif)\.\w{8}\.js/g)!;
    expect(new Set(workers).size).toBe(2);
    for (const name of [...links.map((m) => m[1]!), ...workers]) expect(files).toContain(name);
});

test("the security policy allows this script and stylesheet, and no others", () => {
    const policy = html.match(/Content-Security-Policy"\s+content="([^"]+)"/)![1]!;
    const rules = Object.fromEntries(policy.split("; ").map((r) => [r.split(" ")[0], r.split(" ").slice(1).join(" ")]));
    const inside = (tag: string) => html.split(`<${tag}>`)[1]!.split(`</${tag}>`)[0]!;
    expect(rules).toEqual({
        "default-src": "'none'",
        "script-src": `'self' ${hash(inside("script"))}`,
        "style-src": hash(inside("style")),
        "font-src": "'self' data:",
        "img-src": "'self' blob: data:",
        "base-uri": "'none'",
        "form-action": "'none'",
    });
});

test("the offline copy has everything the page could need", async () => {
    const list = (await text("sw.js")).match(/\["\.\/"[^\]]*\]/)![0];
    const needed = files.filter((f) => !["index.html", "sw.js", "anton-OFL.txt"].includes(f));
    expect(JSON.parse(list).slice(1).sort()).toEqual(needed.sort());
});

test("building twice gives the same thing", async () => {
    const sw = await text("sw.js");
    await build(out);
    expect(await text("index.html")).toBe(html);
    expect(await text("sw.js")).toBe(sw);
});
