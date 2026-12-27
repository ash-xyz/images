// A small stand-in for GitHub Pages, for development and tests.

interface Options {
    port?: number;
    maxAge?: number;
    before?: (path: string) => unknown;
}

export function serve(dir: string, { port = 0, maxAge = 0, before }: Options = {}) {
    return Bun.serve({
        port,
        hostname: "127.0.0.1",
        async fetch(request) {
            const path = new URL(request.url).pathname;
            await before?.(path);
            const file = Bun.file(dir + (path === "/" ? "/index.html" : path));
            if (!(await file.exists())) return new Response("not found", { status: 404 });
            return new Response(file, { headers: { "cache-control": `max-age=${maxAge}` } });
        },
    });
}
