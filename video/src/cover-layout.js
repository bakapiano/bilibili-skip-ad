// Keep every foreground element inside the centered 4:3 crop of the 16:9 canvas.
export const COVER_LAYOUT = {
  width: 1920,
  height: 1080,
  safeCrop: { x: 240, y: 0, width: 1440, height: 1080 },
  title: { x: 306, y: 365, width: 790, height: 380 },
  logo: { x: 1128, y: 304, width: 486, height: 486 },
};
