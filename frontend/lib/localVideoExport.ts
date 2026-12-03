import { createElement } from 'react';
import type { RefObject } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import html2canvas from 'html2canvas';
import { ALL_FORMATS, BlobSource, Conversion, Input, Mp4OutputFormat, Output, Quality, StreamTarget } from 'mediabunny';
import type { VideoSample } from 'mediabunny';
import type { CaptionStyle } from './captionStyle';
import type { Cue, WordTimestamp } from '../store/videoStore';
import CaptionOverlay from '../components/style/CaptionOverlay';
import { chunkHormoziWords, collectHormoziWords } from './hormoziCaptions';
import { cssFontFamily, fontForText } from './captionStyle';
import { chunkPremiumWords, paddedGlyphWidth, selectPremiumChunk } from './premiumCaptions';

type SaveFileWritable = WritableStream<unknown> & { abort(reason?: unknown): Promise<void>; close(): Promise<void>; truncate(size: number): Promise<void> };
type SaveFileHandle = { createWritable(): Promise<SaveFileWritable>; getFile(): Promise<File> };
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

type GpuCompositor = { draw(sample: VideoSample, caption: HTMLCanvasElement | null): HTMLCanvasElement };

/** Composites the source and the editor-rendered caption bitmap on the GPU. */
function createGpuCompositor(canvas: HTMLCanvasElement, width: number, height: number): GpuCompositor | null {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, premultipliedAlpha: true });
  if (!gl) return null;
  try {
    const makeShader = (kind: number, source: string) => {
      const shader = gl.createShader(kind);
      if (!shader) throw new Error('Shader allocation failed');
      gl.shaderSource(shader, source); gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error('Shader compilation failed');
      return shader;
    };
    const vertex = makeShader(gl.VERTEX_SHADER, '#version 300 es\nin vec2 p; out vec2 uv; void main(){ uv=(p+1.0)*0.5; gl_Position=vec4(p,0.0,1.0); }');
    const fragment = makeShader(gl.FRAGMENT_SHADER, '#version 300 es\nprecision mediump float; in vec2 uv; uniform sampler2D videoTex; uniform sampler2D captionTex; out vec4 color; void main(){ vec2 t=vec2(uv.x,1.0-uv.y); vec4 bg=texture(videoTex,t); vec4 fg=texture(captionTex,t); color=vec4(fg.rgb+bg.rgb*(1.0-fg.a),1.0); }');
    const program = gl.createProgram();
    if (!program) throw new Error('Program allocation failed');
    gl.attachShader(program, vertex); gl.attachShader(program, fragment); gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('Program linking failed');
    const buffer = gl.createBuffer(), videoTexture = gl.createTexture(), captionTexture = gl.createTexture();
    if (!buffer || !videoTexture || !captionTexture) throw new Error('GPU resource allocation failed');
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, 1,1]), gl.STATIC_DRAW);
    gl.useProgram(program);
    const position = gl.getAttribLocation(program, 'p');
    gl.enableVertexAttribArray(position); gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    gl.uniform1i(gl.getUniformLocation(program, 'videoTex'), 0);
    gl.uniform1i(gl.getUniformLocation(program, 'captionTex'), 1);
    gl.viewport(0, 0, width, height);
    for (const texture of [videoTexture, captionTexture]) {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, videoTexture);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, captionTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    let lastCaption: HTMLCanvasElement | null | undefined;
    return {
      draw(sample, caption) {
        const frame = sample.toVideoFrame();
        try {
          gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, videoTexture);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
        } finally { frame.close(); }
        if (caption !== lastCaption) {
          gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, captionTexture);
          if (caption) {
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, caption);
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
          } else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
          lastCaption = caption;
        }
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        return canvas;
      },
    };
  } catch {
    return null;
  }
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
  let totalDuration = 0;
  let conversion: Conversion | null = null;
  let frameCanvas: HTMLCanvasElement | null = null;
  let frameContext: CanvasRenderingContext2D | null = null;
  let gpuCompositor: GpuCompositor | null = null;
  let captionCapture: CaptionDomCapture | null = null;
  let lastCaptionBitmap: HTMLCanvasElement | null = null;
  let lastProcessEnd = 0;
  let framesInTimingWindow = 0;
  let totalProcessedFrames = 0;
  let pipelineWaitMs = 0;
  let captionRenderMs = 0;
  let captionBitmapsCreated = 0;
  let totalCaptionBitmapsCreated = 0;
  let compositeSubmitMs = 0;
  let processCallbackMs = 0;
  let totalVideoCallbackMs = 0;
  const progressSamples: { wall: number; media: number }[] = [];
  const abortConversion = () => { void conversion?.cancel().catch(() => undefined); };
  signal?.addEventListener('abort', abortConversion);
  try {
    totalDuration = await input.computeDuration();
    if (!Number.isFinite(totalDuration) || totalDuration <= 0) throw new LocalExportUnavailableError('The browser could not read this video’s duration for export.');
    const videoTrack = await input.getPrimaryVideoTrack();
    const sourceWidth = videoTrack ? await videoTrack.getDisplayWidth() : 1920;
    const sourceHeight = videoTrack ? await videoTrack.getDisplayHeight() : 1080;
    // Cap the longest edge at 1920px (1080p portrait/landscape) and output at
    // 30fps. This avoids software-encoding every 4K/60 frame on the user's CPU.
    const outputScale = Math.min(1, 1920 / Math.max(sourceWidth, sourceHeight));
    const outputWidth = Math.max(2, Math.floor(sourceWidth * outputScale / 2) * 2);
    const outputHeight = Math.max(2, Math.floor(sourceHeight * outputScale / 2) * 2);
    const audioTrack = await input.getPrimaryAudioTrack();
    const sourceAudioBitrate = audioTrack ? await audioTrack.getAverageBitrate() : null;
    const audioBitrate = audioTrack ? Math.max(64_000, Math.min(320_000, Math.round(sourceAudioBitrate || 192_000))) : undefined;
    // Match the source's average data rate. Qualitative "very-high" produced
    // a much higher bitrate than the original, making exports several times larger.
    const sourceTotalBitrate = file.size * 8 / totalDuration;
    const pixelRatio = Math.min(1, outputWidth * outputHeight / Math.max(1, sourceWidth * sourceHeight));
    const videoBitrate = Math.max(300_000, Math.min(100_000_000, Math.round((sourceTotalBitrate * .88 - (audioBitrate || 0)) * pixelRatio)));
    conversion = await Conversion.init({ input, output, copy: { mode: 'preferred' }, audio: audioTrack ? {} : undefined, video: {
      width: outputWidth, height: outputHeight, fit: 'contain', frameRate: 30,
      quality: new Quality({ bitrate: videoBitrate, bitrateMode: 'variable' }), hardwareAcceleration: 'prefer-hardware',
      process: async (sample) => {
      const callbackStarted = performance.now();
      if (lastProcessEnd > 0) pipelineWaitMs += Math.max(0, callbackStarted - lastProcessEnd);
      if (!frameCanvas) {
        frameCanvas = document.createElement('canvas');
        frameCanvas.width = sample.displayWidth; frameCanvas.height = sample.displayHeight;
        gpuCompositor = createGpuCompositor(frameCanvas, sample.displayWidth, sample.displayHeight);
        if (!gpuCompositor) {
          // Use a fresh canvas if a WebGL context was created but is unusable.
          frameCanvas = document.createElement('canvas');
          frameCanvas.width = sample.displayWidth; frameCanvas.height = sample.displayHeight;
          frameContext = frameCanvas.getContext('2d', { alpha: false });
        }
        captionCapture = await CaptionDomCapture.create(file, cues, style, timingOffset, maxWords, maxLines, sample.displayWidth, sample.displayHeight);
      }
      if ((!frameContext && !gpuCompositor) || !frameCanvas || !captionCapture) throw new Error('This browser could not create the export frame canvas.');
      if (signal?.aborted) throw new DOMException('Export cancelled.', 'AbortError');
      const captionStarted = performance.now();
      const captionFrame = await captionCapture.render(sample.timestamp);
      captionRenderMs += performance.now() - captionStarted;
      if (captionFrame && captionFrame !== lastCaptionBitmap) { captionBitmapsCreated += 1; totalCaptionBitmapsCreated += 1; }
      lastCaptionBitmap = captionFrame;
      if (signal?.aborted) throw new DOMException('Export cancelled.', 'AbortError');
      const compositeStarted = performance.now();
      if (gpuCompositor) {
        const composited = gpuCompositor.draw(sample, captionFrame);
        compositeSubmitMs += performance.now() - compositeStarted;
        const callbackMs = performance.now() - callbackStarted;
        processCallbackMs += callbackMs; totalVideoCallbackMs += callbackMs; totalProcessedFrames += 1;
        framesInTimingWindow += 1;
        lastProcessEnd = performance.now();
        if (framesInTimingWindow === 100) {
          console.info('[Padalu export timing] 100 frames', { frame: totalProcessedFrames, decodeAndQueueWaitMs: Math.round(pipelineWaitMs), captionRenderMs: Math.round(captionRenderMs), captionBitmapsCreated, webglSubmitMs: Math.round(compositeSubmitMs), frameCallbackMs: Math.round(processCallbackMs), note: 'decode wait includes scheduling/encoder backpressure; WebGL timing is CPU command submission' });
          framesInTimingWindow = 0; pipelineWaitMs = 0; captionRenderMs = 0; captionBitmapsCreated = 0; compositeSubmitMs = 0; processCallbackMs = 0;
        }
        return composited;
      }
      frameContext!.clearRect(0, 0, frameCanvas.width, frameCanvas.height);
      sample.draw(frameContext!, 0, 0);
      if (captionFrame) frameContext!.drawImage(captionFrame, 0, 0);
      compositeSubmitMs += performance.now() - compositeStarted;
      const callbackMs = performance.now() - callbackStarted;
      processCallbackMs += callbackMs; totalVideoCallbackMs += callbackMs; totalProcessedFrames += 1;
      framesInTimingWindow += 1;
      lastProcessEnd = performance.now();
      if (framesInTimingWindow === 100) {
        console.info('[Padalu export timing] 100 frames', { frame: totalProcessedFrames, decodeAndQueueWaitMs: Math.round(pipelineWaitMs), captionRenderMs: Math.round(captionRenderMs), captionBitmapsCreated, canvasCompositeMs: Math.round(compositeSubmitMs), frameCallbackMs: Math.round(processCallbackMs), note: 'decode wait includes scheduling/encoder backpressure' });
        framesInTimingWindow = 0; pipelineWaitMs = 0; captionRenderMs = 0; captionBitmapsCreated = 0; compositeSubmitMs = 0; processCallbackMs = 0;
      }
      return frameCanvas;
    } } });
    if (signal?.aborted) throw new DOMException('Export cancelled.', 'AbortError');
    if (!conversion.isValid) throw new LocalExportUnavailableError('This browser cannot encode the selected video as MP4. Using the standard export instead.');
    conversion.onProgress = (fraction, processedTime) => {
      const now = performance.now();
      progressSamples.push({ wall: now, media: processedTime });
      while (progressSamples.length > 8 || (progressSamples.length > 2 && now - progressSamples[0].wall > 10_000)) progressSamples.shift();
      const first = progressSamples[0], last = progressSamples[progressSamples.length - 1];
      const wallSeconds = progressSamples.length > 1 ? (last.wall - first.wall) / 1000 : 0;
      const mediaRate = wallSeconds > 0 ? (last.media - first.media) / wallSeconds : 0;
      onProgress({ percent: Math.max(0, Math.min(100, Math.round(fraction * 100))), secondsRemaining: mediaRate > 0 ? Math.max(0, (totalDuration - processedTime) / mediaRate) : null });
    };
    await conversion.execute();
    const totalWallMs = performance.now() - started;
    console.info('[Padalu export timing] encoder request', { api: 'WebCodecs via Mediabunny', accelerationHint: 'prefer-hardware', actualHardwareSelection: 'not exposed by WebCodecs' });
    console.info('[Padalu export timing] complete', { wallSeconds: Number((totalWallMs / 1000).toFixed(1)), durationSeconds: Number(totalDuration.toFixed(1)), outputFrames: totalProcessedFrames, captionBitmapsCreated: totalCaptionBitmapsCreated, outsideFrameCallbacksMs: Math.round(Math.max(0, totalWallMs - totalVideoCallbackMs)), outputFrameRate: 30, note: 'outside-frame time includes decode, encode, mux, and file writes; WebCodecs does not expose a separate encode timer' });
    const exportedFile = await fileHandle.getFile();
    if (exportedFile.size > file.size) {
      const cleanup = await fileHandle.createWritable();
      await cleanup.truncate(0);
      await cleanup.close();
      throw new LocalExportUnavailableError('The local export exceeded the original video size and was removed. Using the size-limited server export instead.');
    }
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
