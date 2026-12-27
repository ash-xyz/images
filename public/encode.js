"use strict";

onmessage = async ({ data: { id, bitmap, options } }) => {
    try {
        const c = new OffscreenCanvas(bitmap.width, bitmap.height);
        c.getContext("2d").drawImage(bitmap, 0, 0);
        bitmap.close();
        postMessage({ id, result: await c.convertToBlob(options) });
    } catch {
        postMessage({ id });
    }
};
