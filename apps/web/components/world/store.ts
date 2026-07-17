/**
 * Render-free store for the *global* ambient world that lives behind the whole
 * console (every authenticated surface + login). Separate from the marketing
 * `/experience` store: this one is driven by the current route rather than by
 * scroll. Per-frame values (pointer, the lerp target) are plain fields read
 * inside `useFrame` — mutating them never triggers a React render.
 */
import type { SceneConfig } from './scenes';
import { BASE_SCENE } from './scenes';

export const world = {
  /** Normalised pointer, −1..1, for cursor parallax. */
  pointerX: 0,
  pointerY: 0,
  /** Rendering tier chosen once from the device profile. */
  quality: 'high' as 'high' | 'low',
  /** prefers-reduced-motion → freeze camera drift, parallax, ambient motion. */
  reduced: false,
  /** Tab visibility — the render loop idles when false. */
  visible: true,
  /** The scene the camera/environment is currently easing toward (route-driven). */
  target: { ...BASE_SCENE } as SceneConfig,
};
