/**
 * Page-scene registry. Every area of the console maps to a distinct camera
 * vantage + atmosphere in the *same* world, so navigating between sections feels
 * like travelling to a different part of one environment rather than swapping
 * unrelated screens. The `SceneController` reads the pathname and lerps the
 * global camera/lighting toward the matching config.
 *
 * Accent hues are expressed as THREE-ready hex; intensity scales bloom + ambient
 * motion (kept low on data-dense pages so it never competes with content).
 */
export interface SceneConfig {
  /** Camera eye position. */
  eye: [number, number, number];
  /** Camera look-at target. */
  look: [number, number, number];
  /** Accent colour for the core glow + key light in this area. */
  accent: string;
  /** Secondary grid/line colour. */
  grid: string;
  /** Exponential fog density. */
  fog: number;
  /** Ambient-motion / bloom intensity multiplier (0.4 quiet … 1 vivid). */
  intensity: number;
}

export const BASE_SCENE: SceneConfig = {
  eye: [0, 2.6, 10],
  look: [0, 1.4, -6],
  accent: '#4c8dff',
  grid: '#1c3b6e',
  fog: 0.05,
  intensity: 0.7,
};

/** Ordered longest-prefix-first so `/broker/loads` beats `/broker`. */
const REGISTRY: Array<[string, Partial<SceneConfig>]> = [
  ['/experience', {}], // marketing owns its own canvas; kept for completeness
  ['/login', { eye: [0, 1.7, 8.5], look: [0, 1.2, -4], accent: '#4c8dff', fog: 0.045, intensity: 0.85 }],
  ['/broker/loads', { eye: [-3.4, 2.0, 9], look: [0.4, 1.3, -6.5], accent: '#4c8dff', grid: '#1c3b6e', fog: 0.052, intensity: 0.6 }],
  ['/broker/capacity', { eye: [-2.2, 2.8, 9.5], look: [0, 1.2, -7], accent: '#4c8dff', fog: 0.052, intensity: 0.55 }],
  ['/broker', { eye: [-3, 2.3, 9.5], look: [0.3, 1.4, -6.5], accent: '#4c8dff', fog: 0.05, intensity: 0.6 }],
  ['/carrier/tracking', { eye: [3.2, 1.9, 9], look: [-0.3, 1.2, -6.5], accent: '#3fd0c9', grid: '#155e58', fog: 0.05, intensity: 0.65 }],
  ['/carrier', { eye: [3, 2.1, 9.5], look: [-0.2, 1.4, -6.5], accent: '#3fd0c9', grid: '#155e58', fog: 0.05, intensity: 0.6 }],
  ['/ops', { eye: [0, 3.3, 9], look: [0, 1.0, -7.5], accent: '#ffb454', grid: '#5a4111', fog: 0.055, intensity: 0.6 }],
  ['/compliance', { eye: [-4, 1.7, 8.5], look: [-1, 1.0, -6], accent: '#8fb4ff', grid: '#243a63', fog: 0.06, intensity: 0.5 }],
  ['/admin', { eye: [4, 3.2, 9], look: [1, 1.2, -7], accent: '#9d7bff', grid: '#33245e', fog: 0.055, intensity: 0.55 }],
  ['/account', { eye: [0, 2.4, 11], look: [0, 1.6, -5], accent: '#4c8dff', fog: 0.05, intensity: 0.45 }],
];

export function sceneForPath(pathname: string): SceneConfig {
  const match = REGISTRY.find(([prefix]) => pathname === prefix || pathname.startsWith(prefix + '/') || pathname.startsWith(prefix));
  return { ...BASE_SCENE, ...(match ? match[1] : {}) };
}

/** Whether the global ambient canvas should render for this route. The marketing
 *  `/experience` route brings its own dedicated immersive scene. */
export function usesGlobalCanvas(pathname: string): boolean {
  return !pathname.startsWith('/experience');
}
