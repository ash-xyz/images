// What the page and its workers send each other.

export interface GifFrame {
    x: number;
    y: number;
    w: number;
    h: number;
    delay: number; // in 1/100s
    disposal: number; // what happens to it afterwards: 2 clears it, 3 puts back what was there
    colors: Uint32Array; // 0xAABBGGRR
    pixels: Uint8Array; // indexes into colors
}

export interface Gif {
    w: number;
    h: number;
    frames: GifFrame[];
    starts: number[];
    total: number;
}

export interface FrameToWrite {
    pixels: ArrayBuffer; // full colour
    x: number;
    y: number;
    w: number;
    h: number;
    delay: number;
    disposal: number;
}

// What each worker can be asked, and what it answers. No answer means it failed.
export interface GifWorker {
    (question: { decode: ArrayBuffer }): Promise<Gif | null | undefined>;
    (question: { frame: FrameToWrite }, transfer: Transferable[]): Promise<Uint8Array<ArrayBuffer> | undefined>;
}
export type EncodeWorker = (
    question: { bitmap: ImageBitmap; options: ImageEncodeOptions },
    transfer: Transferable[],
) => Promise<Blob | undefined>;
