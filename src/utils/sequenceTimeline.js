// Keep frame zero clear of the scroll edge, including the left half of its diamond.
export const FRAME_INSET = 14;
export const frameX = (frame, zoom) => FRAME_INSET + frame * zoom;
export const frameAtX = (x, zoom) => (x - FRAME_INSET) / zoom;
export const seekFrame = (x, zoom, length) => Math.max(0, Math.min(length, Math.round(frameAtX(x, zoom))));
