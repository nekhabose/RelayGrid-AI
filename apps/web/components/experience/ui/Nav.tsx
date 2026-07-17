'use client';

import { motion } from 'framer-motion';
import { COPY } from '../lib/sections';
import { useActiveSection, scrollToId } from '../lib/hooks';
import { MagneticButton } from './MagneticButton';

const LINKS: Array<{ label: string; id: string; index: number }> = [
  { label: COPY.nav[0]!, id: 'hero', index: 0 },
  { label: COPY.nav[1]!, id: 'intro', index: 1 },
  { label: COPY.nav[2]!, id: 'features', index: 2 },
  { label: COPY.nav[3]!, id: 'demo', index: 3 },
  { label: COPY.nav[4]!, id: 'metrics', index: 4 },
];

/** Minimal floating chrome over the scene: brand, section jumps, and a CTA. */
export function Nav(): React.JSX.Element {
  const active = useActiveSection();
  return (
    <motion.header
      className="nav"
      initial={{ opacity: 0, y: -16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.8, delay: 0.2, ease: 'easeOut' }}
    >
      <button className="nav-brand" data-cursor="grow" onClick={() => scrollToId('hero')}>
        <span className="nav-mark" aria-hidden>
          RG
        </span>
        <span className="nav-name">RelayGrid</span>
      </button>

      <nav className="nav-links" aria-label="Sections">
        {LINKS.map((l) => (
          <button
            key={l.id}
            className={`nav-link${active === l.index ? ' is-active' : ''}`}
            onClick={() => scrollToId(l.id)}
            data-cursor="grow"
          >
            {l.label}
            <span className="nav-link-dot" aria-hidden />
          </button>
        ))}
      </nav>

      <div className="nav-cta">
        <MagneticButton onClick={() => scrollToId('cta')} variant="primary" strength={0.3}>
          Get on the grid
        </MagneticButton>
      </div>
    </motion.header>
  );
}
