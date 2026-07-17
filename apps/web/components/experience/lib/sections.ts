/**
 * The seven-beat story of the experience. Each section owns:
 *   - the copy the DOM overlay renders, and
 *   - a camera keyframe (eye position + look-at target) the rig flies through.
 *
 * Scroll progress (0..1) is mapped onto a Catmull-Rom curve built from these
 * keyframes, so the camera glides continuously through the scene rather than
 * cutting between sections. Coordinates: the relay grid lies on the XZ plane at
 * y≈0, the network recedes toward −Z, and the "core" hovers at (0, 2.2, −6).
 */
import { Vector3 } from 'three';

export interface SectionSpec {
  id: string;
  index: number;
  /** Camera eye position for this beat. */
  eye: [number, number, number];
  /** Point the camera looks at for this beat. */
  look: [number, number, number];
}

export const SECTIONS: SectionSpec[] = [
  { id: 'hero', index: 0, eye: [0, 3.2, 15], look: [0, 2.1, -6] },
  { id: 'intro', index: 1, eye: [0.4, 2.7, 7.6], look: [0, 2.2, -6.5] },
  { id: 'features', index: 2, eye: [-6.2, 2.1, 3.2], look: [-1.5, 1.5, -8.5] },
  { id: 'demo', index: 3, eye: [4.6, 1.7, -0.6], look: [1.2, 1.2, -9] },
  { id: 'metrics', index: 4, eye: [0, 7.2, 11], look: [0, 0.4, -10.5] },
  { id: 'cta', index: 5, eye: [0, 2.8, 4.2], look: [0, 2.2, -6] },
  { id: 'footer', index: 6, eye: [0, 3.6, 9.5], look: [0, 2.0, -6] },
];

export const SECTION_COUNT = SECTIONS.length;

/** Pre-built Vector3 arrays for the camera curves (module-level, allocated once). */
export const EYE_POINTS = SECTIONS.map((s) => new Vector3(...s.eye));
export const LOOK_POINTS = SECTIONS.map((s) => new Vector3(...s.look));

/** Content model consumed by the DOM overlay. Kept separate from geometry. */
export interface Feature {
  title: string;
  body: string;
}
export interface Metric {
  value: string;
  label: string;
}

export const COPY = {
  brand: 'RelayGrid AI',
  hero: {
    eyebrow: 'The always-on network for freight',
    title: ['Freight that', 'moves itself.'],
    sub: 'Every day, 200,000 truckloads are booked by hand — over phone, email and text. RelayGrid collapses that mountain of calls into a single, seamless transaction.',
    primary: 'Enter the network',
    secondary: 'See how it works',
  },
  intro: {
    eyebrow: 'Why we built it',
    title: 'Two AI agents. One living network.',
    sub: '96% of trucking companies run fewer than ten trucks. A single broker rep fields 300 calls a day. RelayGrid puts an always-on agent on both sides of every load.',
  },
  features: [
    {
      title: 'An always-on dispatcher',
      body: 'Works for carriers over phone, text and email — vetting them, learning equipment and lane preferences, and updating it all in real time. When the right load appears, they hear first.',
    },
    {
      title: 'An always-on carrier rep',
      body: 'Plugs straight into the TMS to read load details, price ranges and stop notes, then finds the right truck for every shipment — no hold music, no buried freight.',
    },
    {
      title: 'Trust, deeply vetted',
      body: 'Every broker carries strong credit and a record of paying on time. Every carrier is screened against custom rules for each load, shipper and lane. Trust is non-negotiable.',
    },
  ] as Feature[],
  demo: {
    eyebrow: 'Live matching',
    title: 'Watch a match happen.',
    sub: 'Each point is a carrier or a broker on the network. Select one and RelayGrid fires the match — vetting both sides and firing a beam down the lane in real time.',
    hint: 'Tap a glowing node',
  },
  metrics: {
    eyebrow: 'Proof',
    title: 'Momentum you can measure.',
    items: [
      { value: '10,000+', label: 'carriers onboarded' },
      { value: '15+', label: 'of the top 100 U.S. brokers' },
      { value: '$17M', label: 'raised, led by First Round' },
      { value: '<6 mo', label: 'from launch to scale' },
    ] as Metric[],
    partners: ['Ally Logistics', 'Sage Freight', 'KCH Transportation'],
  },
  cta: {
    eyebrow: 'Get on the grid',
    title: 'Level up how freight moves.',
    sub: 'Brokers tap into vetted capacity the moment it appears. Carriers stop chasing freight and start hauling it.',
    broker: 'For brokers',
    carrier: 'For carriers',
  },
  nav: ['Network', 'Why', 'Product', 'Live', 'Proof', 'Start'],
};
