'use client';

import { useEffect, useSyncExternalStore } from 'react';
import Lenis from 'lenis';
import {
  view,
  setActiveSection,
  subscribeSection,
  getActiveSection,
  subscribeLoadPhase,
  getLoadPhase,
  type LoadPhase,
} from './store';
import { SECTION_COUNT } from './sections';

/** Reactive read of the active section index for DOM components. */
export function useActiveSection(): number {
  return useSyncExternalStore(subscribeSection, getActiveSection, () => 0);
}

/** Reactive read of the loading phase for the loader / reveal choreography. */
export function useLoadPhase(): LoadPhase {
  return useSyncExternalStore(subscribeLoadPhase, getLoadPhase, () => 'loading');
}

/**
 * Smooth-scroll driver. Lenis owns the wheel/touch inertia; on every scroll we
 * publish normalised progress (0..1) and a damped velocity onto the render-free
 * `view` store, and derive the active section index for the DOM overlay. When
 * reduced-motion is requested we skip Lenis entirely and read native scroll, so
 * the page still tracks — it just doesn't glide.
 */
/** Live Lenis instance, so nav links can request a smooth programmatic scroll. */
let lenisInstance: Lenis | null = null;

/** Smoothly scroll to a section anchor (falls back to native when Lenis is off). */
export function scrollToId(id: string): void {
  const el = document.getElementById(id);
  if (!el) return;
  if (lenisInstance) lenisInstance.scrollTo(el, { offset: 0, duration: 1.2 });
  else el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

export function useSmoothScroll(reduced: boolean): void {
  useEffect(() => {
    const compute = (): void => {
      const doc = document.documentElement;
      const max = doc.scrollHeight - window.innerHeight;
      const p = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
      view.scroll = p;
      // Map progress onto section index with a small bias so a section is
      // "active" a touch before it fills the viewport.
      const idx = Math.round(p * (SECTION_COUNT - 1));
      setActiveSection(Math.min(SECTION_COUNT - 1, Math.max(0, idx)));
    };

    if (reduced) {
      compute();
      window.addEventListener('scroll', compute, { passive: true });
      window.addEventListener('resize', compute);
      return () => {
        window.removeEventListener('scroll', compute);
        window.removeEventListener('resize', compute);
      };
    }

    const lenis = new Lenis({
      duration: 1.1,
      easing: (t) => 1 - Math.pow(1 - t, 3),
      smoothWheel: true,
    });
    lenisInstance = lenis;

    let raf = 0;
    const loop = (time: number): void => {
      lenis.raf(time);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    lenis.on('scroll', (e: { velocity: number }) => {
      compute();
      // Damp toward the reported velocity so the scene lean feels weighty.
      view.scrollVel += (e.velocity - view.scrollVel) * 0.2;
    });

    compute();
    window.addEventListener('resize', compute);
    return () => {
      cancelAnimationFrame(raf);
      lenis.destroy();
      lenisInstance = null;
      window.removeEventListener('resize', compute);
    };
  }, [reduced]);
}

/** Publish tab visibility so animation loops can idle in the background. */
export function useVisibility(): void {
  useEffect(() => {
    const onVis = (): void => {
      view.visible = document.visibilityState === 'visible';
    };
    onVis();
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);
}

/** Publish pointer position (normalised, −1..1) for cursor-driven parallax. */
export function usePointer(): void {
  useEffect(() => {
    const onMove = (e: PointerEvent): void => {
      view.pointerX = (e.clientX / window.innerWidth) * 2 - 1;
      view.pointerY = -((e.clientY / window.innerHeight) * 2 - 1);
      view.pointerActive = true;
    };
    const onLeave = (): void => {
      view.pointerActive = false;
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerout', onLeave);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerout', onLeave);
    };
  }, []);
}
