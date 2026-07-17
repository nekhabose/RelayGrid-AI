'use client';

import { useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { Grid } from '@react-three/drei';
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  MathUtils,
  ShaderMaterial,
  Vector3,
} from 'three';
import type { FogExp2, Group, Mesh, MeshStandardMaterial, PointLight } from 'three';
import { mulberry32, rand } from '../experience/lib/prng';
import { Effects } from '../experience/scene/Effects';
import { world } from './store';
import type { Quality } from '../experience/lib/store';

/**
 * The global ambient world that lives behind every console surface — the same
 * relay grid as the marketing scene, but calm and route-driven instead of
 * scroll-driven. Camera, accent colour and fog ease toward the active page's
 * `SceneConfig` (see scenes.ts) so moving between sections feels like moving
 * through one environment. All per-frame work reads the render-free `world`
 * store, so route changes never re-render the scene graph.
 */

/* --- drifting dust motes (motion entirely in the vertex shader) ------------ */
function AmbientParticles({ quality }: { quality: Quality }): React.JSX.Element {
  const count = quality === 'high' ? 900 : 340;
  const geo = useMemo(() => {
    const rng = mulberry32(7);
    const pos = new Float32Array(count * 3);
    const seed = new Float32Array(count);
    const size = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      pos[i * 3] = rand(rng, -22, 22);
      pos[i * 3 + 1] = rand(rng, -4, 18);
      pos[i * 3 + 2] = rand(rng, -26, 8);
      seed[i] = rng();
      size[i] = rand(rng, 1, 2.6);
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
        uniforms: { uTime: { value: 0 }, uPix: { value: 150 }, uColor: { value: new Color('#6d8fca') } },
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        vertexShader: `
          attribute float aSeed; attribute float aSize;
          uniform float uTime; uniform float uPix; varying float vA;
          void main(){
            vec3 p = position;
            p.y = mod(p.y + uTime*0.12 + aSeed*12.0 + 4.0, 22.0) - 4.0;
            p.x += sin(uTime*0.06 + aSeed*6.28)*0.4;
            vec4 mv = modelViewMatrix*vec4(p,1.0);
            gl_Position = projectionMatrix*mv;
            gl_PointSize = clamp(aSize*uPix/max(-mv.z,0.5), 1.0, 40.0);
            vA = 0.3 + 0.7*(0.5+0.5*sin(uTime*0.4 + aSeed*6.28));
          }
        `,
        fragmentShader: `
          precision highp float; uniform vec3 uColor; varying float vA;
          void main(){
            float d = length(gl_PointCoord-0.5);
            float a = smoothstep(0.5,0.0,d);
            gl_FragColor = vec4(uColor, a*vA*0.4);
          }
        `,
      }),
    [],
  );

  useFrame((state) => {
    if (!world.visible || world.reduced) return;
    mat.uniforms.uTime!.value = state.clock.elapsedTime;
  });

  return <points geometry={geo} material={mat} frustumCulled={false} />;
}

/* --- distant relay core (slow, subtle; accent lerps per route) ------------- */
function AmbientCore(): React.JSX.Element {
  const group = useRef<Group>(null);
  const shell = useRef<Group>(null);
  const heartMat = useRef<MeshStandardMaterial>(null);

  useFrame((state, delta) => {
    if (!world.visible) return;
    const d = Math.min(delta, 0.05);
    const t = state.clock.elapsedTime;
    if (group.current) group.current.position.y = 1.4 + (world.reduced ? 0 : Math.sin(t * 0.4) * 0.1);
    if (shell.current && !world.reduced) shell.current.rotation.y += d * 0.1;
    if (heartMat.current) heartMat.current.emissiveIntensity = 1.6 + (world.reduced ? 0 : Math.sin(t * 1.2) * 0.5);
  });

  return (
    <group ref={group} position={[0, 1.4, -6]}>
      <group ref={shell}>
        <mesh>
          <icosahedronGeometry args={[0.9, 1]} />
          <meshStandardMaterial color="#0e1b33" metalness={0.9} roughness={0.3} flatShading />
        </mesh>
        <mesh scale={1.3}>
          <icosahedronGeometry args={[0.9, 1]} />
          <meshBasicMaterial color="#4c8dff" wireframe transparent opacity={0.22} toneMapped={false} />
        </mesh>
        <mesh>
          <icosahedronGeometry args={[0.4, 2]} />
          <meshStandardMaterial ref={heartMat} color="#4c8dff" emissive="#4c8dff" emissiveIntensity={1.6} toneMapped={false} />
        </mesh>
      </group>
    </group>
  );
}

/* --- camera + atmosphere, both eased toward the route's SceneConfig -------- */
function AmbientRig({ keyLight }: { keyLight: React.RefObject<PointLight | null> }): null {
  const { camera, scene } = useThree();
  const look = useRef(new Vector3(0, 1.4, -6));
  const eye = useRef(new Vector3(0, 2.6, 10));
  const accent = useRef(new Color('#4c8dff'));

  useFrame((_, delta) => {
    if (!world.visible) return;
    const d = Math.min(delta, 0.05);
    const tgt = world.target;
    const lambda = world.reduced ? 6 : 2.4; // slow, cinematic route glide

    eye.current.x = MathUtils.damp(eye.current.x, tgt.eye[0], lambda, d);
    eye.current.y = MathUtils.damp(eye.current.y, tgt.eye[1], lambda, d);
    eye.current.z = MathUtils.damp(eye.current.z, tgt.eye[2], lambda, d);
    look.current.x = MathUtils.damp(look.current.x, tgt.look[0], lambda, d);
    look.current.y = MathUtils.damp(look.current.y, tgt.look[1], lambda, d);
    look.current.z = MathUtils.damp(look.current.z, tgt.look[2], lambda, d);

    camera.position.set(
      eye.current.x + (world.reduced ? 0 : world.pointerX * 0.5),
      eye.current.y + (world.reduced ? 0 : world.pointerY * 0.3),
      eye.current.z,
    );
    camera.lookAt(look.current);

    // Ease accent colour → key light + fog density (no React re-render).
    const target = new Color(tgt.accent);
    accent.current.lerp(target, 1 - Math.pow(0.001, d));
    if (keyLight.current) keyLight.current.color.copy(accent.current);
    const fog = scene.fog as FogExp2 | null;
    if (fog && 'density' in fog) fog.density = MathUtils.damp(fog.density, tgt.fog, 2, d);
  });
  return null;
}

export function AmbientScene({ quality }: { quality: Quality }): React.JSX.Element {
  const keyLight = useRef<PointLight>(null);
  return (
    <>
      <fogExp2 attach="fog" args={['#05070d', 0.05]} />
      <ambientLight intensity={0.28} color="#24365c" />
      <hemisphereLight args={['#33507f', '#04060b', 0.4]} />
      <pointLight ref={keyLight} position={[0, 3, -6]} intensity={14} distance={20} color="#4c8dff" />
      <pointLight position={[-9, 2, -12]} intensity={5} distance={22} color="#1f3a72" />

      <Grid
        position={[0, -0.01, -6]}
        args={[60, 60]}
        infiniteGrid
        cellSize={0.8}
        cellThickness={0.5}
        cellColor="#12233d"
        sectionSize={4}
        sectionThickness={1}
        sectionColor="#22447e"
        fadeDistance={40}
        fadeStrength={6}
        fadeFrom={0}
      />

      <AmbientCore />
      <AmbientParticles quality={quality} />
      <AmbientRig keyLight={keyLight} />
      <Effects quality={quality} />
    </>
  );
}
