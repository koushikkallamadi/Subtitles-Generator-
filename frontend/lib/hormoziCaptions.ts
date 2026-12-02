import type { WordTimestamp } from './captionStyle';

export type HormoziChunk = { words: WordTimestamp[]; startIndex: number; estimatedWidthEm: number };
export type HormoziTimedWord = WordTimestamp & { chunkBreakBefore?: boolean };
export type HormoziCueWords = { text: string; start: number; end: number; words?: WordTimestamp[] };

/** Shared width estimate mirrored by the backend so preview and ASS use the same chunks. */
export function hormoziWidthEm(text: string): number {
  return Array.from(text).reduce((width, character) => {
    if (/\s/.test(character)) return width + 0.3;
    if (/[ilI1.,:;'!|]/.test(character)) return width + 0.3;
    if (/[MW@%]/.test(character)) return width + 0.9;
    if (/[\u0c00-\u0c7f\u0900-\u097f\u0b80-\u0bff]/.test(character)) return width + 0.95;
    return width + 0.62;
  }, 0);
}

export function chunkHormoziWords(words: HormoziTimedWord[], maxWidthEm: number): HormoziChunk[] {
  const chunks: HormoziChunk[] = [];
  let current: WordTimestamp[] = [];
  let width = 0;
  let startIndex = 0;
  words.forEach((word, index) => {
    const tokenWidth = hormoziWidthEm(word.text.toLocaleUpperCase());
    const proposedWidth = width + (current.length ? 0.3 : 0) + tokenWidth;
    const proposedTextLength = current.reduce((total, item) => total + item.text.length, 0) + (current.length ? 1 : 0) + word.text.length;
    const previousWord = current[current.length - 1];
    const hasLongPause = Boolean(previousWord && word.start - previousWord.end > 0.55);
    if (current.length && (word.chunkBreakBefore || hasLongPause || current.length >= 3 || proposedTextLength > 18 || proposedWidth > maxWidthEm)) {
      chunks.push({ words: current, startIndex, estimatedWidthEm: width });
      current = [];
      width = 0;
      startIndex = index;
    }
    width += (current.length ? 0.3 : 0) + tokenWidth;
    current.push(word);
  });
  if (current.length) chunks.push({ words: current, startIndex, estimatedWidthEm: width });
  return chunks;
}

/** Build one timed word stream so short transcript cues can share a Hormozi screen. */
export function collectHormoziWords(cues: HormoziCueWords[]): HormoziTimedWord[] {
  return cues.flatMap((cue) => {
    const tokens = cue.text.trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) return [];
    const words = cue.words?.filter((word) => word.text.trim());
    const timedWords = words?.length === tokens.length && words.every((word) => Number.isFinite(word.start) && Number.isFinite(word.end))
      ? words
      : estimateHormoziWordTimes(cue.text, cue.start, cue.end);
    return timedWords.map((word, index) => ({ ...word, ...(index === 0 && timedWords.length > 1 ? { chunkBreakBefore: true } : {}) }));
  });
}

export function estimateHormoziWordTimes(text: string, start: number, end: number): WordTimestamp[] {
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  const duration = Math.max(0, end - start);
  return tokens.map((token, index) => ({
    text: token,
    start: start + duration * index / Math.max(1, tokens.length),
    end: start + duration * (index + 1) / Math.max(1, tokens.length),
  }));
}
