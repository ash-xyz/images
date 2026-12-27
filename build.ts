// Builds src/ into dist/: one page with everything it needs inside, plus the
// few files it loads later. With { dev: true } it's left readable, in separate
// files, with every name in app.ts reachable from the browser's console.

import { mkdir, rm } from "node:fs/promises";

const SRC = `${import.meta.dir}/src`;

const STRICT = '"use strict";'; // Bun leaves it out, as modules don't need it

const read = (name: string) => Bun.file(`${SRC}/${name}`);
const base64 = async (name: string) => Buffer.from(await read(name).bytes()).toString("base64");
const sha256 = (data: string | Uint8Array, as: "hex" | "base64") => new Bun.CryptoHasher("sha256").update(data).digest(as);
const short = (data: string | Uint8Array) => sha256(data, "hex").slice(0, 8);

function replace(text: string, old: string, by: string) {
    if (text.split(old).length !== 2) throw new Error(`build.ts expected to find this once: ${old}`);
    return text.replace(old, () => by);
}

async function script(name: string, minify: boolean, define: Record<string, string> = {}) {
    const { outputs } = await Bun.build({ entrypoints: [`${SRC}/${name}`], format: "iife", minify, define });
    return STRICT + (await outputs[0]!.text()).trim();
}

export async function build(out: string, { dev = false } = {}) {
    await rm(out, { recursive: true, force: true });
    await mkdir(out, { recursive: true });
    const write = (name: string, data: string | Uint8Array | Blob) => Bun.write(`${out}/${name}`, data);
    let html = await read("index.html").text();

    if (dev) {
        for (const f of ["style.css", "icon.svg", "font.woff2", "font-front.woff2", "anton.woff2"]) await write(f, read(f));
        for (const f of ["encode", "gif"]) await write(`${f}.js`, await script(`workers/${f}.ts`, false));
        const app = new Bun.Transpiler({ loader: "ts", target: "browser" });
        await write("app.js", STRICT + app.transformSync(await read("app.ts").text()));
        await write("index.html", html);
        return;
    }

    // Files loaded later get a hash in their name, so they never go stale.
    const add = async (name: string, data: string | Uint8Array) => {
        const hashed = name.replace(".", `.${short(data)}.`);
        await write(hashed, data);
        return hashed;
    };
    const font = await add("font.woff2", await read("font.woff2").bytes());
    const anton = await add("anton.woff2", await read("anton.woff2").bytes());
    const icon = await add("icon.svg", await read("icon.svg").bytes());
    const encode = await add("encode.js", await script("workers/encode.ts", true));
    const gif = await add("gif.js", await script("workers/gif.ts", true));
    await write("anton-OFL.txt", read("anton-OFL.txt"));

    let css = await read("style.css").text();
    css = replace(css, 'url("font.woff2")', `url("${font}")`);
    css = replace(css, 'url("anton.woff2")', `url("${anton}")`);
    css = replace(css, 'url("font-front.woff2")', `url("data:font/woff2;base64,${await base64("font-front.woff2")}")`);
    css = await minifyCSS(css);

    let js = await script("app.ts", true, { BUILT: "true" });
    js = replace(js, '"encode.js"', `"${encode}"`);
    js = replace(js, '"gif.js"', `"${gif}"`);
    if (js.includes("</script")) throw new Error("the script would end its own tag");

    html = html.replace(/\n\s+/g, "\n");
    html = replace(html, "script-src 'self'", `script-src 'self' 'sha256-${sha256(js, "base64")}'`);
    html = replace(html, "style-src 'self'", `style-src 'sha256-${sha256(css, "base64")}'`);
    html = replace(html, "font-src 'self'", "font-src 'self' data:");
    html = replace(html, '<img src="icon.svg"', `<img src="data:image/svg+xml;base64,${await base64("icon.svg")}"`);
    html = replace(html, 'href="icon.svg"', `href="${icon}"`);
    html = replace(html, 'href="font.woff2"', `href="${font}"`);
    html = replace(html, '<link rel="stylesheet" href="style.css" />', `<style>${css}</style>`);
    html = replace(html, '<script defer src="app.js"></script>\n', "");
    html = replace(html, "</body>", `<script>${js}</script>\n</body>`);
    await write("index.html", html);

    // Anton is left out: most computers have Impact, and it's kept once it's used.
    const FILES = JSON.stringify(["./", font, icon, encode, gif]);
    const version = short(html + (await script("workers/sw.ts", true, { FILES })));
    await write("sw.js", await script("workers/sw.ts", true, { FILES, VERSION: `"images-${version}"` }));
}

async function minifyCSS(css: string) {
    const { outputs } = await Bun.build({
        entrypoints: ["style.css"],
        files: { "style.css": css },
        external: ["*"],
        minify: true,
    });
    return (await outputs[0]!.text()).trim();
}

if (import.meta.main) await build(`${import.meta.dir}/dist`);
