'use client';

import { useEffect, useRef, useState } from 'react';
import { useInView } from 'framer-motion';

/**
 * Counts from 0 to `value` once it scrolls into view, formatting with thousands
 * separators. Prefix/suffix carry the non-numeric parts ("$", "+", " mo"), so
 * "$17M", "10,000+" and "<6 mo" all animate their number and stay readable.
 * Respects reduced-motion by snapping straight to the final value.
 */
export function Counter({
  value,
  prefix = '',
  suffix = '',
  reduced = false,
  duration = 1400,
}: {
  value: number;
  prefix?: string;
  suffix?: string;
  reduced?: boolean;
  duration?: number;
}): React.JSX.Element {
  const ref = useRef<HTMLSpanElement>(null);
  const inView = useInView(ref, { once: true, amount: 0.6 });
  const [n, setN] = useState(0);

  useEffect(() => {
    if (!inView) return;
    if (reduced) {
      setN(value);
      return;
    }
    let raf = 0;
    let start = 0;
    const tick = (t: number): void => {
      if (!start) start = t;
      const p = Math.min(1, (t - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      setN(Math.round(value * eased));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [inView, value, reduced, duration]);

  return (
    <span ref={ref}>
      {prefix}
      {n.toLocaleString('en-US')}
      {suffix}
    </span>
  );
}
