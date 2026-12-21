import { useEffect, useRef, useState } from "react";

const MIN_DT_MS = 2;
const MAX_DT_MS = 50;
const BASE_CHARS_PER_SEC = 140;
const CATCHUP_HORIZON_MS = 95;

function snapCodePointBoundary(text: string, index: number): number {
  if (index <= 0 || index >= text.length) return Math.min(text.length, Math.max(0, index));
  const code = text.charCodeAt(index - 1);
  return code >= 0xd800 && code <= 0xdbff ? Math.min(text.length, index + 1) : index;
}

/** Pure VSync frame-paced cursor step (`<= 100 LOC`), scaling linearly with real `dtMs` (60/120/144/240Hz). */
export function advancePacedCursor(
  currentLen: number,
  targetLen: number,
  dtMs: number,
  reducedMotion = false,
): number {
  if (reducedMotion || targetLen <= currentLen) return targetLen;
  const gap = targetLen - currentLen;
  if (gap <= 2) return targetLen;
  const clampedDt = Math.min(MAX_DT_MS, Math.max(MIN_DT_MS, Number.isFinite(dtMs) ? dtMs : 16));
  const step = Math.max(
    1,
    Math.round((BASE_CHARS_PER_SEC * clampedDt) / 1000 + (gap * clampedDt) / CATCHUP_HORIZON_MS),
  );
  return Math.min(targetLen, currentLen + step);
}

/** Persistent VSync-paced reveal cursor: new chunks extend `targetRef` without restarting rAF. */
export function usePacedText(text: string, streaming: boolean, reducedMotion: boolean): string {
  const bypass = reducedMotion || !streaming || typeof requestAnimationFrame === "undefined";
  const [shownLen, setShownLen] = useState<number>(() => (bypass ? text.length : 0));
  const targetRef = useRef(text);
  targetRef.current = text;
  const shownLenRef = useRef(shownLen);
  shownLenRef.current = shownLen;
  const rafIdRef = useRef(0);
  const lastTsRef = useRef(0);

  useEffect(() => {
    const stopLoop = () => {
      if (!rafIdRef.current) return;
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = 0;
      lastTsRef.current = 0;
    };
    if (bypass || text.length < shownLenRef.current) {
      stopLoop();
      if (shownLenRef.current !== text.length) {
        shownLenRef.current = text.length;
        setShownLen(text.length);
      }
      return;
    }
    if (shownLenRef.current >= text.length || rafIdRef.current !== 0) return;

    const tick = (ts: number) => {
      const target = targetRef.current;
      const dt = lastTsRef.current > 0 ? ts - lastTsRef.current : 16;
      lastTsRef.current = ts;
      const nextLen = snapCodePointBoundary(target, advancePacedCursor(shownLenRef.current, target.length, dt, false));
      if (nextLen !== shownLenRef.current) {
        shownLenRef.current = nextLen;
        setShownLen(nextLen);
      }
      if (nextLen < target.length) {
        rafIdRef.current = requestAnimationFrame(tick);
      } else {
        rafIdRef.current = 0;
        lastTsRef.current = 0;
      }
    };
    rafIdRef.current = requestAnimationFrame(tick);
  }, [text, bypass]);

  useEffect(() => () => {
    if (rafIdRef.current) cancelAnimationFrame(rafIdRef.current);
    rafIdRef.current = 0;
  }, []);

  if (bypass || shownLen >= text.length) return text;
  return text.slice(0, snapCodePointBoundary(text, shownLen));
}
