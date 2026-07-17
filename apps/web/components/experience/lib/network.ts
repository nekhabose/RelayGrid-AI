/**
 * Deterministic generation of the relay network geometry: the scattered nodes
 * (carriers & brokers), the connection graph between them, and the subset of
 * "hotspot" nodes the interactive demo can light up. Built once, memoised by the
 * scene, and consumed by instanced meshes / line geometry — so a few hundred
 * objects cost a handful of draw calls.
 */
import { Vector3 } from 'three';
import { mulberry32, rand } from './prng';

export type NodeKind = 'carrier' | 'broker';

export interface RelayNode {
  pos: Vector3;
  kind: NodeKind;
  scale: number;
  /** Phase offset so nodes don't all pulse in lockstep. */
  phase: number;
}

export interface RelayGraph {
  nodes: RelayNode[];
  /** Flat pairs of node indices, one connection per two entries. */
  edges: Array<[number, number]>;
  /** Node indices the demo treats as clickable carriers. */
  hotspots: number[];
}

export function buildNetwork(seed = 1337): RelayGraph {
  const rng = mulberry32(seed);
  const COUNT = 118;
  const nodes: RelayNode[] = [];

  for (let i = 0; i < COUNT; i++) {
    // Scatter across a wide, receding plate with a hole kept clear around the
    // core (0,·,−6) so the hero object reads cleanly.
    let x = rand(rng, -15, 15);
    const z = rand(rng, -24, 5);
    const distToCore = Math.hypot(x - 0, z - -6);
    if (distToCore < 2.6) {
      x += x >= 0 ? 2.6 : -2.6;
    }
    const elevated = rng() > 0.82;
    const y = elevated ? rand(rng, 0.6, 2.4) : rand(rng, 0.02, 0.4);
    const kind: NodeKind = rng() > 0.5 ? 'carrier' : 'broker';
    nodes.push({
      pos: new Vector3(x, y, z),
      kind,
      scale: rand(rng, 0.6, 1.5) * (elevated ? 1.2 : 1),
      phase: rng() * Math.PI * 2,
    });
  }

  // Connect each node to its nearest few neighbours within a radius; cap the
  // fan-out so the graph stays legible and cheap.
  const edges: Array<[number, number]> = [];
  const seen = new Set<string>();
  for (let i = 0; i < COUNT; i++) {
    const near: Array<{ j: number; d: number }> = [];
    for (let j = 0; j < COUNT; j++) {
      if (i === j) continue;
      const d = nodes[i]!.pos.distanceTo(nodes[j]!.pos);
      if (d < 6.5) near.push({ j, d });
    }
    near.sort((a, b) => a.d - b.d);
    const links = 1 + Math.floor(rng() * 2);
    for (let k = 0; k < Math.min(links, near.length); k++) {
      const j = near[k]!.j;
      const key = i < j ? `${i}:${j}` : `${j}:${i}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push([i, j]);
    }
  }

  // Hotspots: carriers sitting in the demo camera's field of view (front-right
  // cluster), sorted nearest-to-camera for a pleasing reveal order.
  const focus = new Vector3(1.2, 1.2, -9);
  const hotspots = nodes
    .map((n, idx) => ({ idx, n }))
    .filter(({ n }) => n.kind === 'carrier' && n.pos.distanceTo(focus) < 5.5)
    .sort((a, b) => a.n.pos.distanceTo(focus) - b.n.pos.distanceTo(focus))
    .slice(0, 5)
    .map(({ idx }) => idx);

  return { nodes, edges, hotspots };
}
