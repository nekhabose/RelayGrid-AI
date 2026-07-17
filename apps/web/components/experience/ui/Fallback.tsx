'use client';

/**
 * Static cinematic backdrop for browsers without WebGL (or when a GPU context
 * can't be created). Pure CSS — a receding neon grid, a soft core glow and a
 * drifting haze — so the story still reads with atmosphere and depth, just
 * without the interactive 3D. Decorative and inert.
 */
export function Fallback(): React.JSX.Element {
  return (
    <div className="fallback" aria-hidden>
      <div className="fallback-sky" />
      <div className="fallback-grid" />
      <div className="fallback-core" />
      <div className="fallback-haze" />
    </div>
  );
}
