/**
 * Greedily-balanced caption line breaking in approximate em units. The same
 * deterministic estimate is used by the live preview and text exports.
 */
export function breakCaptionLines(
  input: string[] | string,
  boxWidth: number,
  maxWordsPerLine = 2,
  maxLines = 2,
): string[][] {
  const words = (Array.isArray(input) ? input : input.split(/\s+/)).map((word) => word.trim()).filter(Boolean);
  if (!words.length) return [];
  const width = Math.max(1, Number.isFinite(boxWidth) ? boxWidth : 1);
  const wordLimit = Math.max(1, Math.floor(Number.isFinite(maxWordsPerLine) ? maxWordsPerLine : 2));
  const lineLimit = Math.max(1, Math.floor(Number.isFinite(maxLines) ? maxLines : 2));
  const measure = (line: string[]) => line.reduce((sum, word) => sum + Math.max(0.55, Array.from(word).length * 0.55), 0) + Math.max(0, line.length - 1) * 0.3;
  const visibleLength = (word: string) => Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(word.replace(/[.,!?;:'"()[\]{}…।॥\-_]/g, ''))).length;
  const isOrphan = (line: string[]) => line.length === 1 && visibleLength(line[0]) <= 2;
  const candidates: string[][][] = [];
  const search = (from: number, lines: string[][]) => {
    if (from === words.length) {
      if (lines.length <= lineLimit && !lines.some(isOrphan)) candidates.push(lines);
      return;
    }
    if (lines.length === lineLimit) return;
    for (let count = 1; count <= wordLimit && from + count <= words.length; count++) {
      const line = words.slice(from, from + count);
      // A single long token is allowed to overflow; splitting words is never desirable.
      if (count > 1 && measure(line) > width) break;
      search(from + count, [...lines, line]);
    }
  };
  search(0, []);
  if (!candidates.length) {
    // Keep each fallback line inside the frame. The old fallback grouped only
    // by word count and could put an entire long cue on one overflowing line.
    const fallback: string[][] = [];
    let line: string[] = [];
    for (const word of words) {
      const nextLine = [...line, word];
      if (line.length && (line.length >= wordLimit || measure(nextLine) > width)) {
        fallback.push(line);
        line = [word];
      } else {
        line = nextLine;
      }
    }
    if (line.length) fallback.push(line);

    // The configured line count is a target; an extra safe line is preferable
    // to letting text escape the video frame when no valid layout fits.
    if (fallback.length > 1 && isOrphan(fallback[fallback.length - 1])) {
      const previous = fallback[fallback.length - 2];
      const combined = [...previous, ...fallback[fallback.length - 1]];
      if (combined.length <= wordLimit && measure(combined) <= width) {
        fallback[fallback.length - 2] = combined;
        fallback.pop();
      }
    }
    return fallback;
  }
  const target = candidates.reduce((best, lines) => Math.min(best, lines.reduce((sum, line) => sum + measure(line), 0) / lines.length), Infinity);
  return candidates.sort((a, b) => {
    const score = (lines: string[][]) => {
      const widths = lines.map(measure), mean = widths.reduce((sum, value) => sum + value, 0) / widths.length;
      return Math.abs(mean - target) + widths.reduce((sum, value) => sum + (value - mean) ** 2, 0) / Math.max(1, widths.length);
    };
    return score(a) - score(b) || a.length - b.length;
  })[0];
}
