'use client';

import { useEffect, useState } from 'react';
import { motion, useMotionValue, animate } from 'framer-motion';
import type { LoadPhase } from '../lib/store';

/**
 * The cinematic boot sequence. A determinate progress line climbs to ~90% while
 * the WebGL context warms up, then snaps to 100% the moment the scene reports
 * ready and lifts away like a curtain — so there's never a blank frame or a
 * loader that stalls at 100%. Exit is driven by the parent's <AnimatePresence>.
 */
export function Loader({ phase, onFinished }: {
  phase: LoadPhase;
  onFinished: () => void;
}): React.JSX.Element {
  const p = useMotionValue(0);
  const [pct, setPct] = useState(0);

  useEffect(() => {
    const controls = animate(p, 0.9, { duration: 1.8, ease: [0.4, 0, 0.2, 1] });
    const unsub = p.on('change', (v) => setPct(Math.round(v * 100)));
    return () => {
      controls.stop();
      unsub();
    };
  }, [p]);

  useEffect(() => {
    if (phase !== 'reveal') return;
    const controls = animate(p, 1, { duration: 0.5, ease: 'easeOut', onComplete: onFinished });
    return () => controls.stop();
  }, [phase, p, onFinished]);

  return (
    <motion.div
      className="loader"
      initial={{ opacity: 1 }}
      exit={{ opacity: 0, y: '-100%' }}
      transition={{ duration: 0.9, ease: [0.76, 0, 0.24, 1] }}
    >
      <div className="loader-inner">
        <motion.div
          className="loader-brand"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.7, ease: 'easeOut' }}
        >
          <span className="loader-mark" aria-hidden>
            RG
          </span>
          <span className="loader-word">RelayGrid AI</span>
        </motion.div>
        <div className="loader-meta">
          <span>Composing the network</span>
          <span className="loader-pct">{String(pct).padStart(2, '0')}%</span>
        </div>
        <div className="loader-track" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
          <motion.div className="loader-fill" style={{ scaleX: p }} />
        </div>
      </div>
    </motion.div>
  );
}
