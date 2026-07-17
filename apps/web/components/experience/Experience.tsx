'use client';

import { useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { AnimatePresence } from 'framer-motion';
import { view, setLoadPhase } from './lib/store';
import { hasWebGL, detectQuality, prefersReducedMotion, isTouch } from './lib/device';
import { useSmoothScroll, useVisibility, usePointer, useLoadPhase } from './lib/hooks';
import type { Quality } from './lib/store';
import { Nav } from './ui/Nav';
import { Overlay } from './ui/Overlay';
import { Loader } from './ui/Loader';
import { Cursor } from './ui/Cursor';
import { Fallback } from './ui/Fallback';

// The WebGL bundle is client-only and lazily loaded — it never ships in the
// server HTML and only downloads once we've confirmed the device can use it.
const Scene = dynamic(() => import('./scene/Scene'), { ssr: false });

interface Caps {
  webgl: boolean;
  quality: Quality;
  reduced: boolean;
  touch: boolean;
}

/**
 * Client root of the experience. Probes device capability, wires up smooth
 * scroll / pointer / visibility, and composes the three layers: the WebGL (or
 * fallback) scene, the DOM story overlay, and the boot loader. Everything above
 * this is a thin server component so the route still streams instantly.
 */
export function Experience(): React.JSX.Element {
  const [caps, setCaps] = useState<Caps | null>(null);
  const phase = useLoadPhase();
  const hotspotPortal = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const reduced = prefersReducedMotion();
    const webgl = hasWebGL();
    const quality = detectQuality();
    view.reduced = reduced;
    view.quality = quality;
    setCaps({ webgl, quality, reduced, touch: isTouch() });
    // Without WebGL there's no scene to warm up — reveal the story immediately.
    if (!webgl) setLoadPhase('ready');
  }, []);

  // Safety net: never let the loader stall if the scene fails to report ready
  // (dynamic-import error, blocked context) — reveal the story regardless.
  useEffect(() => {
    const id = window.setTimeout(() => setLoadPhase('ready'), 8000);
    return () => window.clearTimeout(id);
  }, []);

  useSmoothScroll(caps?.reduced ?? false);
  useVisibility();
  usePointer();

  const ready = phase === 'ready';
  const cursorEnabled = caps ? !caps.touch && !caps.reduced : false;

  return (
    <div className="cinema">
      <Cursor enabled={cursorEnabled} />

      {/* Layer 0 — the scene (WebGL) or its static fallback. */}
      {caps?.webgl && (
        <div className="canvas-layer">
          <Scene
            quality={caps.quality}
            hotspotPortal={hotspotPortal}
            onReady={() => setLoadPhase('reveal')}
          />
        </div>
      )}
      {caps && !caps.webgl && <Fallback />}

      {/* Layer 1 — in-scene hotspots portal (sits above the DOM story). */}
      <div className="hotspot-layer" ref={hotspotPortal} />

      {/* Layer 2 — chrome + story. */}
      <Nav />
      <Overlay ready={ready || (caps ? !caps.webgl : false)} reduced={caps?.reduced ?? false} />

      {/* Layer 3 — the cinematic boot loader. */}
      <AnimatePresence>
        {phase !== 'ready' && <Loader key="loader" phase={phase} onFinished={() => setLoadPhase('ready')} />}
      </AnimatePresence>
    </div>
  );
}
