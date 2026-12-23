#!/usr/bin/env python3
"""Builds public/ into dist/: one page with everything it needs inside, plus the
few files it loads later. Needs only Python; esbuild is downloaded and checked."""

import base64
import hashlib
import io
import platform
import re
import shutil
import subprocess
import tarfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).parent
SRC = ROOT / "public"
OUT = ROOT / "dist"

ESBUILD = "0.28.2"
CHECKSUMS = {
    "darwin-arm64": "n4KqkOQrraxHJcgjM1RvwbigfQKIKJVpM7xp+KsxiyUSrRdIXnt73VhrPAx0fV44hgfmIVKjxMN9J1t5jySVkw==",
    "linux-x64": "4xTZr1FUmSoQW4XIWmit3tzQrUTZM+N3P0XV8xROKYF50XfI7xeO90+1bZvNwxIufQ9hDQVRJH5YhgPVF8A/HQ==",
}


def esbuild():
    arch = {"x86_64": "x64", "aarch64": "arm64"}.get(platform.machine(), platform.machine())
    name = f"{platform.system().lower()}-{arch}"
    binary = ROOT / ".cache" / f"esbuild-{ESBUILD}-{name}"
    if not binary.exists():
        url = f"https://registry.npmjs.org/@esbuild/{name}/-/{name}-{ESBUILD}.tgz"
        data = urllib.request.urlopen(url).read()
        if base64.b64encode(hashlib.sha512(data).digest()).decode() != CHECKSUMS[name]:
            raise SystemExit("esbuild download doesn't match its checksum")
        binary.parent.mkdir(exist_ok=True)
        with tarfile.open(fileobj=io.BytesIO(data)) as tar:
            binary.write_bytes(tar.extractfile("package/bin/esbuild").read())
        binary.chmod(0o755)
    return binary


def minify(text, kind, *flags):
    done = subprocess.run(
        [esbuild(), f"--loader={kind}", "--minify", "--charset=utf8", *flags],
        input=text, capture_output=True, text=True,
    )
    if done.returncode:
        raise SystemExit(done.stderr)
    return done.stdout.strip()


def replace(text, old, new):
    if old not in text:
        raise SystemExit(f"build.py expected to find: {old}")
    return text.replace(old, new)


def data_uri(path, mime):
    return f"data:{mime};base64,{base64.b64encode(path.read_bytes()).decode()}"


def csp_hash(text):
    return f"'sha256-{base64.b64encode(hashlib.sha256(text.encode()).digest()).decode()}'"


def main():
    shutil.rmtree(OUT, ignore_errors=True)
    OUT.mkdir()

    # Files loaded later get a hash in their name, so they never go stale.
    def add(name, data):
        stem, ext = name.rsplit(".", 1)
        hashed = f"{stem}.{hashlib.sha256(data).hexdigest()[:8]}.{ext}"
        (OUT / hashed).write_bytes(data)
        return hashed

    names = {n: add(n, (SRC / n).read_bytes()) for n in ("font.woff2", "anton.woff2", "icon.svg")}
    for n in ("encode.js", "gif.js"):
        names[n] = add(n, minify((SRC / n).read_text(), "js", "--format=iife").encode())
    shutil.copy(SRC / "anton-OFL.txt", OUT)

    css = (SRC / "style.css").read_text()
    for n in ("font.woff2", "anton.woff2"):
        css = replace(css, f'url("{n}")', f'url("{names[n]}")')
    css = replace(css, 'url("font-front.woff2")', f'url("{data_uri(SRC / "font-front.woff2", "font/woff2")}")')
    css = minify(css, "css")

    js = (SRC / "app.js").read_text()
    for n in ("encode.js", "gif.js"):
        js = replace(js, f'"{n}"', f'"{names[n]}"')
    js = minify(js, "js", "--format=iife", "--define:BUILT=true")
    if "</script" in js:
        raise SystemExit("the script would end its own tag")

    html = (SRC / "index.html").read_text()
    html = re.sub(r"\n\s+", "\n", html)
    html = replace(html, "script-src 'self'", f"script-src 'self' {csp_hash(js)}")
    html = replace(html, "style-src 'self'", f"style-src {csp_hash(css)}")
    html = replace(html, "font-src 'self'", "font-src 'self' data:")
    html = replace(html, "img-src 'self' blob:", "img-src 'self' blob: data:")
    html = replace(html, '<img src="icon.svg"', f'<img src="{data_uri(SRC / "icon.svg", "image/svg+xml")}"')
    html = replace(html, 'href="icon.svg"', f'href="{names["icon.svg"]}"')
    html = replace(html, 'href="font.woff2"', f'href="{names["font.woff2"]}"')
    html = replace(html, '<link rel="stylesheet" href="style.css" />', f"<style>{css}</style>")
    html = replace(html, '<script defer src="app.js"></script>\n', "")
    html = replace(html, "</body>", f"<script>{js}</script>\n</body>")
    (OUT / "index.html").write_text(html)

    # Anton is left out: most computers have Impact, and it's kept once it's used.
    files = ["./", *(names[n] for n in ("font.woff2", "icon.svg", "encode.js", "gif.js"))]
    sw = (ROOT / "sw.js").read_text()
    version = hashlib.sha256((html + sw).encode()).hexdigest()[:8]
    sw = replace(replace(sw, "__VERSION__", version), "__FILES__", str(files))
    (OUT / "sw.js").write_text(minify(sw, "js"))


main()
