import { readGIF, writeFrame } from "../gif";
import type { FrameToWrite } from "../types";

// Only loads once there's a GIF.
type Question = { id: number; decode: ArrayBuffer; frame?: undefined } | { id: number; decode?: undefined; frame: FrameToWrite };

onmessage = ({ data }: MessageEvent<Question>) => {
    const { id } = data;
    try {
        if (data.decode) {
            const gif = readGIF(new Uint8Array(data.decode));
            postMessage({ id, result: gif }, gif ? gif.frames.map((f) => f.pixels.buffer) : []);
        } else {
            const result = writeFrame(data.frame);
            postMessage({ id, result }, [result.buffer]);
        }
    } catch {
        postMessage({ id });
    }
};
