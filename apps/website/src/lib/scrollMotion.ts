import { useEffect, type RefObject } from 'react';

export function clamp01(v: number): number {
  if (v <= 0) return 0;
  if (v >= 1) return 1;
  return v;
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Smoothly maps scroll progress of an element onto a CSS custom property (0..1)
 * using damped rAF interpolation for tactile flagship inertia (Meta / Apple feel).
 *
 * - "hero-exit":   0 at page top -> 1 when hero bottom crosses top of viewport
 * - "sticky":      0 when element top hits viewport top -> 1 when element bottom hits viewport bottom
 * - "enter-full":  0 when element top enters viewport bottom -> 1 when element top hits viewport top
 */
export function useSmoothScrollVar(
  ref: RefObject<HTMLElement | null>,
  varName: string,
  mode: 'hero-exit' | 'sticky' | 'enter-full',
  onUpdate?: (p: number) => void,
  damping = 0.14
): void {
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof window === 'undefined') return;

    const reduced = prefersReducedMotion();
    let target = 0;
    let current = 0;
    let rafId = 0;
    let initialized = false;

    const computeTarget = (): number => {
      const node = ref.current;
      if (!node) return 0;
      const rect = node.getBoundingClientRect();
      const vh = window.innerHeight || 900;
      if (mode === 'hero-exit') {
        return clamp01(-rect.top / Math.max(1, vh * 0.85));
      }
      if (mode === 'sticky') {
        const travel = Math.max(1, rect.height - vh);
        return clamp01(-rect.top / travel);
      }
      // enter-full: 0 when top enters bottom of screen, 1 when top reaches top of screen
      return clamp01((vh - rect.top) / Math.max(1, vh));
    };

    const apply = (val: number) => {
      const node = ref.current;
      if (!node) return;
      node.style.setProperty(varName, val.toFixed(4));
      if (onUpdate) onUpdate(val);
    };

    const tick = () => {
      const diff = target - current;
      if (Math.abs(diff) < 0.0008 || reduced) {
        current = target;
        apply(current);
        rafId = 0;
        return;
      }
      current += diff * damping;
      apply(current);
      rafId = window.requestAnimationFrame(tick);
    };

    const onScrollOrResize = () => {
      target = reduced ? (mode === 'enter-full' ? 1 : 0) : computeTarget();
      if (!initialized) {
        initialized = true;
        current = target;
        apply(current);
        return;
      }
      if (!rafId) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    onScrollOrResize();
    window.addEventListener('scroll', onScrollOrResize, { passive: true });
    window.addEventListener('resize', onScrollOrResize, { passive: true });
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', onScrollOrResize);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [ref, varName, mode, onUpdate, damping]);
}

/**
 * Subtle desktop pointer micro-parallax (--mx, --my in -1..1).
 */
export function usePointerDepth(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof window === 'undefined' || prefersReducedMotion()) return;
    if (window.matchMedia && !window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
      return;
    }

    let tx = 0;
    let ty = 0;
    let cx = 0;
    let cy = 0;
    let rafId = 0;

    const tick = () => {
      cx += (tx - cx) * 0.08;
      cy += (ty - cy) * 0.08;
      const node = ref.current;
      if (node) {
        node.style.setProperty('--mx', cx.toFixed(4));
        node.style.setProperty('--my', cy.toFixed(4));
      }
      if (Math.abs(tx - cx) > 0.001 || Math.abs(ty - cy) > 0.001) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        rafId = 0;
      }
    };

    const onMove = (e: PointerEvent) => {
      const node = ref.current;
      if (!node) return;
      const r = node.getBoundingClientRect();
      if (r.bottom < 0 || r.top > window.innerHeight) return;
      tx = Math.max(-1, Math.min(1, ((e.clientX - r.left) / Math.max(1, r.width)) * 2 - 1));
      ty = Math.max(-1, Math.min(1, ((e.clientY - r.top) / Math.max(1, r.height)) * 2 - 1));
      if (!rafId) rafId = window.requestAnimationFrame(tick);
    };

    const onLeave = () => {
      tx = 0;
      ty = 0;
      if (!rafId) rafId = window.requestAnimationFrame(tick);
    };

    el.addEventListener('pointermove', onMove, { passive: true });
    el.addEventListener('pointerleave', onLeave, { passive: true });
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerleave', onLeave);
    };
  }, [ref]);
}
