'use client';

import { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Grid, MeshReflectorMaterial } from '@react-three/drei';
import type { PointLight } from 'three';
import { view } from '../lib/store';
import type { Quality } from '../lib/store';

/**
 * Atmosphere and staging: the receding relay-grid floor, a faint reflective
 * plate under the core (high tier only, for real reflections), the lighting rig,
 * and a flickering key light near the core. Fog is set on the scene by `Scene`.
 */
export function SceneEnvironment({ quality }: { quality: Quality }): React.JSX.Element {
  const flicker = useRef<PointLight>(null);

  useFrame((state) => {
    if (!view.visible || !flicker.current) return;
    const t = state.clock.elapsedTime;
    // Layered sines → an organic, non-repeating light flicker.
    const f = 0.82 + Math.sin(t * 7.3) * 0.05 + Math.sin(t * 13.7) * 0.03;
    flicker.current.intensity = view.reduced ? 16 : 16 * f;
  });

  return (
    <>
      <ambientLight intensity={0.32} color="#243a63" />
      <hemisphereLight args={['#3a5a9a', '#04060b', 0.45]} />
      <directionalLight
        position={[7, 10, 3]}
        intensity={1.3}
        color="#9dc0ff"
        castShadow={quality === 'high'}
        shadow-mapSize={[1024, 1024]}
        shadow-camera-far={40}
        shadow-camera-left={-16}
        shadow-camera-right={16}
        shadow-camera-top={16}
        shadow-camera-bottom={-16}
      />
      <pointLight ref={flicker} position={[0, 3.4, -6]} intensity={16} distance={16} color="#4c8dff" />
      <pointLight position={[-8, 2, -12]} intensity={6} distance={20} color="#1f3f80" />

      <Grid
        position={[0, 0, -6]}
        args={[60, 60]}
        infiniteGrid
        cellSize={0.7}
        cellThickness={0.6}
        cellColor="#13233d"
        sectionSize={3.5}
        sectionThickness={1.1}
        sectionColor="#2b5ec2"
        fadeDistance={42}
        fadeStrength={5}
        fadeFrom={0}
      />

      {quality === 'high' && (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.02, -6]} receiveShadow>
          <circleGeometry args={[16, 64]} />
          <MeshReflectorMaterial
            resolution={512}
            mixBlur={1}
            mixStrength={12}
            blur={[400, 100]}
            mirror={0.55}
            minDepthThreshold={0.4}
            maxDepthThreshold={1.2}
            depthScale={1.1}
            color="#05070d"
            metalness={0.75}
            roughness={0.9}
            transparent
            opacity={0.7}
          />
        </mesh>
      )}
    </>
  );
}
