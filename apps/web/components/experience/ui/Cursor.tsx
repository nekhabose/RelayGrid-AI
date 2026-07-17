'use client';

import { useEffect, useState } from 'react';
import { motion, useMotionValue, useSpring } from 'framer-motion';

/**
 * A bespoke two-part cursor — a precise dot that tracks 1:1 and a lagging ring
 * that springs behind it, growing over anything marked `data-cursor="grow"`
 * (buttons, links, hotspots). Rendered only on fine pointers; on touch or
 * reduced-motion the native cursor is left alone.
 */
export function Cursor({ enabled }: { enabled: boolean }): React.JSX.Element | null {
  const x = useMotionValue(-100);
  const y = useMotionValue(-100);
  const rx = useSpring(x, { stiffness: 380, damping: 30, mass: 0.3 });
  const ry = useSpring(y, { stiffness: 380, damping: 30, mass: 0.3 });
  const [grow, setGrow] = useState(false);
  const [down, setDown] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    const move = (e: PointerEvent): void => {
      x.set(e.clientX);
      y.set(e.clientY);
      const t = e.target as HTMLElement | null;
      setGrow(Boolean(t?.closest('[data-cursor="grow"], a, button')));
    };
    const dn = (): void => setDown(true);
    const up = (): void => setDown(false);
    window.addEventListener('pointermove', move, { passive: true });
    window.addEventListener('pointerdown', dn);
    window.addEventListener('pointerup', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerdown', dn);
      window.removeEventListener('pointerup', up);
    };
  }, [enabled, x, y]);

  if (!enabled) return null;

  return (
    <>
      <motion.div className="cursor-dot" style={{ x, y }} aria-hidden />
      <motion.div
        className="cursor-ring"
        style={{ x: rx, y: ry }}
        animate={{ scale: grow ? 1.9 : down ? 0.7 : 1, opacity: grow ? 1 : 0.6 }}
        transition={{ type: 'spring', stiffness: 260, damping: 20 }}
        aria-hidden
      />
    </>
  );
}
