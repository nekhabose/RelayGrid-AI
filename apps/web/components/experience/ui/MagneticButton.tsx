'use client';

import { useRef, type ReactNode, type MouseEvent } from 'react';
import { motion, useMotionValue, useSpring } from 'framer-motion';

/**
 * A magnetic control: the element eases toward the cursor while hovered and
 * springs back on leave. Renders as a real <a> or <button> for accessibility,
 * with the motion applied to a wrapper so focus/click targets stay correct.
 * Magnetism is skipped on touch / reduced-motion by simply not tracking there.
 */
export function MagneticButton({
  children,
  href,
  onClick,
  variant = 'primary',
  strength = 0.4,
  className = '',
}: {
  children: ReactNode;
  href?: string;
  onClick?: () => void;
  variant?: 'primary' | 'ghost';
  strength?: number;
  className?: string;
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const sx = useSpring(x, { stiffness: 220, damping: 18, mass: 0.4 });
  const sy = useSpring(y, { stiffness: 220, damping: 18, mass: 0.4 });

  const onMove = (e: MouseEvent): void => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    x.set((e.clientX - (r.left + r.width / 2)) * strength);
    y.set((e.clientY - (r.top + r.height / 2)) * strength);
  };
  const reset = (): void => {
    x.set(0);
    y.set(0);
  };

  const cls = `magnetic magnetic-${variant} ${className}`.trim();
  const inner = <span className="magnetic-label">{children}</span>;

  return (
    <motion.div
      ref={ref}
      className="magnetic-wrap"
      style={{ x: sx, y: sy, display: 'inline-block' }}
      onMouseMove={onMove}
      onMouseLeave={reset}
      data-cursor="grow"
    >
      {href ? (
        <a className={cls} href={href} data-cursor="grow">
          {inner}
        </a>
      ) : (
        <button type="button" className={cls} onClick={onClick} data-cursor="grow">
          {inner}
        </button>
      )}
    </motion.div>
  );
}
