'use client';

import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  Object3D,
  ShaderMaterial,
} from 'three';
import type { InstancedMesh, LineSegments } from 'three';
import type { RelayGraph } from '../lib/network';
import { view } from '../lib/store';

const CARRIER = new Color('#4c8dff');
const BROKER = new Color('#ffb454');

/** Line shader: a faint base strand with a bright pulse of light travelling it. */
const lineMaterial = (): ShaderMaterial =>
  new ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uSpeed: { value: 0.18 } },
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    vertexShader: /* glsl */ `
      attribute float aT;       // 0 at one endpoint, 1 at the other
      attribute float aSeed;    // per-edge phase
      attribute vec3  aColor;
      varying float vT; varying float vSeed; varying vec3 vColor;
      void main() {
        vT = aT; vSeed = aSeed; vColor = aColor;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uTime; uniform float uSpeed;
      varying float vT; varying float vSeed; varying vec3 vColor;
      void main() {
        float m = fract(uTime * uSpeed + vSeed);
        float d = abs(vT - m);
        d = min(d, 1.0 - d);            // wrap so the pulse re-enters seamlessly
        float pulse = smoothstep(0.14, 0.0, d);
        float base = 0.10;
        gl_FragColor = vec4(vColor * (base + pulse * 2.2), base + pulse);
      }
    `,
  });

export function RelayNetwork({ graph }: { graph: RelayGraph }): React.JSX.Element {
  const nodesRef = useRef<InstancedMesh>(null);
  const linesRef = useRef<LineSegments>(null);
  const dummy = useMemo(() => new Object3D(), []);

  // Connection-line geometry: two vertices per edge, carrying endpoint + phase.
  const lineGeo = useMemo(() => {
    const { nodes, edges } = graph;
    const pos = new Float32Array(edges.length * 2 * 3);
    const ts = new Float32Array(edges.length * 2);
    const seeds = new Float32Array(edges.length * 2);
    const cols = new Float32Array(edges.length * 2 * 3);
    edges.forEach(([a, b], e) => {
      const na = nodes[a]!;
      const nb = nodes[b]!;
      const seed = (a * 31 + b * 17) % 1000 / 1000;
      pos.set([na.pos.x, na.pos.y, na.pos.z], e * 6);
      pos.set([nb.pos.x, nb.pos.y, nb.pos.z], e * 6 + 3);
      ts[e * 2] = 0;
      ts[e * 2 + 1] = 1;
      seeds[e * 2] = seed;
      seeds[e * 2 + 1] = seed;
      const c = na.kind === 'broker' || nb.kind === 'broker' ? BROKER : CARRIER;
      cols.set([c.r, c.g, c.b], e * 6);
      cols.set([c.r, c.g, c.b], e * 6 + 3);
    });
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(pos, 3));
    g.setAttribute('aT', new BufferAttribute(ts, 1));
    g.setAttribute('aSeed', new BufferAttribute(seeds, 1));
    g.setAttribute('aColor', new BufferAttribute(cols, 3));
    return g;
  }, [graph]);

  const lineMat = useMemo(lineMaterial, []);

  // Seed instanced-node transforms & colours once.
  useEffect(() => {
    const mesh = nodesRef.current;
    if (!mesh) return;
    graph.nodes.forEach((n, i) => {
      dummy.position.copy(n.pos);
      dummy.scale.setScalar(n.scale * 0.09);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, n.kind === 'carrier' ? CARRIER : BROKER);
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }, [graph, dummy]);

  useFrame((state) => {
    if (!view.visible) return;
    const t = state.clock.elapsedTime;
    // Freeze the travelling pulses under reduced-motion (leave a static frame).
    if (!view.reduced) lineMat.uniforms.uTime!.value = t;

    // Per-node breathing pulse (cheap for ~120 instances).
    const mesh = nodesRef.current;
    if (mesh && !view.reduced) {
      graph.nodes.forEach((n, i) => {
        const s = n.scale * 0.09 * (1 + Math.sin(t * 1.6 + n.phase) * 0.28);
        dummy.position.copy(n.pos);
        dummy.scale.setScalar(s);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      });
      mesh.instanceMatrix.needsUpdate = true;
    }
  });

  return (
    <group>
      <instancedMesh
        ref={nodesRef}
        args={[undefined, undefined, graph.nodes.length]}
        frustumCulled={false}
      >
        <icosahedronGeometry args={[1, 1]} />
        <meshBasicMaterial toneMapped={false} />
      </instancedMesh>
      <lineSegments ref={linesRef} geometry={lineGeo} material={lineMat} frustumCulled={false} />
    </group>
  );
}
