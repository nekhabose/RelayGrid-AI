'use client';

import { type ReactNode } from 'react';
import { motion, type Variants } from 'framer-motion';

const container: Variants = {
  hidden: {},
  show: { transition: { staggerChildren: 0.055, delayChildren: 0.05 } },
};
const word: Variants = {
  hidden: { y: '110%' },
  show: { y: '0%', transition: { duration: 0.72, ease: [0.22, 1, 0.36, 1] } },
};

/**
 * Word-by-word masked text reveal. Each word rises out of an overflow-clipped
 * line, staggered — the signature "type sliding up from behind a mask" motion,
 * synced to scroll via `whileInView`. Renders semantic text; the spans are
 * purely visual.
 */
export function SplitText({
  text,
  as: Tag = 'h2',
  className = '',
  delay = 0,
  active,
}: {
  text: string;
  as?: 'h1' | 'h2' | 'h3' | 'p' | 'span';
  className?: string;
  delay?: number;
  /** When provided, drives the reveal directly instead of scroll-into-view. */
  active?: boolean;
}): React.JSX.Element {
  const words = text.split(' ');
  const driver =
    active === undefined
      ? ({ whileInView: 'show', viewport: { once: true, amount: 0.5 } } as const)
      : ({ animate: active ? 'show' : 'hidden' } as const);
  return (
    <motion.div
      className={`split ${className}`}
      variants={container}
      initial="hidden"
      {...driver}
      transition={{ delayChildren: delay }}
    >
      <Tag className="split-tag">
        {words.map((w, i) => (
          <span className="split-word" key={`${w}-${i}`}>
            <motion.span className="split-word-inner" variants={word}>
              {w}
            </motion.span>
          </span>
        ))}
      </Tag>
    </motion.div>
  );
}

/** Generic fade-and-rise reveal for arbitrary content. */
export function Reveal({
  children,
  className = '',
  delay = 0,
  y = 26,
}: {
  children: ReactNode;
  className?: string;
  delay?: number;
  y?: number;
}): React.JSX.Element {
  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, y }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.4 }}
      transition={{ duration: 0.8, delay, ease: [0.22, 1, 0.36, 1] }}
    >
      {children}
    </motion.div>
  );
}
