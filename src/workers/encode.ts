interface Question {
    id: number;
    bitmap: ImageBitmap;
    options: ImageEncodeOptions;
}

onmessage = async ({ data: { id, bitmap, options } }: MessageEvent<Question>) => {
    try {
        const c = new OffscreenCanvas(bitmap.width, bitmap.height);
        c.getContext("2d")!.drawImage(bitmap, 0, 0);
        bitmap.close();
        postMessage({ id, result: await c.convertToBlob(options) });
    } catch {
        postMessage({ id });
    }
};
