'use client';

import { useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { usePathname } from 'next/navigation';
import { hasWebGL, detectQuality, prefersReducedMotion, isTouch } from '../experience/lib/device';
import { world } from './store';
import { usesGlobalCanvas } from './scenes';
import { MotionProvider, type MotionPrefs } from './MotionProvider';

// Persistent WebGL bundle — client-only, lazily code-split, mounted once and
// kept alive across every navigation.
const GlobalCanvas = dynamic(() => import('./GlobalCanvas').then((m) => m.GlobalCanvas), { ssr: false });

/**
 * The always-mounted shell wrapping the entire application (root layout). It
 * probes device capability once, publishes it to `world` + a MotionProvider,
 * drives cursor parallax, and mounts the single persistent ambient canvas behind
 * the HTML app layer. The marketing `/experience` route brings its own scene, so
 * the ambient canvas steps aside there. The native cursor is deliberately kept on
 * console surfaces (text fields, selection, tables) — parallax is the shared
 * cursor behaviour; the bespoke cursor lives only on the marketing experience.
 */
export function GlobalAppShell({ children }: { children: React.ReactNode }): React.JSX.Element {
  const pathname = usePathname();
  const [prefs, setPrefs] = useState<MotionPrefs>({ reduced: false, quality: 'high', touch: false, webgl: true, ready: false });

  useEffect(() => {
    const reduced = prefersReducedMotion();
    const quality = detectQuality();
    const webgl = hasWebGL();
    const touch = isTouch();
    world.reduced = reduced;
    world.quality = quality;
    setPrefs({ reduced, quality, touch, webgl, ready: true });
  }, []);

  // Cursor parallax (desktop only) — feeds the render-free world store.
  useEffect(() => {
    if (prefs.touch || prefs.reduced) return;
    const onMove = (e: PointerEvent): void => {
      world.pointerX = (e.clientX / window.innerWidth) * 2 - 1;
      world.pointerY = -((e.clientY / window.innerHeight) * 2 - 1);
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, [prefs.touch, prefs.reduced]);

  const showCanvas = prefs.ready && usesGlobalCanvas(pathname);
  const ctx = useMemo<MotionPrefs>(() => prefs, [prefs]);

  return (
    <MotionProvider value={ctx}>
      {showCanvas && (
        <div className="world-canvas" aria-hidden>
          {prefs.webgl ? <GlobalCanvas quality={prefs.quality} /> : <div className="world-fallback" />}
        </div>
      )}
      <div className="app-layer">{children}</div>
    </MotionProvider>
  );
}
