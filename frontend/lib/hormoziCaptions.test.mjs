import test from 'node:test';
import assert from 'node:assert/strict';
import { chunkHormoziWords, estimateHormoziWordTimes } from './hormoziCaptions.ts';
import { CAPTION_PRESETS, PRESET_BY_NAME } from './captionPresets.ts';

test('Hormozi is a single selectable preset with the requested defaults', () => {
  assert.equal(CAPTION_PRESETS.filter(({ name }) => name === 'Hormozi').length, 1);
  const style = PRESET_BY_NAME.Hormozi;
  assert.equal(style.hormozi.enabled, true);
  assert.equal(style.hormozi.highlightColor, '#FFE600');
  assert.equal(style.scale, 100);
  assert.deepEqual(style.position, { x: 50, y: 63 });
  assert.equal(style.fontFamily, 'Montserrat');
  assert.equal(style.stroke.widthPx, 6);
});

test('Hormozi chunks contain no more than three short words and preserve order', () => {
  const words = 'my new idea works'.split(' ').map((text, index) => ({ text, start: index, end: index + 1 }));
  const chunks = chunkHormoziWords(words, 100);

  assert.deepEqual(chunks.map(({ words: chunk }) => chunk.map(({ text }) => text)), [['my', 'new', 'idea'], ['works']]);
  assert.ok(chunks.every(({ words: chunk }) => chunk.length <= 3));
  assert.ok(chunks.every(({ words: chunk }) => chunk.map(({ text }) => text.length).reduce((sum, length) => sum + length, Math.max(0, chunk.length - 1)) <= 18));
});

test('Hormozi fallback distributes word timestamps across the cue duration', () => {
  assert.deepEqual(estimateHormoziWordTimes('one two three', 2, 5), [
    { text: 'one', start: 2, end: 3 },
    { text: 'two', start: 3, end: 4 },
    { text: 'three', start: 4, end: 5 },
  ]);
});
