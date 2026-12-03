import { createElement } from 'react';
import type { RefObject } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import html2canvas from 'html2canvas';
import { ALL_FORMATS, BlobSource, Conversion, Input, Mp4OutputFormat, Output, Quality, StreamTarget } from 'mediabunny';
import type { CaptionStyle } from './captionStyle';
import type { Cue, WordTimestamp } from '../store/videoStore';
import CaptionOverlay from '../components/style/CaptionOverlay';
import { chunkHormoziWords, collectHormoziWords } from './hormoziCaptions';
import { cssFontFamily, fontForText } from './captionStyle';
import { chunkPremiumWords, paddedGlyphWidth, selectPremiumChunk } from './premiumCaptions';

type SaveFileHandle = { createWritable(): Promise<WritableStream<unknown> & { abort(reason?: unknown): Promise<void> }> };
type SaveWindow = Window & { showSaveFilePicker?: (options: { suggestedName: string; types: { description: string; accept: Record<string, string[]> }[] }) => Promise<SaveFileHandle> };
export type LocalExportProgress = { percent: number; secondsRemaining: number | null };
export class LocalExportUnavailableError extends Error { constructor(message: string) { super(message); this.name = 'LocalExportUnavailableError'; } }

export function canExportLocally() {
  const host = window as SaveWindow;
  return typeof host.showSaveFilePicker === 'function' && typeof VideoEncoder !== 'undefined' && typeof AudioEncoder !== 'undefined';
}

function wordIndexes(words: WordTimestamp[] | undefined, time: number, timingOffset: number) {
  if (!words?.length) return { active: -1, revealed: -1 };
  const adjustedTime = time - timingOffset;
  const active = words.reduce((found, word, index) => timeInWord(adjustedTime, word) && (found < 0 || word.start >= words[found].start) ? index : found, -1);
  const revealed = words.reduce((latest, word, index) => word.start <= adjustedTime ? index : latest, -1);
  return { active, revealed };
}

function timeInWord(time: number, word: WordTimestamp) {
  return time >= word.start && time < word.end;
}

function captionStateKey(cues: Cue[], cueIndex: number, active: number, revealed: number, style: CaptionStyle, width: number, height: number, maxWords: number, maxLines: number) {
  if (style.hormozi.enabled) {
    const words = collectHormoziWords(cues);
    const selected = active >= 0 ? active : revealed;
    const chunks = chunkHormoziWords(words, width * .88 / Math.max(1, height * .055 * style.scale / 100));
    const chunk = chunks.find((item) => selected >= item.startIndex && selected < item.startIndex + item.words.length);
    const hidden = Boolean(chunk && active < 0 && selected >= chunk.startIndex + chunk.words.length - 1);
    return `h:${chunk?.startIndex ?? -1}:${style.highlight.enabled ? active : -1}:${hidden}`;
  }

  if (style.premium.enabled) {
    const cue = cues[cueIndex];
    const tokens = cue.words?.length && cue.words.length === cue.text.split(/\s+/).filter(Boolean).length
      ? cue.words.map((word) => word.text)
      : cue.text.split(/\s+/).filter(Boolean);
    const base = height * style.premium.fontSizeBase / 100;
    const context = document.createElement('canvas').getContext('2d');
    const measure = (text: string, size: number, weight: number) => {
      if (!context) return text.length * size * .55;
      context.font = `${weight} ${size}px ${cssFontFamily(fontForText(style.premium.fontFamily, text))}`;
      return paddedGlyphWidth(context.measureText(text), text, size);
    };
    const chunks = chunkPremiumWords(tokens, style.premium, width * Math.min(88, style.premium.maxWidthPercent) / 100, base, measure);
    const chunk = selectPremiumChunk(chunks, active >= 0 ? active : revealed);
    return `p:${chunk.wordOffset}:${style.reveal.enabled ? revealed : -1}:${style.premium.highlightMode === 'karaoke' ? active : -1}`;
  }

  const cue = cues[cueIndex];
  const timed = Boolean(cue?.words?.length && cue.words.length === cue.text.split(/\s+/).filter(Boolean).length);
  const revealIndex = style.reveal.enabled && timed ? revealed : -1;
  const highlightIndex = style.highlight.enabled && !style.wordEmphasis.enabled && timed ? active : -1;
  return `s:${cueIndex}:${revealIndex}:${highlightIndex}:${maxWords}:${maxLines}`;
}

class CaptionDomCapture {
  private readonly host = document.createElement('div');
  private readonly video = document.createElement('video');
  private readonly videoRef: RefObject<HTMLVideoElement> = { current: this.video };
  private readonly mount = document.createElement('div');
  private root: Root | null = null;
  private readonly videoUrl: string;
  private lastKey = '';
  private lastFrame: HTMLCanvasElement | null = null;
  private readonly visualKeyCache = new Map<string, string>();

  private constructor(
    private readonly cues: Cue[],
    private readonly style: CaptionStyle,
    private readonly timingOffset: number,
    private readonly maxWordsPerLine: number,
    private readonly maxLinesPerSubtitle: number,
    private readonly width: number,
    private readonly height: number,
    file: File,
  ) {
    this.videoUrl = URL.createObjectURL(file);
  }

  static async create(file: File, cues: Cue[], style: CaptionStyle, timingOffset: number, maxWordsPerLine: number, maxLinesPerSubtitle: number, width: number, height: number) {
    const capture = new CaptionDomCapture(cues, style, timingOffset, maxWordsPerLine, maxLinesPerSubtitle, width, height, file);
    try {
      capture.host.id = 'padalu-export-caption-host';
      capture.mount.id = 'padalu-export-caption-root';
      Object.assign(capture.host.style, {
        position: 'fixed', left: '0', top: '0', width: `${width}px`, height: `${height}px`,
        opacity: '0', pointerEvents: 'none', zIndex: '-1', overflow: 'visible', background: 'transparent',
      });
      capture.video.preload = 'metadata';
      capture.video.muted = true;
      Object.assign(capture.video.style, { display: 'block', width: '100%', height: '100%', visibility: 'hidden', objectFit: 'contain' });
      capture.host.appendChild(capture.video);
      capture.host.appendChild(capture.mount);
      document.body.appendChild(capture.host);
      await new Promise<void>((resolve, reject) => {
        const timeout = window.setTimeout(() => reject(new LocalExportUnavailableError('The browser could not read video dimensions for caption export.')), 15000);
        capture.video.onloadedmetadata = () => { window.clearTimeout(timeout); resolve(); };
        capture.video.onerror = () => { window.clearTimeout(timeout); reject(new LocalExportUnavailableError('The browser could not read the selected video for caption export.')); };
        capture.video.src = capture.videoUrl;
      });
      capture.root = createRoot(capture.mount);
      await document.fonts?.ready;
      return capture;
    } catch (error) {
      capture.dispose();
      throw error;
    }
  }

  async render(time: number) {
    const cueIndex = this.cues.findIndex((cue) => time >= cue.start + this.timingOffset && time < cue.end + this.timingOffset);
    if (cueIndex < 0) {
      if (this.lastKey !== 'empty') {
        this.lastKey = 'empty';
        this.lastFrame = null;
      }
      return this.lastFrame;
    }
    const cue = this.cues[cueIndex];
    const words = this.style.hormozi.enabled
      ? collectHormoziWords(this.cues)
      : cue.words?.length && cue.words.length === cue.text.split(/\s+/).filter(Boolean).length ? cue.words : undefined;
    const { active, revealed } = wordIndexes(words, time, this.timingOffset);
    const stateKey = `${cueIndex}:${active}:${revealed}`;
    let visualKey = this.visualKeyCache.get(stateKey);
    if (visualKey === undefined) {
      visualKey = captionStateKey(this.cues, cueIndex, active, revealed, this.style, this.width, this.height, this.maxWordsPerLine, this.maxLinesPerSubtitle);
      this.visualKeyCache.set(stateKey, visualKey);
    }
    const key = `${cueIndex}:${visualKey}`;
    if (key === this.lastKey) return this.lastFrame;

    this.lastKey = key;
    flushSync(() => {
      this.root?.render(createElement(CaptionOverlay, {
        cue,
        cues: this.cues,
        currentTime: time,
        videoRef: this.videoRef,
        styleOverride: this.style,
        timingOffsetOverride: this.timingOffset,
        maxWordsPerLineOverride: this.maxWordsPerLine,
        maxLinesPerSubtitleOverride: this.maxLinesPerSubtitle,
        editable: false,
        disableTransitions: true,
      }));
    });
    // flushSync also flushes the renderer's layout effects, so no animation-frame
    // waits are needed before taking the stable caption snapshot.
    const frame = await html2canvas(this.host, {
      backgroundColor: null,
      scale: 1,
      width: this.width,
      height: this.height,
      windowWidth: Math.max(window.innerWidth, this.width),
      windowHeight: Math.max(window.innerHeight, this.height),
      ignoreElements: (element) => element === this.video || element.matches('button[aria-label="Resize captions"]'),
      onclone: (documentClone) => {
        const clonedHost = documentClone.getElementById('padalu-export-caption-host');
        if (clonedHost) {
          clonedHost.style.opacity = '1';
          clonedHost.style.zIndex = '1';
          const stableStyles = documentClone.createElement('style');
          stableStyles.textContent = '#padalu-export-caption-host, #padalu-export-caption-host * { animation: none !important; transition: none !important; caret-color: transparent !important; }';
          clonedHost.appendChild(stableStyles);
        }
      },
    });
    this.lastFrame = frame;
    return frame;
  }

  dispose() {
    this.root?.unmount();
    this.root = null;
    this.host.remove();
    URL.revokeObjectURL(this.videoUrl);
    this.lastFrame = null;
    this.visualKeyCache.clear();
  }
}

/** Burns captions using the same React renderer and CSS as the live editor. */
export async function exportVideoLocally(file: File, name: string, cues: Cue[], style: CaptionStyle, timingOffset: number, maxWords: number, maxLines: number, onProgress: (progress: LocalExportProgress) => void, signal?: AbortSignal) {
  const savePicker = (window as SaveWindow).showSaveFilePicker;
  if (!savePicker || typeof VideoEncoder === 'undefined' || typeof AudioEncoder === 'undefined') throw new LocalExportUnavailableError('This browser does not support local MP4 export. Using the standard export instead.');
  if (signal?.aborted) throw new DOMException('Export cancelled.', 'AbortError');
  await document.fonts?.ready;
  if (signal?.aborted) throw new DOMException('Export cancelled.', 'AbortError');
  const cleanName = (name || 'captioned-video').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]/g, '_');
  const fileHandle = await savePicker.call(window, { suggestedName: `${cleanName}.mp4`, types: [{ description: 'MP4 video', accept: { 'video/mp4': ['.mp4'] } }] });
  const writable = await fileHandle.createWritable();
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  const output = new Output({ format: new Mp4OutputFormat(), target: new StreamTarget(writable as WritableStream<import('mediabunny').StreamTargetChunk>) });
  const started = performance.now();
  let conversion: Conversion | null = null;
  let frameCanvas: HTMLCanvasElement | null = null;
  let frameContext: CanvasRenderingContext2D | null = null;
  let captionCapture: CaptionDomCapture | null = null;
  let totalDuration = 0;
  let lastFrameProgressTime = -1;
  const abortConversion = () => { void conversion?.cancel().catch(() => undefined); };
  signal?.addEventListener('abort', abortConversion);
  try {
    conversion = await Conversion.init({ input, output, video: { quality: new Quality('very-high'), hardwareAcceleration: 'prefer-hardware', process: async (sample) => {
      if (totalDuration > 0 && (sample.timestamp - lastFrameProgressTime >= .5 || lastFrameProgressTime < 0)) {
        lastFrameProgressTime = sample.timestamp;
        const elapsedSeconds = (performance.now() - started) / 1000;
        const speed = sample.timestamp > 0 ? sample.timestamp / Math.max(.001, elapsedSeconds) : 0;
        onProgress({ percent: Math.max(0, Math.min(99, Math.round(sample.timestamp / totalDuration * 100))), secondsRemaining: speed > 0 ? Math.max(0, (totalDuration - sample.timestamp) / speed) : null });
      }
      if (!frameCanvas) {
        frameCanvas = document.createElement('canvas');
        frameCanvas.width = sample.displayWidth; frameCanvas.height = sample.displayHeight;
        frameContext = frameCanvas.getContext('2d', { alpha: false });
        captionCapture = await CaptionDomCapture.create(file, cues, style, timingOffset, maxWords, maxLines, sample.displayWidth, sample.displayHeight);
      }
      if (!frameContext || !frameCanvas || !captionCapture) throw new Error('This browser could not create the export frame canvas.');
      if (signal?.aborted) throw new DOMException('Export cancelled.', 'AbortError');
      frameContext.clearRect(0, 0, frameCanvas.width, frameCanvas.height);
      sample.draw(frameContext, 0, 0);
      const captionFrame = await captionCapture.render(sample.timestamp);
      if (signal?.aborted) throw new DOMException('Export cancelled.', 'AbortError');
      if (captionFrame) frameContext.drawImage(captionFrame, 0, 0);
      return frameCanvas;
    } } });
    if (signal?.aborted) throw new DOMException('Export cancelled.', 'AbortError');
    if (!conversion.isValid) throw new LocalExportUnavailableError('This browser cannot encode the selected video as MP4. Using the standard export instead.');
    totalDuration = await input.computeDuration();
    conversion.onProgress = (fraction, processedTime) => {
      const elapsedSeconds = (performance.now() - started) / 1000;
      const speed = processedTime > 0 ? processedTime / Math.max(.001, elapsedSeconds) : 0;
      onProgress({ percent: Math.max(0, Math.min(100, Math.round(fraction * 100))), secondsRemaining: speed > 0 ? Math.max(0, (totalDuration - processedTime) / speed) : null });
    };
    await conversion.execute();
    onProgress({ percent: 100, secondsRemaining: 0 });
    return { filename: `${cleanName}.mp4` };
  } catch (error) {
    await conversion?.cancel().catch(() => undefined);
    await writable.abort(error).catch(() => undefined);
    throw error;
  } finally {
    signal?.removeEventListener('abort', abortConversion);
    captionCapture?.dispose();
    input.dispose();
  }
}
