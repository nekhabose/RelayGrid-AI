'use client';

import { motion } from 'framer-motion';
import { COPY } from '../lib/sections';
import { SplitText, Reveal } from './Reveal';
import { Counter } from './Counter';
import { MagneticButton } from './MagneticButton';
import { scrollToId } from '../lib/hooks';

/** Parsed metric strings → animatable parts for the <Counter/>. */
const METRICS = [
  { value: 10000, prefix: '', suffix: '+', label: 'carriers onboarded' },
  { value: 15, prefix: '', suffix: '+', label: 'of the top 100 U.S. brokers' },
  { value: 17, prefix: '$', suffix: 'M', label: 'raised, led by First Round' },
  { value: 6, prefix: '<', suffix: ' mo', label: 'from launch to scale' },
];

/**
 * The DOM story layered over the WebGL scene. Each <section> is a full-height
 * beat that the fixed canvas parallaxes behind; text reveals fire as sections
 * scroll into view (or, for the hero, when the loader lifts). Panels are pinned
 * to alternating sides so the 3D core and network stay visible between the copy.
 */
export function Overlay({ ready, reduced }: { ready: boolean; reduced: boolean }): React.JSX.Element {
  return (
    <main className="overlay" id="main">
      {/* 1 — HERO */}
      <section className="panel panel--hero" id="hero">
        <div className="panel-inner hero-inner">
          <motion.span
            className="eyebrow"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: ready ? 1 : 0, y: ready ? 0 : 10 }}
            transition={{ duration: 0.7, delay: 0.1 }}
          >
            {COPY.hero.eyebrow}
          </motion.span>
          <h1 className="hero-title">
            <SplitText text={COPY.hero.title[0]!} as="span" active={ready} />
            <SplitText text={COPY.hero.title[1]!} as="span" active={ready} delay={0.12} className="hero-title-accent" />
          </h1>
          <motion.p
            className="hero-sub"
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: ready ? 1 : 0, y: ready ? 0 : 18 }}
            transition={{ duration: 0.8, delay: 0.5 }}
          >
            {COPY.hero.sub}
          </motion.p>
          <motion.div
            className="hero-cta"
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: ready ? 1 : 0, y: ready ? 0 : 18 }}
            transition={{ duration: 0.8, delay: 0.66 }}
          >
            <MagneticButton onClick={() => scrollToId('cta')} variant="primary">
              {COPY.hero.primary}
            </MagneticButton>
            <MagneticButton onClick={() => scrollToId('demo')} variant="ghost">
              {COPY.hero.secondary}
            </MagneticButton>
          </motion.div>
        </div>
        <motion.div
          className="scroll-cue"
          initial={{ opacity: 0 }}
          animate={{ opacity: ready ? 1 : 0 }}
          transition={{ duration: 1, delay: 1 }}
        >
          <span>Scroll to explore</span>
          <span className="scroll-cue-line" aria-hidden />
        </motion.div>
      </section>

      {/* 2 — INTRO */}
      <section className="panel panel--left" id="intro">
        <div className="panel-inner">
          <span className="eyebrow">{COPY.intro.eyebrow}</span>
          <SplitText text={COPY.intro.title} as="h2" className="panel-title" />
          <Reveal delay={0.15}>
            <p className="panel-body">{COPY.intro.sub}</p>
          </Reveal>
        </div>
      </section>

      {/* 3 — FEATURES */}
      <section className="panel panel--right" id="features">
        <div className="panel-inner">
          <span className="eyebrow">Product</span>
          <SplitText text="One network, two agents." as="h2" className="panel-title" />
          <ol className="feature-list">
            {COPY.features.map((f, i) => (
              <Reveal key={f.title} delay={i * 0.08} className="feature">
                <span className="feature-index">{String(i + 1).padStart(2, '0')}</span>
                <div>
                  <h3 className="feature-title">{f.title}</h3>
                  <p className="feature-body">{f.body}</p>
                </div>
              </Reveal>
            ))}
          </ol>
        </div>
      </section>

      {/* 4 — INTERACTIVE DEMO */}
      <section className="panel panel--left" id="demo">
        <div className="panel-inner">
          <span className="eyebrow">{COPY.demo.eyebrow}</span>
          <SplitText text={COPY.demo.title} as="h2" className="panel-title" />
          <Reveal delay={0.15}>
            <p className="panel-body">{COPY.demo.sub}</p>
          </Reveal>
          <Reveal delay={0.3}>
            <span className="hint-pill">
              <span className="hint-pulse" aria-hidden />
              {COPY.demo.hint}
            </span>
          </Reveal>
        </div>
      </section>

      {/* 5 — PROOF / METRICS */}
      <section className="panel panel--center" id="metrics">
        <div className="panel-inner metrics-inner">
          <span className="eyebrow">{COPY.metrics.eyebrow}</span>
          <SplitText text={COPY.metrics.title} as="h2" className="panel-title" />
          <div className="metric-grid">
            {METRICS.map((m, i) => (
              <Reveal key={m.label} delay={i * 0.08} className="metric">
                <span className="metric-value">
                  <Counter value={m.value} prefix={m.prefix} suffix={m.suffix} reduced={reduced} />
                </span>
                <span className="metric-label">{m.label}</span>
              </Reveal>
            ))}
          </div>
          <Reveal delay={0.2}>
            <div className="partners">
              <span className="partners-label">Trusted by</span>
              {COPY.metrics.partners.map((p) => (
                <span className="partner" key={p}>
                  {p}
                </span>
              ))}
            </div>
          </Reveal>
        </div>
      </section>

      {/* 6 — CTA */}
      <section className="panel panel--center" id="cta">
        <div className="panel-inner cta-inner">
          <span className="eyebrow">{COPY.cta.eyebrow}</span>
          <SplitText text={COPY.cta.title} as="h2" className="cta-title" />
          <Reveal delay={0.15}>
            <p className="panel-body">{COPY.cta.sub}</p>
          </Reveal>
          <Reveal delay={0.28}>
            <div className="cta-row">
              <MagneticButton href="/login" variant="primary">
                {COPY.cta.broker}
              </MagneticButton>
              <MagneticButton href="/login" variant="ghost">
                {COPY.cta.carrier}
              </MagneticButton>
            </div>
          </Reveal>
        </div>
      </section>

      {/* 7 — FOOTER */}
      <footer className="panel panel--footer" id="footer">
        <div className="footer-inner">
          <div className="footer-brand">
            <span className="nav-mark" aria-hidden>
              RG
            </span>
            <span>RelayGrid AI</span>
          </div>
          <p className="footer-tag">Reducing a mountain of phone calls to a single, seamless transaction.</p>
          <div className="footer-links">
            <a href="/login">Sign in</a>
            <button className="linklike" onClick={() => scrollToId('hero')} data-cursor="grow">
              Back to top
            </button>
          </div>
          <span className="footer-copy">© {2026} RelayGrid AI · An interactive demo experience</span>
        </div>
      </footer>
    </main>
  );
}
