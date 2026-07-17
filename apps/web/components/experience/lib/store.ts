/**
 * A tiny, render-free store shared between the DOM overlay and the WebGL scene.
 *
 * The values that change every frame (scroll progress, pointer position) are
 * kept on a plain mutable object and read inside `useFrame` — mutating them
 * never triggers a React render, which is exactly what a 60fps scene needs.
 * The few values that the *DOM* must react to (the active section, the loading
 * phase) go through a minimal subscribe/notify channel so components can use
 * `useSyncExternalStore` without pulling in a state library.
 */

export type Quality = 'high' | 'low';
export type LoadPhase = 'loading' | 'reveal' | 'ready';

/** Per-frame values. Mutated freely; never a source of React renders. */
export const view = {
  /** Page scroll progress, 0..1, smoothed by Lenis. */
  scroll: 0,
  /** Scroll velocity (signed), used for subtle motion blur / lean. */
  scrollVel: 0,
  /** Normalised pointer, -1..1 on each axis (0,0 = centre). */
  pointerX: 0,
  pointerY: 0,
  /** Whether the pointer is currently over the canvas. */
  pointerActive: false,
  /** Rendering quality tier, chosen once at boot from the device profile. */
  quality: 'high' as Quality,
  /** Honour prefers-reduced-motion: freeze the camera path & damp effects. */
  reduced: false,
  /** Tab visibility — animation loops idle when false. */
  visible: true,
  /** Index of the relay node the demo has most recently "matched" (-1 = none). */
  matched: -1,
  /** Monotonic clock value of the last match trigger, for pulse timing. */
  matchedAt: -1e3,
};

/* ------------------------------------------------------------------ */
/* DOM-facing reactive slice (section index + load phase)              */
/* ------------------------------------------------------------------ */

type Listener = () => void;

let activeSection = 0;
let loadPhase: LoadPhase = 'loading';
const sectionListeners = new Set<Listener>();
const phaseListeners = new Set<Listener>();

export function setActiveSection(i: number): void {
  if (i === activeSection) return;
  activeSection = i;
  sectionListeners.forEach((l) => l());
}
export function subscribeSection(l: Listener): () => void {
  sectionListeners.add(l);
  return () => sectionListeners.delete(l);
}
export const getActiveSection = (): number => activeSection;

export function setLoadPhase(p: LoadPhase): void {
  if (p === loadPhase) return;
  loadPhase = p;
  phaseListeners.forEach((l) => l());
}
export function subscribeLoadPhase(l: Listener): () => void {
  phaseListeners.add(l);
  return () => phaseListeners.delete(l);
}
export const getLoadPhase = (): LoadPhase => loadPhase;

/** Fire a "match" pulse from the demo section. `t` is a scene clock reading. */
export function triggerMatch(nodeIndex: number, t: number): void {
  view.matched = nodeIndex;
  view.matchedAt = t;
}
