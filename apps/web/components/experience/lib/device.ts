/**
 * Device capability probing, run once on the client before the scene mounts.
 *
 *  - `hasWebGL()` decides between the full WebGL experience and a static
 *    cinematic fallback (see `Fallback.tsx`).
 *  - `detectQuality()` picks a rendering tier from coarse device signals so we
 *    never force the full desktop scene onto a phone or an integrated GPU.
 */
import type { Quality } from './store';

export function hasWebGL(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    const gl =
      canvas.getContext('webgl2') ||
      canvas.getContext('webgl') ||
      canvas.getContext('experimental-webgl');
    return Boolean(gl);
  } catch {
    return false;
  }
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function isTouch(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia('(hover: none), (pointer: coarse)').matches;
}

/**
 * Coarse quality tier. Phones, low core counts and small viewports get the
 * "low" tier: fewer particles, no reflections / depth-of-field, capped DPR.
 */
export function detectQuality(): Quality {
  if (typeof window === 'undefined') return 'low';
  const cores = navigator.hardwareConcurrency ?? 4;
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;
  const smallViewport = Math.min(window.innerWidth, window.innerHeight) < 720;
  if (isTouch() || cores <= 4 || mem <= 4 || smallViewport) return 'low';
  return 'high';
}

/** DPR ceiling per tier — the single biggest lever on fragment cost. */
export function dprCeiling(quality: Quality): [number, number] {
  return quality === 'high' ? [1, 1.75] : [1, 1.35];
}
