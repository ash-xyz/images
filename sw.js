"use strict";

// Filled in by build.py. Everything but the page itself has a hash in its name.
const VERSION = "images-__VERSION__";
const FILES = __FILES__;

addEventListener("install", (e) => {
    // Past the browser's own cache, which GitHub Pages sets to ten minutes.
    const fresh = FILES.map((f) => new Request(f, { cache: "reload" }));
    e.waitUntil(caches.open(VERSION).then((c) => c.addAll(fresh)).then(() => skipWaiting()));
});

addEventListener("activate", (e) => {
    // Keep the version before this one: a tab may still be running it.
    const tidy = async () => {
        const ours = (await caches.keys()).filter((k) => k.startsWith("images-") && k !== VERSION);
        await Promise.all(ours.slice(0, -1).map((k) => caches.delete(k)));
    };
    e.waitUntil(tidy());
});

addEventListener("fetch", (e) => {
    const { method, mode, url } = e.request;
    if (method !== "GET" || new URL(url).origin !== location.origin) return;
    e.respondWith(mode === "navigate" ? page(e.request) : file(e.request));
});

async function page(request) {
    const home = new URL("./", location).pathname;
    const cache = await caches.open(VERSION);
    return (new URL(request.url).pathname === home && (await cache.match("./"))) || fetch(request);
}

async function file(request) {
    const found = await caches.match(request);
    if (found) return found;
    const response = await fetch(request);
    if (response.ok) (await caches.open(VERSION)).put(request, response.clone());
    return response;
}
