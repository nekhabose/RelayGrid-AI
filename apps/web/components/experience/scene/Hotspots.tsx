'use client';

import { useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { useFrame } from '@react-three/fiber';
import { Html } from '@react-three/drei';
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  ShaderMaterial,
  Vector3,
} from 'three';
import type { RelayGraph } from '../lib/network';
import { triggerMatch, getActiveSection, subscribeSection } from '../lib/store';

/** A one-shot amber "match" beam: a comet head races carrier→broker, then fades. */
function MatchBeam({ from, to, birth, onDone }: {
  from: Vector3;
  to: Vector3;
  birth: number;
  onDone: () => void;
}): React.JSX.Element {
  const geo = useMemo(() => {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array([
      from.x, from.y, from.z, to.x, to.y, to.z,
    ]), 3));
    g.setAttribute('aT', new BufferAttribute(new Float32Array([0, 1]), 1));
    return g;
  }, [from, to]);

  const mat = useMemo(
    () =>
      new ShaderMaterial({
        uniforms: { uHead: { value: 0 }, uFade: { value: 1 } },
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        vertexShader: `
          attribute float aT; varying float vT;
          void main(){ vT=aT; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }
        `,
        fragmentShader: `
          precision highp float;
          uniform float uHead; uniform float uFade; varying float vT;
          void main(){
            float head = smoothstep(0.10, 0.0, abs(vT - uHead));
            float trail = step(vT, uHead) * (0.25 + 0.55*(1.0 - (uHead - vT)));
            float i = (head*2.6 + trail) * uFade;
            gl_FragColor = vec4(vec3(1.0, 0.72, 0.34) * i, i);
          }
        `,
      }),
    [],
  );

  useFrame((state) => {
    const age = state.clock.elapsedTime - birth;
    const head = Math.min(1, age / 0.9);
    mat.uniforms.uHead!.value = head;
    mat.uniforms.uFade!.value = age < 1 ? 1 : Math.max(0, 1 - (age - 1) / 1.1);
    if (age > 2.1) onDone();
  });

  return <lineSegments geometry={geo} material={mat} frustumCulled={false} />;
}

/**
 * Interactive in-scene hotspots for the demo beat. Clickable markers float on a
 * handful of carrier nodes (portalled above the DOM overlay so they stay
 * clickable). Selecting one fires a match beam to the nearest broker and pulses
 * the network. Markers fade in only while the demo section is active.
 */
export function Hotspots({ graph, portal }: {
  graph: RelayGraph;
  portal: RefObject<HTMLDivElement | null>;
}): React.JSX.Element {
  const active = useSyncExternalStore(subscribeSection, getActiveSection, () => 0);
  const visible = active === 3; // demo section index
  const [beams, setBeams] = useState<Array<{ id: number; from: Vector3; to: Vector3; birth: number }>>([]);
  const seqRef = useRef(0);

  // Precompute each hotspot's nearest broker target.
  const targets = useMemo(() => {
    return graph.hotspots.map((idx) => {
      const src = graph.nodes[idx]!;
      let best = -1;
      let bestD = Infinity;
      graph.nodes.forEach((n, j) => {
        if (n.kind !== 'broker') return;
        const d = src.pos.distanceTo(n.pos);
        if (d < bestD) { bestD = d; best = j; }
      });
      return best;
    });
  }, [graph]);

  const fire = (hotspotI: number, sceneT: number): void => {
    const nodeIdx = graph.hotspots[hotspotI]!;
    const targetIdx = targets[hotspotI]!;
    if (targetIdx < 0) return;
    const from = graph.nodes[nodeIdx]!.pos;
    const to = graph.nodes[targetIdx]!.pos;
    triggerMatch(nodeIdx, sceneT);
    const id = seqRef.current++;
    setBeams((b) => [...b, { id, from, to, birth: sceneT }]);
  };

  // We need the scene clock when firing; grab it via a frame-updated ref.
  const clockRef = useMemo(() => ({ t: 0 }), []);
  useFrame((state) => { clockRef.t = state.clock.elapsedTime; });

  return (
    <group>
      {graph.hotspots.map((idx, i) => {
        const n = graph.nodes[idx]!;
        return (
          <Html
            key={idx}
            position={[n.pos.x, n.pos.y + 0.25, n.pos.z]}
            portal={portal as RefObject<HTMLElement>}
            center
            style={{
              pointerEvents: visible ? 'auto' : 'none',
              opacity: visible ? 1 : 0,
              transition: 'opacity 0.5s ease',
            }}
            zIndexRange={[40, 0]}
          >
            <button
              type="button"
              className="hotspot"
              aria-label={`Match carrier ${i + 1}`}
              onClick={() => fire(i, clockRef.t)}
            >
              <span className="hotspot-ring" />
              <span className="hotspot-dot" />
            </button>
          </Html>
        );
      })}
      {beams.map((b) => (
        <MatchBeam
          key={b.id}
          from={b.from}
          to={b.to}
          birth={b.birth}
          onDone={() => setBeams((prev) => prev.filter((x) => x.id !== b.id))}
        />
      ))}
    </group>
  );
}
