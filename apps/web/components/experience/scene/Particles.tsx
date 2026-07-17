'use client';

import { useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import { AdditiveBlending, BufferAttribute, BufferGeometry, ShaderMaterial } from 'three';
import { mulberry32, rand } from '../lib/prng';
import { view } from '../lib/store';
import type { Quality } from '../lib/store';

/**
 * Atmospheric dust motes. All motion happens in the vertex shader from a per-
 * particle seed, so a thousand-plus points cost one draw call and no per-frame
 * CPU work — we only push the clock uniform. Soft round sprites via gl_PointCoord.
 */
export function Particles({ quality }: { quality: Quality }): React.JSX.Element {
  const count = quality === 'high' ? 1400 : 500;

  const geo = useMemo(() => {
    const rng = mulberry32(99);
    const pos = new Float32Array(count * 3);
    const seed = new Float32Array(count);
    const size = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      pos[i * 3] = rand(rng, -20, 20);
      pos[i * 3 + 1] = rand(rng, -4, 20);
      pos[i * 3 + 2] = rand(rng, -26, 8);
      seed[i] = rng();
      size[i] = rand(rng, 1, 3);
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(pos, 3));
    g.setAttribute('aSeed', new BufferAttribute(seed, 1));
    g.setAttribute('aSize', new BufferAttribute(size, 1));
    return g;
  }, [count]);

  const mat = useMemo(
    () =>
      new ShaderMaterial({
        uniforms: { uTime: { value: 0 }, uPix: { value: 150 } },
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        vertexShader: /* glsl */ `
          attribute float aSeed; attribute float aSize;
          uniform float uTime; uniform float uPix;
          varying float vA;
          void main() {
            vec3 p = position;
            p.y = mod(p.y + uTime * 0.16 + aSeed * 12.0 + 4.0, 24.0) - 4.0;
            p.x += sin(uTime * 0.08 + aSeed * 6.28) * 0.5;
            vec4 mv = modelViewMatrix * vec4(p, 1.0);
            gl_Position = projectionMatrix * mv;
            gl_PointSize = clamp(aSize * uPix / max(-mv.z, 0.5), 1.0, 48.0);
            vA = 0.35 + 0.65 * (0.5 + 0.5 * sin(uTime * 0.5 + aSeed * 6.28));
          }
        `,
        fragmentShader: /* glsl */ `
          precision highp float;
          varying float vA;
          void main() {
            float d = length(gl_PointCoord - 0.5);
            float a = smoothstep(0.5, 0.0, d);
            gl_FragColor = vec4(vec3(0.56, 0.72, 1.0), a * vA * 0.42);
          }
        `,
      }),
    [],
  );

  useFrame((state) => {
    if (!view.visible || view.reduced) return;
    mat.uniforms.uTime!.value = state.clock.elapsedTime;
  });

  return <points geometry={geo} material={mat} frustumCulled={false} />;
}
