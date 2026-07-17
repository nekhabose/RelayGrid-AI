/**
 * Deterministic pseudo-random generator (mulberry32). The relay network layout,
 * particle field and connection graph must be identical on every load and
 * between server/client reasoning, so we never touch `Math.random` for layout —
 * we seed this instead. Cheap, good enough distribution for scattering points.
 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function next(): number {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Random float in [min, max) from a generator. */
export const rand = (rng: () => number, min: number, max: number): number =>
  min + rng() * (max - min);
