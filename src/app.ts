import type { EncodeWorker, FrameToWrite, Gif, GifWorker } from "./types";

declare const BUILT: boolean | undefined; // set by build.ts

const $ = (id: string) => document.getElementById(id)!;
const button = (id: string) => $(id) as HTMLButtonElement;
const canvas = $("canvas") as HTMLCanvasElement;
const ctx = canvas.getContext("2d")!;
const stage = $("stage");
const frame = $("frame");
const typing = $("typing") as HTMLTextAreaElement;
const mirror = $("mirror");
const list = $("layers");

const LINE = 1.15; // line height, as a multiple of font size
const SNAP = 8; // screen pixels within which a drag sticks
const PREVIEW = 2560; // longest side of the copy we draw while editing
const GIF_SIDE = 1000; // longest side of a GIF made from a still background
const HINT = "#66b2a6"; // text nobody has typed over yet
const IOS = /iP(hone|ad|od)/.test(navigator.userAgent) ||
    (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

/* ---------- state ----------
   Units are pixels of the first image. y = 0 is the top of that image, so the
   caption bar sits at negative y and nothing moves when it comes and goes.
   Layers are plain objects, bottom first. Image pixels live in `asset`, which
   never changes, so a snapshot for undo is a shallow copy. */
interface Asset {
    id: number;
    blob: Blob;
    bytes: ArrayBuffer;
    preview: Picture; // what we draw while editing
    reduced?: boolean; // the preview is smaller than the original
    gif?: Gif;
    player?: Player;
    thumb: HTMLCanvasElement;
    w: number;
    h: number;
}
type Picture = ImageBitmap | HTMLImageElement | HTMLCanvasElement;
type MovingAsset = Asset & { gif: Gif; player: Player };

interface TextLayer {
    id: number;
    type: "text";
    text: string;
    fresh?: boolean; // nobody has typed over it yet
    caption?: boolean;
    x: number;
    y: number;
    w: number;
    size: number;
    color: string;
    outline: boolean;
    asset?: undefined;
    base?: undefined;
}
interface ImageLayer {
    id: number;
    type: "image";
    asset: Asset;
    base?: boolean; // the first image, which everything else sits on
    x: number;
    y: number;
    w: number;
    h: number;
    fresh?: undefined;
    caption?: undefined;
}
type Layer = TextLayer | ImageLayer;

interface Doc {
    w: number;
    h: number;
    layers: Layer[];
    sel: number;
}

let doc: Doc = { w: 0, h: 0, layers: [], sel: 0 };
let editing = false;
let scale = 1; // CSS pixels per unit
let nextId = 1;

const selected = () => doc.layers.find((l) => l.id === doc.sel);
const isText = (l: Layer | undefined): l is TextLayer => !!l && l.type === "text";
const caption = (d = doc) => d.layers.find((l): l is TextLayer => !!l.caption);

let history: Doc[] = [];
let at = -1;
let lastTag = "";
let lastTime = 0;

const clone = (d: Doc): Doc => ({ ...d, layers: d.layers.map((l) => ({ ...l })) });

// Call after a change. Quick repeats with the same tag become one undo step.
function save(tag = "") {
    const now = performance.now();
    const merge = tag && tag === lastTag && now - lastTime < 600 && at === history.length - 1;
    history.length = merge ? at : at + 1;
    history.push(clone(doc));
    if (history.length > 100) history.shift();
    at = history.length - 1;
    lastTag = tag;
    lastTime = now;
    changed();
}

function changed() {
    keepDraft();
    unsent = null;
    if (!saving) $("save").textContent = "[save]";
}

function travel(step: number) {
    if (!history[at + step]) return;
    at += step;
    lastTag = "";
    const wasEditing = editing;
    editing = false;
    doc = clone(history[at]);
    const l = selected();
    if (wasEditing && isText(l)) edit(l);
    else typing.blur();
    changed();
    render();
}

/* ---------- text layout ---------- */
const font = (l: TextLayer, size: number) =>
    l.caption
        ? `700 ${size}px "Helvetica Neue", Helvetica, Arial, sans-serif`
        : `400 ${size}px Meme, Impact, sans-serif`;

type Line = [text: string, start: number]; // where its first character is in the whole text
const layouts = new Map<string, Line[]>();
const layoutKey = (l: TextLayer) => `${l.caption ? 1 : 0}|${l.size}|${l.w}|${l.text}`;

// The browser breaks the lines, so they match the textarea exactly.
function layout(l: TextLayer): Line[] {
    const key = layoutKey(l);
    let out = layouts.get(key);
    if (out) return out;

    const px = l.size * scale;
    mirror.style.font = font(l, px);
    mirror.style.lineHeight = `${LINE}`;
    mirror.style.width = l.w * scale + "px";
    out = [];
    const range = document.createRange();
    let base = 0;
    for (const para of l.text.split("\n")) {
        mirror.textContent = para;
        if (!para || mirror.offsetHeight < px * LINE * 1.5) {
            out.push([para, base]);
        } else {
            const node = mirror.firstChild!;
            let start = 0;
            let top: number | null = null;
            let i = 0;
            for (const ch of para) {
                range.setStart(node, i);
                range.setEnd(node, i + ch.length);
                const rects = range.getClientRects();
                if (rects.length) {
                    const y = rects[rects.length - 1].top;
                    if (top === null) top = y;
                    else if (y > top + px * LINE * 0.5) {
                        out.push([para.slice(start, i).trimEnd(), base + start]);
                        start = i;
                        top = y;
                    }
                }
                i += ch.length;
            }
            out.push([para.slice(start), base + start]);
        }
        base += para.length + 1;
    }
    if (layouts.size > 300) layouts.clear();
    layouts.set(key, out);
    return out;
}

const heightOf = (l: Layer) => (isText(l) ? layout(l).length * l.size * LINE : l.h);

// Keeps the caption in its bar and returns the bar's height.
function barHeight(d = doc) {
    const c = caption(d);
    if (!c) return 0;
    c.x = d.w * 0.03;
    c.w = d.w * 0.94;
    const h = Math.round(heightOf(c) + c.size * 0.8);
    c.y = -h + c.size * 0.4;
    return h;
}

/* ---------- drawing ---------- */
type Context = CanvasRenderingContext2D;

function drawText(c: Context, l: TextLayer) {
    const lines = layout(l);
    c.font = font(l, l.size);
    c.textAlign = "center";
    c.textBaseline = "alphabetic";
    if ("textRendering" in c) c.textRendering = "geometricPrecision";
    const m = c.measureText("x");
    const up = m.fontBoundingBoxAscent;
    const first = l.y + (l.size * LINE - up - m.fontBoundingBoxDescent) / 2 + up;
    const x = l.x + l.w / 2;
    if (l.outline) {
        c.lineJoin = "round";
        c.lineWidth = l.size * 0.14;
        c.strokeStyle = l.color === "#ffffff" && !l.fresh ? "#000000" : "#ffffff";
        lines.forEach(([t], i) => c.strokeText(t, x, first + i * l.size * LINE));
    }
    c.fillStyle = l.fresh ? HINT : l.color;
    lines.forEach(([t], i) => c.fillText(t, x, first + i * l.size * LINE));
}

// Used for both the screen and the export.
type Pixels = (a: Asset) => Picture;

function paint(c: Context, s: number, bar: number, pixels: Pixels, d: Pick<Doc, "w" | "layers"> = doc) {
    if (bar) {
        c.setTransform(s, 0, 0, s, 0, 0);
        c.fillStyle = "#ffffff";
        c.fillRect(0, 0, d.w, bar);
    }
    paintLayers(c, s, bar, pixels, d.layers);
}

function paintLayers(c: Context, s: number, bar: number, pixels: Pixels, layers: Layer[]) {
    c.setTransform(s, 0, 0, s, 0, bar * s);
    c.imageSmoothingQuality = "high";
    for (const l of layers) {
        if (isText(l)) drawText(c, l);
        else c.drawImage(pixels(l.asset), l.x, l.y, l.w, l.h);
    }
}

function paintScreen(bar: number) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    paint(ctx, scale * (devicePixelRatio || 1), bar, (a) => a.preview);
}

let queued = false;
function render() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
        queued = false;
        draw();
    });
}

function draw() {
    const open = doc.layers.length > 0;
    $("empty").hidden = open;
    $("editor").hidden = $("file-actions").hidden = !open;
    if (!open) return;

    let bar = barHeight();
    const narrow = innerWidth <= 700;
    const room = narrow
        ? innerHeight * 0.6
        : innerHeight - (stage.getBoundingClientRect().top + scrollY) - 24;
    const fit = Math.min(
        $("stage-wrap").clientWidth / doc.w,
        Math.max(room, 240) / (doc.h + bar),
        Math.max(1, 480 / doc.w)
    );
    if (fit !== scale) {
        scale = fit;
        bar = barHeight();
    }
    const dpr = devicePixelRatio || 1;
    const w = Math.round(doc.w * scale * dpr);
    const h = Math.round((doc.h + bar) * scale * dpr);
    if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        stage.style.width = w / dpr + "px";
        stage.style.height = h / dpr + "px";
    }
    playGIFs();
    paintScreen(bar);
    placeFrame(bar);
    drawTools();
    drawLayers();
}

function placeFrame(bar: number) {
    const l = selected();
    frame.hidden = !l;
    drawGuides(bar);
    typing.hidden = !editing;
    if (!l) return;
    const x = l.x * scale;
    const y = (l.y + bar) * scale;
    const w = l.w * scale;
    const h = heightOf(l) * scale;
    frame.style.transform = `translate(${x}px, ${y}px)`;
    frame.style.width = w + "px";
    frame.style.height = h + "px";
    frame.dataset.handles = l.base || l.caption ? "none" : l.type;
    if (editing && isText(l)) {
        typing.style.font = font(l, l.size * scale);
        typing.style.lineHeight = `${LINE}`;
        typing.style.width = w + "px";
        // Impact is taller than its line; without the slack the textarea scrolls.
        typing.style.height = h + l.size * scale * 0.3 + "px";
        typing.style.transform = `translate(${x}px, ${y}px)`;
    }
}

function drawGuides(bar: number) {
    const px = (n: number) => n * scale + "px";
    $("guides").replaceChildren(...(drag?.guides || []).map(({ axis, at, from, to }) => {
        const div = document.createElement("div");
        const s = div.style;
        if (axis === "x") [s.left, s.top, s.width, s.height] = [px(at - 0.5 / scale), px(from + bar), "1px", px(to - from)];
        else [s.left, s.top, s.width, s.height] = [px(from), px(at + bar - 0.5 / scale), px(to - from), "1px"];
        return div;
    }));
}

/* ---------- playing GIFs ----------
   Each GIF has one canvas, moved on to whichever frame is due. */
class Player {
    gif: Gif;
    canvas = document.createElement("canvas");
    ctx: Context;
    image: ImageData;
    pixels: Uint32Array;
    at = -1;
    under: Uint32Array | null = null; // what a "restore previous" frame covered

    constructor(gif: Gif) {
        this.gif = gif;
        this.canvas.width = gif.w;
        this.canvas.height = gif.h;
        this.ctx = this.canvas.getContext("2d")!;
        this.image = this.ctx.createImageData(gif.w, gif.h);
        this.pixels = new Uint32Array(this.image.data.buffer);
    }

    // Frames build on each other, so going back means starting over.
    show(i: number) {
        if (i === this.at) return false;
        if (i < this.at) {
            this.pixels.fill(0);
            this.at = -1;
        }
        while (this.at < i) this.next();
        this.ctx.putImageData(this.image, 0, 0);
        return true;
    }

    next() {
        const { gif, pixels } = this;
        const last = gif.frames[this.at];
        if (last && last.disposal === 2) {
            const right = Math.min(gif.w, last.x + last.w);
            const bottom = Math.min(gif.h, last.y + last.h);
            for (let y = last.y; y < bottom; y++) pixels.fill(0, y * gif.w + last.x, y * gif.w + right);
        } else if (last && last.disposal === 3) {
            pixels.set(this.under!);
        }
        const f = gif.frames[++this.at];
        if (f.disposal === 3) this.under = pixels.slice();
        const w = Math.min(f.w, gif.w - f.x);
        const h = Math.min(f.h, gif.h - f.y);
        for (let y = 0; y < h; y++) {
            let from = y * f.w;
            let to = (f.y + y) * gif.w + f.x;
            for (let x = 0; x < w; x++, from++, to++) {
                const c = f.colors[f.pixels[from]];
                if (c) pixels[to] = c;
            }
        }
    }
}

const gifsIn = (d: Doc) => [...new Set(d.layers.map((l) => l.asset).filter((a): a is MovingAsset => !!a?.gif))];

function frameAt(gif: Gif, time: number) {
    const t = time % gif.total;
    let i = gif.frames.length - 1;
    while (gif.starts[i] > t) i--;
    return i;
}

let playTimer: number | undefined;

// Shows the frames that are due, and comes back when the next one is.
function playGIFs() {
    clearTimeout(playTimer);
    const gifs = gifsIn(doc);
    if (!gifs.length) return false;
    const now = performance.now() / 10;
    let moved = false;
    let wait = Infinity;
    for (const { gif, player } of gifs) {
        const i = frameAt(gif, now);
        if (player.show(i)) moved = true;
        wait = Math.min(wait, gif.starts[i] + gif.frames[i].delay - (now % gif.total));
    }
    playTimer = setTimeout(() => {
        requestAnimationFrame(() => {
            if (doc.layers.length && playGIFs()) paintScreen(barHeight());
        });
    }, wait * 10);
    return moved;
}

/* ---------- toolbar and layer list ---------- */
function press(id: string, on: boolean, enabled: boolean) {
    button(id).setAttribute("aria-pressed", `${on}`);
    button(id).disabled = !enabled;
}

function drawTools() {
    const l = selected();
    const t = isText(l);
    button("smaller").disabled = button("bigger").disabled = !t;
    press("white", t && l.color === "#ffffff", t);
    press("black", t && l.color === "#000000", t);
    press("outline", t && l.outline, t);
    press("caption", !!caption(), true);
    const i = l ? doc.layers.indexOf(l) : -1;
    button("up").disabled = !l || i === doc.layers.length - 1;
    button("down").disabled = !l || i === 0;
}

const rows = new Map<number, HTMLLIElement>();

function drawLayers() {
    const n = doc.layers.length;
    const seen = new Set();
    for (let k = 0; k < n; k++) {
        const l = doc.layers[n - 1 - k]; // top layer first
        seen.add(l.id);
        let li = rows.get(l.id);
        if (!li) {
            li = document.createElement("li");
            li.dataset.id = `${l.id}`;
            if (l.asset) li.append(l.asset.thumb);
            const name = document.createElement("button");
            name.type = "button";
            name.className = "name";
            li.append(name);
            if (!l.base) {
                const x = document.createElement("button");
                x.type = "button";
                x.className = "remove";
                x.textContent = "[x]";
                x.setAttribute("aria-label", "remove layer");
                li.append(x);
            }
            rows.set(l.id, li);
        }
        const label = isText(l) ? l.text.replace(/\s+/g, " ") || " " : l.base ? "background" : "image";
        const name = li.querySelector(".name")!;
        if (name.textContent !== label) name.textContent = label;
        li.classList.toggle("selected", l.id === doc.sel);
        li.classList.toggle("hint", !!l.fresh);
        if (list.children[k] !== li) list.insertBefore(li, list.children[k] || null);
    }
    for (const [id, li] of rows) {
        if (!seen.has(id)) {
            li.remove();
            rows.delete(id);
        }
    }
}

/* ---------- editing ---------- */
function edit(l: TextLayer, from = l.text.length, to = from) {
    doc.sel = l.id;
    editing = true;
    typing.hidden = false; // can't focus it while it's hidden
    if (typing.value !== l.text) typing.value = l.text;
    typing.focus({ preventScroll: true });
    if (l.fresh) typing.select();
    else typing.setSelectionRange(from, to);
    render();
}

function stopEditing() {
    if (!editing) return;
    editing = false;
    const l = selected();
    if (isText(l)) {
        const text = l.text.trimEnd();
        if (!text) {
            doc.layers = doc.layers.filter((o) => o !== l);
            doc.sel = 0;
            save();
        } else {
            l.text = text;
        }
    }
    typing.blur();
    render();
}

function select(id: number) {
    if (doc.sel !== id) stopEditing();
    doc.sel = id;
    render();
}

function remove(l: Layer | undefined) {
    if (!l || l.base) return;
    editing = false;
    typing.blur();
    doc.layers = doc.layers.filter((o) => o !== l);
    if (doc.sel === l.id) doc.sel = 0;
    save();
    render();
}

function moveLayer(l: Layer, to: number) {
    const from = doc.layers.indexOf(l);
    to = Math.max(0, Math.min(doc.layers.length - 1, to));
    if (from < 0 || from === to) return false;
    doc.layers.splice(from, 1);
    doc.layers.splice(to, 0, l);
    render();
    return true;
}

function textLayer(place: "top" | "middle" | "bottom"): TextLayer {
    const size = Math.max(12, Math.min(doc.w, doc.h) * 0.13);
    const h = size * LINE;
    const y = { top: doc.h * 0.03, bottom: doc.h * 0.97 - h, middle: (doc.h - h) / 2 }[place];
    return {
        id: nextId++, type: "text", text: "Text", fresh: true,
        x: doc.w * 0.05, y, w: doc.w * 0.9, size, color: "#ffffff", outline: true,
    };
}

function addText() {
    stopEditing();
    // Top, then bottom, then the middle.
    const texts = doc.layers.filter((l) => isText(l) && !l.caption);
    const mid = (l: Layer) => l.y + heightOf(l) / 2;
    const place = !texts.some((l) => mid(l) < doc.h / 3) ? "top"
        : !texts.some((l) => mid(l) > (doc.h * 2) / 3) ? "bottom" : "middle";
    const l = textLayer(place);
    doc.layers.push(l);
    doc.sel = l.id;
    save();
    edit(l);
}

function toggleCaption() {
    const old = caption();
    if (old) {
        const { size, y } = textLayer("top");
        Object.assign(old, { caption: false, size, y, x: doc.w * 0.05, w: doc.w * 0.9, color: "#ffffff", outline: true });
        save();
        render();
        return;
    }
    let l = selected();
    if (!isText(l)) {
        l = textLayer("top");
        doc.layers.push(l);
    }
    Object.assign(l, { caption: true, size: Math.max(12, doc.w * 0.07), color: "#000000", outline: false });
    doc.sel = l.id;
    save();
    edit(l);
}

function style(change: (l: TextLayer) => void, tag?: string) {
    const l = selected();
    if (!isText(l)) return;
    change(l);
    save(tag);
    render();
}

const paintText = (color: string) => style((l) => (l.color = color));
const toggleOutline = () => style((l) => (l.outline = !l.outline));
const resizeText = (f: number) =>
    style((l) => {
        l.size = Math.max(8, Math.min(doc.w, l.size * f));
    }, "size" + doc.sel);

function startOver() {
    stopEditing();
    doc = { w: 0, h: 0, layers: [], sel: 0 };
    fail("");
    save(); // so undo brings the old one back
    render();
}

/* ---------- images in ---------- */
async function decode(blob: Blob) {
    try {
        return await createImageBitmap(blob);
    } catch {
        // SVGs, mostly. From a blob address, one with HTML inside can't be saved.
        const img = new Image();
        img.src = blob.type === "image/svg+xml"
            ? "data:image/svg+xml," + encodeURIComponent(await blob.text())
            : URL.createObjectURL(blob);
        try {
            await img.decode();
        } finally {
            URL.revokeObjectURL(img.src);
        }
        return img;
    }
}

function shrink(src: Picture, w: number, h: number) {
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    const x = c.getContext("2d")!;
    x.imageSmoothingQuality = "high";
    x.drawImage(src, 0, 0, c.width, c.height);
    return c;
}

const release = (src: Picture) => {
    if ("close" in src) src.close();
};

async function load(blob: Blob): Promise<Asset> {
    const bytes = await blob.arrayBuffer(); // for the draft
    if (blob.type === "image/gif") {
        const gif = await gifWorker(0)({ decode: bytes });
        if (gif === null) throw new Error("not a real GIF"); // undefined may be a misnamed PNG
        if (gif && gif.frames.length > 1) {
            const player = new Player(gif);
            player.show(0);
            const { w, h } = gif;
            return { id: nextId++, blob, bytes, gif, player, preview: player.canvas, thumb: thumbnail(player.canvas, w, h), w, h };
        }
    }
    const src = await decode(blob);
    const [w, h] = "naturalWidth" in src ? [src.naturalWidth, src.naturalHeight] : [src.width, src.height];
    if (!w || !h) throw new Error("empty image");
    const f = Math.min(1, PREVIEW / Math.max(w, h));
    const preview = f < 1 ? shrink(src, w * f, h * f) : src;
    if (f < 1) release(src); // exporting decodes the original again
    return { id: nextId++, blob, bytes, preview, reduced: f < 1, thumb: thumbnail(preview, w, h), w, h };
}

function thumbnail(src: Picture, w: number, h: number) {
    const thumb = document.createElement("canvas");
    thumb.width = thumb.height = 56;
    const t = Math.min(56 / w, 56 / h);
    const c = thumb.getContext("2d")!;
    c.imageSmoothingQuality = "high";
    c.drawImage(src, (56 - w * t) / 2, (56 - h * t) / 2, w * t, h * t);
    return thumb;
}

function place(asset: Asset) {
    getEncoder(); // so it's ready by the time they save
    stopEditing();
    const l: ImageLayer = { id: nextId++, type: "image", asset, x: 0, y: 0, w: asset.w, h: asset.h };
    if (!doc.layers.length) {
        l.base = true;
        doc = { w: asset.w, h: asset.h, layers: [l], sel: 0 };
        const t = textLayer("top");
        doc.layers.push(t);
        doc.sel = t.id;
        save();
        $("empty").hidden = true;
        $("editor").hidden = false; // so the text can take focus now
        edit(t);
    } else {
        const f = Math.min(1, (doc.w * 0.5) / asset.w, (doc.h * 0.5) / asset.h);
        l.w = asset.w * f;
        l.h = asset.h * f;
        l.x = (doc.w - l.w) / 2;
        l.y = (doc.h - l.h) / 2;
        doc.layers.push(l);
        doc.sel = l.id;
        save();
        render();
    }
}

function fail(message: string) {
    $("error").textContent = message;
    $("error").hidden = !message;
}

function addImages(files: Iterable<File | Blob>) {
    const images = [...files].filter((f) => f.type.startsWith("image/"));
    fail(images.length ? "" : "That isn't an image.");
    for (const f of images) {
        loading = loading
            .then(() => load(f))
            .then(place)
            .catch(() => fail("Couldn't open that image."));
    }
}

addEventListener("paste", (e) => {
    const data = e.clipboardData!;
    if (editing && data.getData("text/plain")) return; // ordinary text paste
    const files = [...data.files];
    if (files.length) {
        e.preventDefault();
        addImages(files);
        // Browsers only copy a GIF's current frame.
        if (files[0].type === "image/png" && /<img[^>]+src=["'][^"']*\.gif/i.test(data.getData("text/html").slice(0, 5000))) {
            fail("That GIF was copied as a still. Save it and drop the file in to keep it moving.");
        }
    } else if (!editing) {
        fail("There's no image on the clipboard.");
    }
});

// For phones, which have no key to paste with.
async function pasteImage() {
    try {
        const files: Blob[] = [];
        for (const item of await navigator.clipboard.read()) {
            const type = item.types.find((t) => t.startsWith("image/"));
            if (type) files.push(await item.getType(type));
        }
        if (files.length) addImages(files);
        else fail("There's no image on the clipboard.");
    } catch {
        fail("Couldn't read the clipboard.");
    }
}

addEventListener("dragover", (e) => e.preventDefault());
addEventListener("drop", (e) => {
    e.preventDefault();
    addImages(e.dataTransfer!.files);
});

const picker = $("file") as HTMLInputElement;
picker.addEventListener("change", () => {
    if (picker.files!.length) addImages(picker.files!);
    picker.value = "";
});

/* ---------- images out ---------- */

// Starts a worker and returns a function that asks it things. The answer is
// undefined if it fails.
function service(file: string) {
    const worker = new Worker(file);
    const waiting = new Map<number, (result: any) => void>();
    let n = 0;
    const answer = (id: number, result?: unknown) => {
        waiting.get(id)?.(result);
        waiting.delete(id);
    };
    worker.onmessage = ({ data }) => answer(data.id, data.result);
    worker.onerror = () => [...waiting.keys()].forEach((id) => answer(id));
    return (question: object, transfer: Transferable[] = []) =>
        new Promise<any>((done) => {
            waiting.set(++n, done);
            worker.postMessage({ id: n, ...question }, transfer);
        });
}

// What to export: everything but the text nobody typed over.
function finished() {
    const d = clone(doc);
    d.layers = d.layers.filter((l) => !l.fresh);
    return d;
}

// Chrome runs toBlob in idle time and can sit on it for seconds, so images are
// encoded in a worker. toBlob is the fallback.
let encoder: EncodeWorker | undefined;
function getEncoder() {
    if (window.Worker && window.OffscreenCanvas) encoder ??= service("encode.js");
    return encoder;
}

async function encode(c: HTMLCanvasElement, type: string) {
    const options = { type, quality: 0.92 }; // PNGs ignore the quality
    const ask = getEncoder();
    let blob;
    if (ask) {
        const bitmap = await createImageBitmap(c);
        blob = await ask({ bitmap, options }, [bitmap]);
    }
    return blob || new Promise<Blob | null>((done) => c.toBlob(done, type, options.quality));
}

// A photo is several times bigger as a PNG, and was a JPEG to begin with.
const photo = () => doc.layers.find((l) => l.base)!.asset!.blob.type === "image/jpeg";

async function exportStill(type: string) {
    const d = finished();
    const bar = barHeight(d);
    const full = new Map<Asset, Picture>();
    for (const { asset } of d.layers) {
        if (asset && asset.reduced && !full.has(asset)) full.set(asset, await decode(asset.blob));
    }
    const area = d.w * (d.h + bar);
    const s = IOS ? Math.min(1, Math.sqrt(16777216 / area)) : 1; // iOS canvas limit
    const c = document.createElement("canvas");
    c.width = Math.floor(d.w * s);
    c.height = Math.floor((d.h + bar) * s);
    paint(c.getContext("2d")!, s, bar, (a) => full.get(a) || a.preview, d);
    for (const src of full.values()) release(src);
    const blob = await encode(c, type);
    if (!blob) throw new Error("export failed");
    return blob;
}

const gifWorkers: GifWorker[] = [];
const gifWorker = (i: number) => (gifWorkers[i] ??= service("gif.js"));

// When something changes, over one loop of the longest GIF: [time, how long].
function timeline(gifs: Gif[]) {
    const total = Math.max(...gifs.map((g) => g.total));
    const times = new Set<number>();
    for (const g of gifs) {
        for (let loop = 0; loop < total; loop += g.total) {
            for (const start of g.starts) if (loop + start < total) times.add(loop + start);
        }
    }
    const kept: number[] = [];
    for (const t of [...times].sort((a, b) => a - b)) {
        // Browsers slow down frames shorter than 2/100s.
        if (!kept.length || (t - kept.at(-1)! >= 2 && total - t >= 2)) kept.push(t);
    }
    return kept.map((t, i) => [t, (kept[i + 1] ?? total) - t] as const);
}

async function exportGIF(progress: (percent: number) => void) {
    const d = finished();
    const bar = barHeight(d);
    const still = !d.layers.find((l) => l.base)!.asset!.gif;
    const s = still ? Math.min(1, GIF_SIDE / Math.max(d.w, d.h + bar)) : 1;
    const w = Math.max(1, Math.round(d.w * s));
    const h = Math.max(1, Math.round((d.h + bar) * s));
    const surface = (options?: CanvasRenderingContext2DSettings) => {
        const c = document.createElement("canvas");
        c.width = w;
        c.height = h;
        return c.getContext("2d", options)!;
    };

    // Everything between two GIFs never changes, so it's drawn only once.
    const parts: ({ l: Layer; c?: undefined } | { l?: undefined; c: Context })[] = [];
    for (const l of d.layers) {
        if (l.asset?.gif) {
            parts.push({ l });
            continue;
        }
        let c = parts.at(-1)?.c;
        if (!c) parts.push({ c: (c = surface()) });
        paintLayers(c, s, bar, (a) => a.preview, [l]);
    }
    const gifs = gifsIn(d);
    const players = new Map(gifs.map((a) => [a as Asset, new Player(a.gif)]));
    const x = surface({ willReadFrequently: true });
    const compose = (time: number) => {
        x.setTransform(1, 0, 0, 1, 0, 0);
        x.clearRect(0, 0, w, h);
        for (const [a, player] of players) player.show(frameAt(a.gif!, time));
        paint(x, s, bar, (a) => a.preview, { w: d.w, layers: [] });
        for (const { l, c } of parts) {
            if (l) {
                paintLayers(x, s, bar, (a) => players.get(a)!.canvas, [l]);
            } else {
                x.setTransform(1, 0, 0, 1, 0, 0);
                x.drawImage(c.canvas, 0, 0);
            }
        }
        return new Uint32Array(x.getImageData(0, 0, w, h).data.buffer);
    };

    const frames = timeline(gifs.map((a) => a.gif));
    const crew = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));

    // Normally each frame holds only what changed. That can't turn a pixel
    // see-through again, so if one needs to, every frame is written whole.
    const write = async (whole: boolean) => {
        const chunks: (Uint8Array<ArrayBuffer> | null | undefined)[] = [];
        const running = new Set<Promise<void>>();
        let before: Uint32Array | null = null;
        let held: FrameToWrite | null = null; // the last frame, until we know how long it lasts
        const send = async (frame: FrameToWrite) => {
            while (running.size >= crew) await Promise.race(running);
            const i = chunks.length;
            chunks.push(null);
            const job = gifWorker(i % crew)({ frame }, [frame.pixels]).then((bytes) => {
                chunks[i] = bytes;
                running.delete(job);
            });
            running.add(job);
        };
        for (let k = 0; k < frames.length; k++) {
            const [time, delay] = frames[k];
            const now = compose(time);
            const box = before ? difference(before, now, w, h) : [0, 0, w, h];
            if (!box) {
                held!.delay += delay;
                continue;
            }
            const [bx, by, bw, bh] = whole ? [0, 0, w, h] : box;
            const pixels = new Uint32Array(bw * bh);
            for (let y = 0, o = 0; y < bh; y++) {
                for (let i = (by + y) * w + bx, end = i + bw; i < end; i++, o++) {
                    if (!whole && now[i] >>> 31 === 0 && (!before || before[i] >>> 31)) {
                        await Promise.all(running);
                        return null;
                    }
                    pixels[o] = !whole && before && now[i] === before[i] ? 0 : now[i];
                }
            }
            if (held) await send(held);
            held = { pixels: pixels.buffer, x: bx, y: by, w: bw, h: bh, delay, disposal: whole ? 2 : 1 };
            before = now;
            progress(Math.round((k / frames.length) * 100));
        }
        await send(held!);
        await Promise.all(running);
        return chunks;
    };
    const chunks = (await write(false)) || (await write(true));
    if (!chunks?.every((c) => !!c)) throw new Error("export failed");
    const head = new Uint8Array([w & 255, w >> 8, h & 255, h >> 8, 0, 0, 0, 0x21, 0xff, 11]);
    const forever = new Uint8Array([3, 1, 0, 0, 0]);
    return new Blob(["GIF89a", head, "NETSCAPE2.0", forever, ...chunks, ";"], { type: "image/gif" });
}

// The box around every pixel that changed, or null if none did.
function difference(a: Uint32Array, b: Uint32Array, w: number, h: number): [number, number, number, number] | null {
    let top = 0;
    let bottom = h - 1;
    const same = (y: number) => {
        for (let i = y * w, end = i + w; i < end; i++) if (a[i] !== b[i]) return false;
        return true;
    };
    while (top < h && same(top)) top++;
    if (top === h) return null;
    while (same(bottom)) bottom--;
    let left = w;
    let right = 0;
    for (let y = top; y <= bottom; y++) {
        const row = y * w;
        for (let x = 0; x < left; x++) if (a[row + x] !== b[row + x]) left = x;
        for (let x = w - 1; x > right; x--) if (a[row + x] !== b[row + x]) right = x;
    }
    right = Math.max(left, right);
    return [left, top, right - left + 1, bottom - top + 1];
}

let flashTimer: number | undefined;
function flash(word: string) {
    clearTimeout(flashTimer);
    $("copy").textContent = `[${word}]`;
    flashTimer = setTimeout(() => ($("copy").textContent = "[copy]"), 1500);
}

async function copyImage() {
    try {
        // Safari needs the promise handed over during the click itself.
        await navigator.clipboard.write([new ClipboardItem({ "image/png": exportStill("image/png") })]);
        fail("");
        flash(gifsIn(doc).length ? "copied one frame" : "copied"); // clipboards don't take GIFs
    } catch {
        fail("Couldn't copy the image. Save it instead.");
    }
}

let saving = false;
let unsent: File | null = null; // on iOS, a finished file waiting for another tap

async function saveImage() {
    if (saving) return;
    saving = true;
    try {
        let file = unsent;
        unsent = null;
        if (!file) {
            const moving = gifsIn(doc).length > 0;
            const blob = moving
                ? await exportGIF((n) => ($("save").textContent = `[saving ${n}%]`))
                : await exportStill(photo() ? "image/jpeg" : "image/png");
            const ending = blob.type === "image/gif" ? "gif" : blob.type === "image/jpeg" ? "jpg" : "png";
            file = new File([blob], "meme." + ending, { type: blob.type });
        }
        if (IOS && navigator.canShare && navigator.canShare({ files: [file] })) await share(file);
        else download(file);
        fail("");
    } catch {
        fail("Couldn't save the image.");
    }
    saving = false;
    $("save").textContent = unsent ? "[share]" : "[save]";
}

function download(file: File) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(file);
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

async function share(file: File) {
    try {
        await navigator.share({ files: [file] });
    } catch (e) {
        // A long export outlives the tap that started it, so ask for another.
        const why = (e as Error).name;
        if (why === "NotAllowedError") unsent = file;
        else if (why !== "AbortError") throw e;
    }
}

/* ---------- drafts ----------
   The current meme is kept in IndexedDB, to survive a refresh. Each open tab
   holds a lock on its own draft, so two tabs never write to the same one. */
interface Draft {
    time: number;
    w: number;
    h: number;
    sel: number;
    layers: (TextLayer | (Omit<ImageLayer, "asset"> & { asset: number }))[]; // the asset's id
}
interface StoredImage {
    type: string;
    bytes: ArrayBuffer;
}

let db: IDBDatabase;
let draft: string | null = null;
const kept = new Set<number>(); // ids of the images already stored

const result = <T>(request: IDBRequest<T>) =>
    new Promise<T>((done, failed) => {
        request.onsuccess = () => done(request.result);
        request.onerror = () => failed(request.error);
    });
const blobsOf = (id: string) => IDBKeyRange.bound([id], [id, []]);

// Runs on every change. Images are only stored once, so it's a tiny write.
function keepDraft() {
    if (!draft) return;
    try {
        const tx = db.transaction(["drafts", "blobs"], "readwrite");
        tx.onabort = () => kept.clear();
        const drafts = tx.objectStore("drafts");
        const blobs = tx.objectStore("blobs");
        const used = new Set<number>();
        const layers: Draft["layers"] = doc.layers.map((l) => {
            if (!l.asset) return l;
            const { id, blob, bytes } = l.asset;
            used.add(id);
            if (!kept.has(id)) blobs.put({ type: blob.type, bytes } satisfies StoredImage, [draft!, id]);
            kept.add(id);
            return { ...l, asset: id };
        });
        for (const id of kept) {
            if (!used.has(id)) {
                blobs.delete([draft!, id]);
                kept.delete(id);
            }
        }
        if (layers.length) drafts.put({ time: Date.now(), w: doc.w, h: doc.h, sel: doc.sel, layers } satisfies Draft, draft);
        else drafts.delete(draft);
        tx.commit(); // don't wait around, the page may be closing
    } catch {
        // Losing the draft is no reason to interrupt.
    }
}

// True if no other tab has it. Held until this tab goes away.
const hold = (id: string) =>
    new Promise<boolean>((done) => {
        navigator.locks
            .request("draft-" + id, { ifAvailable: true }, (lock) => {
                done(!!lock);
                return lock && new Promise(() => {});
            })
            .catch(() => done(false));
    });

function dropDraft(id: string) {
    const tx = db.transaction(["drafts", "blobs"], "readwrite");
    tx.objectStore("drafts").delete(id);
    tx.objectStore("blobs").delete(blobsOf(id));
}

async function restoreDraft() {
    const opening = indexedDB.open("images", 1);
    opening.onupgradeneeded = () => {
        opening.result.createObjectStore("drafts");
        opening.result.createObjectStore("blobs");
    };
    db = await result(opening);
    const drafts = db.transaction("drafts").objectStore("drafts");
    const [ids, saved] = await Promise.all([
        result(drafts.getAllKeys()) as Promise<string[]>,
        result<Draft[]>(drafts.getAll()),
    ]);
    const byId = new Map(ids.map((id, i) => [id, saved[i]!]));
    const others = ids.sort((a, b) => byId.get(b)!.time - byId.get(a)!.time);

    // This tab's own draft, else the latest one no tab has open, else a new one.
    let mine = sessionStorage.getItem("draft");
    for (let i = 0; mine && !(await hold(mine)); i++) {
        if (i === 5) mine = null; // a duplicated tab, not a refresh
        else await new Promise((done) => setTimeout(done, 50));
    }
    for (const id of others) {
        if (mine) break;
        if (await hold(id)) mine = id;
    }
    if (!mine) {
        mine = crypto.randomUUID();
        await hold(mine);
    }
    sessionStorage.setItem("draft", mine);
    draft = mine;

    const old = Date.now() - 7 * 24 * 3600 * 1000;
    for (const id of others) {
        if (id !== mine && byId.get(id)!.time < old && (await hold(id))) dropDraft(id);
    }

    const found = byId.get(mine);
    if (!found) return;

    // A picture too big for this device would crash the tab on every visit, so
    // two crashes in a row drop the draft. Leaving the page isn't a crash.
    const key = "opening-" + mine;
    const crashes = Number(localStorage.getItem(key));
    const settled = () => localStorage.removeItem(key);
    if (crashes >= 2) {
        settled();
        dropDraft(mine);
        return;
    }
    localStorage.setItem(key, `${crashes + 1}`);
    addEventListener("pagehide", settled, { once: true });

    const blobs = db.transaction("blobs").objectStore("blobs");
    const wanted = [...new Set(found.layers.map((l) => l.asset).filter((id) => id !== undefined))];
    const stored = await Promise.all(wanted.map((id) => result<StoredImage>(blobs.get([mine, id]))));
    nextId = Math.max(nextId, ...wanted, ...found.layers.map((l) => l.id)) + 1;
    const assets = new Map<number, Asset>();
    // Three at a time: a phone may not have room to decode a pile of photos.
    for (let i = 0; i < stored.length; i += 3) {
        const some = stored.slice(i, i + 3).map(({ type, bytes }) => load(new Blob([bytes], { type })));
        for (const [k, asset] of (await Promise.all(some)).entries()) {
            asset.id = wanted[i + k]!;
            kept.add(asset.id);
            assets.set(asset.id, asset);
        }
    }
    doc = {
        w: found.w, h: found.h, sel: found.sel,
        layers: found.layers.map((l) => (l.type === "image" ? { ...l, asset: assets.get(l.asset)! } : l)),
    };
    history = [clone(doc)];
    at = 0;
    render();
    setTimeout(settled, 1000);
}

/* ---------- pointer ---------- */
interface Point {
    x: number;
    y: number;
}

function point(e: MouseEvent): Point {
    const r = stage.getBoundingClientRect();
    return { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale - barHeight() };
}

// Text only catches the pointer where there are words, not across its whole box.
function wordsWidth(l: TextLayer) {
    ctx.font = font(l, l.size);
    return Math.max(l.size, ...layout(l).map(([t]) => ctx.measureText(t).width));
}

function hit(p: Point) {
    const pad = 6 / scale;
    for (let i = doc.layers.length - 1; i >= 0; i--) {
        const l = doc.layers[i]!;
        if (l.base) continue;
        const w = isText(l) && l.id !== doc.sel ? wordsWidth(l) : l.w;
        const x = l.x + (l.w - w) / 2;
        if (p.x > x - pad && p.x < x + w + pad && p.y > l.y - pad && p.y < l.y + heightOf(l) + pad) return l;
    }
}

/* ---------- sticking ----------
   Edges stick to edges and middles to middles, of the image and every layer.
   A box is { x: [left, middle, right], y: [top, middle, bottom] }. */
type Axis = "x" | "y";
type Box = Record<Axis, number[]>;
type Guide = { axis: Axis; at: number; from: number; to: number };
const axes = ["x", "y"] as const;

function boxOf(l: Layer): Box {
    const w = isText(l) ? wordsWidth(l) : l.w;
    const x = l.x + (l.w - w) / 2;
    const h = heightOf(l);
    return { x: [x, x + w / 2, x + w], y: [l.y, l.y + h / 2, l.y + h] };
}

// Calls back with every pair of lines close enough to stick.
function eachNear(
    box: Box, targets: Box[], axis: Axis,
    fn: (gap: number, i: number, at: number, target: Box) => void,
) {
    for (const t of targets) {
        for (const i of [0, 1, 2]) {
            for (const j of i === 1 ? [1] : [0, 2]) {
                const gap = t[axis][j] - box[axis][i];
                if (Math.abs(gap) * scale <= SNAP) fn(gap, i, t[axis][j], t);
            }
        }
    }
}

// Lowest wins: the nearest line, except that text would rather be centred.
const cost = (l: Layer, gap: number, i: number) => Math.abs(gap) + (isText(l) && i !== 1 ? SNAP / scale : 0);

// How far to shift along an axis to reach the best line.
function pull(l: Layer, box: Box, targets: Box[], axis: Axis) {
    let best = Infinity;
    let by = 0;
    eachNear(box, targets, axis, (gap, i) => {
        if (cost(l, gap, i) >= best) return;
        best = cost(l, gap, i);
        by = gap;
    });
    return by;
}

// The lines that now match, each long enough to reach what it matches.
function guidesFor(box: Box, targets: Box[], middlesOnly: boolean) {
    const found = new Map<string, Guide>();
    for (const axis of middlesOnly ? axes.slice(0, 1) : axes) {
        const across = axis === "x" ? "y" : "x";
        eachNear(box, targets, axis, (gap, i, at, t) => {
            if (Math.abs(gap) * scale > 0.05 || (middlesOnly && i !== 1)) return;
            const key = axis + Math.round(at * scale);
            const g = found.get(key) || { axis, at, from: Infinity, to: -Infinity };
            g.from = Math.min(g.from, box[across][0], t[across][0]);
            g.to = Math.max(g.to, box[across][2], t[across][2]);
            found.set(key, g);
        });
    }
    return [...found.values()];
}

function caretAt(l: TextLayer, p: Point) {
    const lines = layout(l);
    const row = Math.max(0, Math.min(lines.length - 1, Math.floor((p.y - l.y) / (l.size * LINE))));
    const [text, start] = lines[row];
    ctx.font = font(l, l.size);
    const left = l.x + (l.w - ctx.measureText(text).width) / 2;
    let i = 0;
    let before = 0;
    for (const ch of text) {
        const after = ctx.measureText(text.slice(0, i + ch.length)).width;
        if (p.x < left + (before + after) / 2) break;
        before = after;
        i += ch.length;
    }
    return start + i;
}

interface Drag {
    l: Layer;
    h: string | undefined; // the handle, if not the layer itself
    p: Point;
    orig: Layer;
    height: number;
    lines: Line[] | undefined;
    moved: boolean;
    box: Box;
    targets: Box[];
    guides: Guide[];
}
let drag: Drag | null = null;
let clicked: TextLayer | null = null;

// Keeps focus in the textarea while using the canvas or toolbar.
stage.addEventListener("mousedown", (e) => e.preventDefault());
for (const el of document.querySelectorAll(".tools, .header-row")) {
    el.addEventListener("mousedown", (e) => e.preventDefault());
}

stage.addEventListener("pointerdown", (e) => {
    if (e.button || !e.isPrimary) return;
    clicked = null;
    const p = point(e);
    const h = (e.target as HTMLElement).dataset.h;
    const l = h ? selected() : hit(p);
    if (!l) {
        select(0);
        return;
    }
    select(l.id);
    stage.setPointerCapture(e.pointerId);
    drag = { l, h, p, orig: { ...l }, height: heightOf(l), lines: isText(l) ? layout(l) : undefined, moved: false,
        box: boxOf(l), targets: doc.layers.filter((o) => o !== l && !o.caption).map(boxOf), guides: [] };
});

stage.addEventListener("pointermove", (e) => {
    if (!drag) {
        if (!(e.target as HTMLElement).dataset.h) stage.style.cursor = hit(point(e)) ? "move" : "default";
        return;
    }
    const { l, h, p, orig, height, box: start } = drag;
    const q = point(e);
    const dx = q.x - p.x;
    const dy = q.y - p.y;
    if (!drag.moved && Math.hypot(dx, dy) * scale < 4) return;
    drag.moved = true;
    if (l.caption) return;

    // Cmd or Ctrl turns sticking off.
    const targets = e.metaKey || e.ctrlKey ? [] : drag.targets;

    if (!h) {
        const shift = (by: number, axis: Axis) => start[axis].map((v) => v + by);
        const box = { x: shift(dx, "x"), y: shift(dy, "y") };
        l.x = orig.x + dx + pull(l, box, targets, "x");
        l.y = orig.y + dy + pull(l, box, targets, "y");
    } else if (isText(l) && isText(orig) && (h === "e" || h === "w")) {
        // The words rewrap as this moves, so only the middle can stick.
        const side = h === "e" ? 1 : -1;
        const fixed = side > 0 ? orig.x : orig.x + orig.w;
        l.w = Math.max(orig.size, orig.w + dx * side);
        const mid = fixed + (l.w / 2) * side;
        let best = SNAP / scale;
        for (const t of targets) {
            const w = (t.x[1] - fixed) * side * 2;
            const gap = Math.abs(t.x[1] - mid);
            if (w >= orig.size && gap <= best) {
                best = gap;
                l.w = w;
            }
        }
        l.x = side > 0 ? fixed : fixed - l.w;
    } else {
        // Scale from the opposite corner.
        const sx = h.includes("w") ? -1 : 1;
        const sy = h.includes("n") ? -1 : 1;
        const fixed = { x: sx < 0 ? orig.x + orig.w : orig.x, y: sy < 0 ? orig.y + height : orig.y };
        const min = 16 / scale / Math.min(orig.w, height);
        const d = (dx * sx * orig.w + dy * sy * height) / (orig.w ** 2 + height ** 2);
        let f = Math.max(1 + d, min);
        const grown = (axis: Axis) => start[axis].map((v) => fixed[axis] + (v - fixed[axis]) * f);
        const box = { x: grown("x"), y: grown("y") };
        let best = Infinity;
        let stuck = f;
        for (const axis of axes) {
            eachNear(box, targets, axis, (gap, i, at) => {
                const reach = start[axis][i]! - fixed[axis];
                const to = (at - fixed[axis]) / reach;
                if (Math.abs(reach) * scale < 1 || to < min || cost(l, gap, i) >= best) return;
                best = cost(l, gap, i);
                stuck = to;
            });
        }
        f = stuck;
        l.w = orig.w * f;
        if (isText(l) && isText(orig)) {
            l.size = orig.size * f;
            layouts.set(layoutKey(l), drag.lines!); // same line breaks at any size
        } else if (!isText(l)) {
            l.h = height * f;
        }
        l.x = sx < 0 ? fixed.x - l.w : fixed.x;
        l.y = sy < 0 ? fixed.y - height * f : fixed.y;
    }
    drag.guides = guidesFor(boxOf(l), targets, h === "e" || h === "w");
    render();
});

stage.addEventListener("pointerup", () => {
    if (!drag) return;
    if (drag.moved) save();
    else if (isText(drag.l) && !drag.h) clicked = drag.l;
    drag = null;
    render(); // clears the guides
});

stage.addEventListener("pointercancel", () => {
    if (drag) Object.assign(drag.l, drag.orig);
    drag = null;
    render();
});

// Focusing on click, not pointerup, is what gets iOS to show its keyboard.
stage.addEventListener("click", (e) => {
    const l = clicked;
    clicked = null;
    if (!l || !doc.layers.includes(l)) return;
    let from = caretAt(l, point(e));
    let to = from;
    if (e.detail === 2) {
        while (from > 0 && /\S/.test(l.text[from - 1])) from--;
        while (to < l.text.length && /\S/.test(l.text[to])) to++;
    } else if (e.detail > 2) {
        from = 0;
        to = l.text.length;
    }
    edit(l, from, to);
});

/* ---------- layer list ---------- */
let sorting: { l: Layer; y: number; active: boolean; changed: boolean } | null = null;

const layerOf = (el: Element) => {
    const li = el.closest("li");
    return li ? doc.layers.find((l) => l.id === +li.dataset.id!) : undefined;
};

list.addEventListener("pointerdown", (e) => {
    if (e.button || !e.isPrimary || (e.target as Element).closest(".remove")) return;
    const l = layerOf(e.target as Element);
    if (!l) return;
    select(l.id);
    sorting = { l, y: e.clientY, active: false, changed: false };
    list.setPointerCapture(e.pointerId);
});

list.addEventListener("pointermove", (e) => {
    if (!sorting) return;
    if (!sorting.active && Math.abs(e.clientY - sorting.y) < 4) return;
    sorting.active = true;
    list.classList.add("dragging");
    const r = list.getBoundingClientRect();
    const n = doc.layers.length;
    const row = Math.floor(((e.clientY - r.top) / r.height) * n);
    if (moveLayer(sorting.l, n - 1 - row)) sorting.changed = true;
});

function endSort() {
    if (sorting && sorting.changed) save();
    sorting = null;
    list.classList.remove("dragging");
}
list.addEventListener("pointerup", endSort);
list.addEventListener("pointercancel", endSort);

list.addEventListener("click", (e) => {
    const l = layerOf(e.target as Element);
    if (!l) return;
    if ((e.target as Element).closest(".remove")) remove(l);
    else select(l.id);
});

function step(by: number) {
    const l = selected();
    if (l && moveLayer(l, doc.layers.indexOf(l) + by)) save();
}

/* ---------- typing and keys ---------- */
typing.addEventListener("input", () => {
    const l = selected();
    if (!editing || !isText(l)) return;
    l.text = typing.value;
    l.fresh = false;
    save("type" + l.id);
    render();
});

typing.addEventListener("beforeinput", (e) => {
    if (e.inputType === "historyUndo" || e.inputType === "historyRedo") {
        e.preventDefault();
        travel(e.inputType === "historyUndo" ? -1 : 1);
    }
});

typing.addEventListener("blur", () => {
    if (document.hasFocus()) stopEditing(); // not when just switching windows
});

const arrows: Record<string, [number, number]> = {
    ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
};

addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    const key = e.key.toLowerCase();
    const l = selected();

    if (e.metaKey || e.ctrlKey) {
        if (key === "z" || (key === "y" && e.ctrlKey)) {
            e.preventDefault();
            travel(key === "y" || e.shiftKey ? 1 : -1);
        } else if (key === "s" && doc.layers.length) {
            e.preventDefault();
            saveImage();
        } else if (key === "c" && !e.shiftKey && doc.layers.length) {
            const words = editing && !l?.fresh && typing.selectionStart !== typing.selectionEnd;
            if (words || (!editing && String(getSelection()))) return;
            e.preventDefault();
            copyImage();
        }
        return;
    }

    if (editing) {
        if (e.key === "Escape") stopEditing();
        return;
    }
    if (e.altKey) return;
    const arrow = arrows[e.key];
    if (e.key === "Escape") {
        if (!$("keys").hidden) toggleKeys();
        else select(0);
    } else if (arrow && l) {
        e.preventDefault();
        if (l.base || l.caption) return;
        const by = (e.shiftKey ? 10 : 1) / scale;
        l.x += arrow[0] * by;
        l.y += arrow[1] * by;
        save("nudge" + l.id);
        render();
    } else if (e.key === "Enter") {
        if (!isText(l) || (e.target as Element).tagName === "BUTTON") return;
        e.preventDefault();
        edit(l);
    } else if (commands[key] && (doc.layers.length || key === "i")) {
        e.preventDefault(); // or "t" would type a t into the new text
        if (!e.repeat || repeats.includes(key)) commands[key](e);
    }
});

// Single keys, for when you're not typing. Listed under [?].
const repeats = "-_=+jk[]";
const commands: Record<string, (e: KeyboardEvent) => void> = {
    t: addText,
    i: () => choose(),
    c: toggleCaption,
    w: () => paintText("#ffffff"),
    b: () => paintText("#000000"),
    o: toggleOutline,
    "-": () => resizeText(1 / 1.1),
    _: () => resizeText(1 / 1.1),
    "=": () => resizeText(1.1),
    "+": () => resizeText(1.1),
    j: () => walk(-1),
    k: () => walk(1),
    "[": () => step(-1),
    "]": () => step(1),
    n: (e) => e.shiftKey && startOver(), // shift, because it clears everything
    delete: () => remove(selected()),
    backspace: () => remove(selected()),
    "?": toggleKeys,
};

// Selects the next layer up or down the list, starting from the top.
function walk(by: number) {
    const n = doc.layers.length;
    const l = selected();
    const i = l ? doc.layers.indexOf(l) : -1;
    select(doc.layers[i < 0 ? n - 1 : Math.max(0, Math.min(n - 1, i + by))]!.id);
}

function toggleKeys() {
    $("keys").hidden = !$("keys").hidden;
    $("help").setAttribute("aria-pressed", `${!$("keys").hidden}`);
    render(); // the image has more or less room now
}

if (!/Mac|iP/.test(navigator.userAgent)) {
    for (const el of document.querySelectorAll(".mod")) el.textContent = "ctrl";
}

/* ---------- buttons ---------- */
const on = (id: string, fn: () => void) => $(id).addEventListener("click", fn);
const choose = () => picker.click();
on("choose", choose);
on("add-image", choose);
on("paste", pasteImage);
on("paste-image", pasteImage);
on("add-text", addText);
on("smaller", () => resizeText(1 / 1.1));
on("bigger", () => resizeText(1.1));
on("white", () => paintText("#ffffff"));
on("black", () => paintText("#000000"));
on("outline", toggleOutline);
on("help", toggleKeys);
on("caption", toggleCaption);
on("up", () => step(1));
on("down", () => step(-1));
on("copy", copyImage);
on("save", saveImage);
on("new", startOver);

new ResizeObserver(render).observe($("stage-wrap"));
addEventListener("resize", render);

save();
// One at a time, so they stack in order. The last draft goes first.
let loading: Promise<void> = restoreDraft().catch(() => {});
document.fonts.load("40px Meme").then(() => {
    layouts.clear();
    render();
});

// The built site keeps itself on the device, so later visits skip the network.
// A new version downloads in the background and shows up on the next visit.
if (typeof BUILT !== "undefined" && "serviceWorker" in navigator) {
    addEventListener("load", () => navigator.serviceWorker.register("sw.js"));
}
