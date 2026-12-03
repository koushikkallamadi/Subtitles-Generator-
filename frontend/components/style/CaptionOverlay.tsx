import { PointerEvent as ReactPointerEvent, RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useVideoStore } from '../../store/videoStore';
import type { Cue } from '../../store/videoStore';
import { positionToPixels } from '../../lib/captionStyle';
import type { CaptionStyle } from '../../lib/captionStyle';
import CaptionRenderer from './CaptionRenderer';
import { collectHormoziWords } from '../../lib/hormoziCaptions';

type Bounds = { left: number; top: number; width: number; height: number };
type CaptionExtents = { left: number; right: number; top: number; bottom: number };
function frameBounds(video: HTMLVideoElement | null): Bounds | null {
  const parent = video?.parentElement;
  if (!video || !parent) return null;
  const outer = parent.getBoundingClientRect();
  // Audio-only uploads have no intrinsic video dimensions, but still need a
  // visible caption canvas inside the preview area.
  if (!video.videoWidth || !video.videoHeight) {
    return { left: 0, top: 0, width: outer.width, height: outer.height };
  }
  const ratio = video.videoWidth / video.videoHeight;
  const width = Math.min(outer.width, outer.height * ratio), height = width / ratio;
  return { left: (outer.width - width) / 2, top: (outer.height - height) / 2, width, height };
}

type CaptionOverlayProps = {
  cue?: Cue;
  cues?: Cue[];
  currentTime: number;
  videoRef: RefObject<HTMLVideoElement>;
  styleOverride?: CaptionStyle;
  timingOffsetOverride?: number;
  maxWordsPerLineOverride?: number;
  maxLinesPerSubtitleOverride?: number;
  editable?: boolean;
  disableTransitions?: boolean;
};

export default function CaptionOverlay({ cue, cues = [], currentTime, videoRef, styleOverride, timingOffsetOverride, maxWordsPerLineOverride, maxLinesPerSubtitleOverride, editable = true, disableTransitions = false }: CaptionOverlayProps) {
  const storedStyle = useVideoStore((state) => state.captionStyle);
  const style = styleOverride ?? storedStyle;
  const storedTimingOffset = useVideoStore((state) => state.timingOffset);
  const timingOffset = timingOffsetOverride ?? storedTimingOffset;
  const setStyle = useVideoStore((state) => state.setCaptionStyle);
  const [, setFrameRevision] = useState(0);
  const [premiumExtents, setPremiumExtents] = useState<CaptionExtents>({ left: 0, right: 0, top: 0, bottom: 0 });
  const [displayCue, setDisplayCue] = useState(cue);
  const [isExiting, setIsExiting] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const pointer = useRef<{ x: number; y: number; startX: number; startY: number; scale: number; mode: 'drag' | 'resize' } | null>(null);
  const bounds = frameBounds(videoRef.current);
  const premium = style.premium;
  const cueKey = cue ? `${cue.start}-${cue.end}-${cue.text}` : '';
  const displayedCueKey = displayCue ? `${displayCue.start}-${displayCue.end}-${displayCue.text}` : '';
  useEffect(() => {
    if (disableTransitions) {
      setDisplayCue(cue);
      setIsExiting(false);
      return;
    }
    if (cueKey === displayedCueKey) return;
    if (!premium.enabled || !displayCue) {
      setDisplayCue(cue);
      setIsExiting(false);
      return;
    }
    setIsExiting(true);
    const timeout = window.setTimeout(() => {
      setDisplayCue(cue);
      setIsExiting(false);
    }, premium.outDuration);
    return () => window.clearTimeout(timeout);
  }, [cueKey, displayedCueKey, cue, premium.enabled, premium.outDuration, displayCue, disableTransitions]);
  useEffect(() => {
    const parent = videoRef.current?.parentElement;
    if (!parent || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setFrameRevision((revision) => revision + 1));
    observer.observe(parent);
    return () => observer.disconnect();
  }, [videoRef]);
  const renderedCue = disableTransitions ? cue : displayCue || cue;
  const timedWords = Boolean(renderedCue?.words?.length && renderedCue.words.length === renderedCue.text.split(/\s+/).filter(Boolean).length);
  const adjustedTime = currentTime - timingOffset;
  const hormoziWords = useMemo(() => style.hormozi.enabled
    ? collectHormoziWords(cues.length ? cues : renderedCue ? [renderedCue] : [])
    : undefined, [style.hormozi.enabled, cues, renderedCue]);
  const activeWords = hormoziWords || (timedWords ? renderedCue?.words : undefined);
  const activeWordIndex = activeWords ? activeWords.reduce((activeIndex, word, index) => {
    const isActive = adjustedTime >= word.start && adjustedTime < word.end;
    return isActive && (activeIndex < 0 || word.start >= activeWords[activeIndex].start) ? index : activeIndex;
  }, -1) : -1;
  const revealedWordIndex = activeWords ? activeWords.reduce((latest, word, index) => word.start <= adjustedTime ? index : latest, -1) : -1;
  useLayoutEffect(() => {
    if (!premium.enabled || !bounds || !containerRef.current) return;
    const block = containerRef.current.querySelector<HTMLElement>('.premium-caption-block');
    if (!block) return;
    // Measure the actual text lines, not the 88%-wide layout container, so
    // positioning can keep the lettering inside the frame without resizing it.
    const layers = Array.from(block.querySelectorAll<HTMLElement>('.premium-caption-support, .premium-caption-emphasis'));
    if (!layers.length) return;
    const rects = layers.map((layer) => layer.getBoundingClientRect());
    const left = Math.min(...rects.map((rect) => rect.left));
    const right = Math.max(...rects.map((rect) => rect.right));
    const top = Math.min(...rects.map((rect) => rect.top));
    const bottom = Math.max(...rects.map((rect) => rect.bottom));
    const anchor = containerRef.current.getBoundingClientRect();
    const centerX = anchor.left + anchor.width / 2;
    const centerY = anchor.top + anchor.height / 2;
    const next = {
      left: Math.max(0, (centerX - left) / bounds.width * 100),
      right: Math.max(0, (right - centerX) / bounds.width * 100),
      top: Math.max(0, (centerY - top) / bounds.height * 100),
      bottom: Math.max(0, (bottom - centerY) / bounds.height * 100),
    };
    setPremiumExtents((current) => Object.keys(next).some((key) => Math.abs(next[key as keyof CaptionExtents] - current[key as keyof CaptionExtents]) > 0.1) ? next : current);
  }, [premium.enabled, bounds?.left, bounds?.top, bounds?.width, bounds?.height, cueKey, displayedCueKey, activeWordIndex, style, videoRef]);
  useEffect(() => {
    if (!editable || !cue || !bounds || !containerRef.current || premium.enabled) return;
    const box = containerRef.current.getBoundingClientRect();
    const halfWidth = box.width / 2 / bounds.width * 100;
    const boxHeight = box.height / bounds.height * 100;
    const x = Math.max(halfWidth, Math.min(100 - halfWidth, style.position.x));
    const y = Math.max(boxHeight, Math.min(100, style.position.y));
    if (Math.abs(x - style.position.x) > .01 || Math.abs(y - style.position.y) > .01) setStyle({ position: { x, y } });
  }, [editable, cue, bounds?.width, bounds?.height, style.position.x, style.position.y, style.scale, setStyle, premium.enabled]);
  if ((!displayCue && !cue) || !bounds) return null;
  if (!renderedCue) return null;
  const renderPosition = premium.enabled ? {
    // Clamp position only; font sizes and the highlight ratio stay untouched.
    x: Math.max(premium.verticalSafeZone.left, 1 + premiumExtents.left, Math.min(100 - premium.verticalSafeZone.right, 99 - premiumExtents.right, 50 + premium.xOffset)),
    y: Math.max(premium.verticalSafeZone.top, 1 + premiumExtents.top, Math.min(100 - premium.verticalSafeZone.bottom, 99 - premiumExtents.bottom, premium.positionY + premium.yOffset)),
  } : style.position;
  const position = positionToPixels(renderPosition, bounds);
  const begin = (event: ReactPointerEvent<HTMLElement>, mode: 'drag' | 'resize') => {
    if (mode === 'drag' && !(event.target as HTMLElement).closest('.caption-renderer-content')) return;
    event.preventDefault(); event.stopPropagation(); event.currentTarget.setPointerCapture(event.pointerId);
    pointer.current = { x: event.clientX, y: event.clientY, startX: renderPosition.x, startY: renderPosition.y, scale: premium.enabled ? premium.fontSizeBase : style.scale, mode };
  };
  const move = (event: ReactPointerEvent<HTMLElement>) => {
    const start = pointer.current;
    if (!start || !bounds) return;
    if (start.mode === 'drag') {
      const box = containerRef.current?.getBoundingClientRect();
      const halfWidth = (box?.width || 0) / 2 / bounds.width * 100;
      const boxHeight = (box?.height || 0) / bounds.height * 100;
      const marginLeft = premium.enabled ? Math.max(premium.verticalSafeZone.left, 1 + premiumExtents.left) : halfWidth;
      const marginRight = premium.enabled ? Math.max(premium.verticalSafeZone.right, 1 + premiumExtents.right) : halfWidth;
      const marginTop = premium.enabled ? Math.max(premium.verticalSafeZone.top, 1 + premiumExtents.top) : boxHeight;
      const marginBottom = premium.enabled ? Math.max(premium.verticalSafeZone.bottom, 1 + premiumExtents.bottom) : 0;
      const x = Math.max(marginLeft, Math.min(100 - marginRight, start.startX + (event.clientX - start.x) / bounds.width * 100));
      const y = Math.max(marginTop, Math.min(100 - marginBottom, start.startY + (event.clientY - start.y) / bounds.height * 100));
      if (premium.enabled) setStyle({ premium: { xOffset: x - 50, yOffset: y - premium.positionY } });
      else setStyle({ position: { x, y } });
    } else {
      const nextScale = Math.max(1, Math.min(20, start.scale + (event.clientX - start.x + event.clientY - start.y) * 0.05));
      if (premium.enabled) setStyle({ premium: { fontSizeBase: nextScale } });
      else setStyle({ scale: Math.max(40, Math.min(250, Math.round(start.scale + (event.clientX - start.x + event.clientY - start.y) * 0.35))) });
    }
  };
  const end = (event: ReactPointerEvent<HTMLElement>) => { pointer.current = null; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); };
  return <div key={`${renderedCue.start}-${style.animation}`} className={`absolute z-10 ${isExiting ? 'premium-caption-exit' : ''}`} style={{ left: bounds.left + position.x, top: bounds.top + position.y, transform: premium.enabled || style.hormozi.enabled ? 'translate(-50%, -50%)' : 'translate(-50%, -100%)', width: bounds.width, display: 'flex', justifyContent: 'center', animationDuration: isExiting ? `${premium.outDuration}ms` : undefined }}>
    <div ref={containerRef} onPointerDown={editable ? (event) => begin(event, 'drag') : undefined} onPointerMove={editable ? move : undefined} onPointerUp={editable ? end : undefined} onPointerCancel={editable ? end : undefined} className="relative flex w-full max-w-full cursor-move touch-none select-none justify-center rounded-md px-1 py-0.5 text-center">
      <CaptionRenderer className="caption-renderer-content" style={style} text={renderedCue.text} words={activeWords} activeWordIndex={activeWordIndex} revealedWordIndex={revealedWordIndex} containerSize={{ width: bounds.width, height: bounds.height }} maxWordsPerLineOverride={maxWordsPerLineOverride} maxLinesPerSubtitleOverride={maxLinesPerSubtitleOverride} />
      {editable && <button type="button" aria-label="Resize captions" onClick={(event) => event.stopPropagation()} onPointerDown={(event) => begin(event, 'resize')} onPointerMove={move} onPointerUp={end} onPointerCancel={end} className="absolute -bottom-2 -right-2 h-3.5 w-3.5 cursor-nwse-resize rounded-sm border border-white bg-[#dc735c] shadow" />}
    </div>
  </div>;
}
