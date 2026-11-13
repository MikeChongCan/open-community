/** Where to cut text blocks so no line is cut in half: after the last whole block, or after whole lines of a paragraph. */
export function wholeLineCut(blocks: { y: number; height: number; paragraph: boolean }[], limit: number, lineHeight: number) {
  let cut = 0;
  for (const b of blocks) {
    if (b.y + b.height <= limit + 0.5) {
      cut = b.y + b.height;
      continue;
    }
    const lines = Math.floor((limit - b.y + 0.5) / lineHeight);
    if (b.paragraph && lines >= 1) cut = b.y + lines * lineHeight;
    break;
  }
  return cut;
}
