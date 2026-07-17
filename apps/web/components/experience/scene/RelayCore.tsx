'use client';

import { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { MathUtils } from 'three';
import type { Group, Mesh, MeshStandardMaterial } from 'three';
import { view } from '../lib/store';

/**
 * The hero object — the "relay core". A faceted metal icosahedron wrapped in a
 * wireframe cage, with a hot emissive heart and two orbiting rings. It rotates
 * slowly, tilts toward the cursor, and breathes (emissive pulse). Bloom in the
 * post pipeline turns the emissive surfaces into real glow. Realistic PBR metal
 * material rather than a flat "gamey" look.
 */
export function RelayCore(): React.JSX.Element {
  const group = useRef<Group>(null);
  const shell = useRef<Group>(null);
  const heartMat = useRef<MeshStandardMaterial>(null);
  const heart = useRef<Mesh>(null);
  const ringA = useRef<Group>(null);
  const ringB = useRef<Group>(null);

  useFrame((state, delta) => {
    if (!view.visible) return;
    const d = Math.min(delta, 0.05);
    const t = state.clock.elapsedTime;

    if (group.current) {
      // Gentle vertical hover.
      group.current.position.y = 2.2 + (view.reduced ? 0 : Math.sin(t * 0.6) * 0.12);
    }
    if (shell.current) {
      if (!view.reduced) {
        shell.current.rotation.y += d * 0.18;
        // Tilt toward the pointer.
        shell.current.rotation.x = MathUtils.damp(shell.current.rotation.x, view.pointerY * 0.3, 4, d);
        shell.current.rotation.z = MathUtils.damp(shell.current.rotation.z, -view.pointerX * 0.3, 4, d);
      }
    }
    if (heartMat.current) {
      const pulse = 2.4 + (view.reduced ? 0 : Math.sin(t * 1.8) * 1.1 + Math.sin(t * 4.3) * 0.4);
      heartMat.current.emissiveIntensity = pulse;
    }
    if (heart.current) {
      const s = 1 + (view.reduced ? 0 : Math.sin(t * 1.8) * 0.06);
      heart.current.scale.setScalar(s);
    }
    if (ringA.current && !view.reduced) ringA.current.rotation.z += d * 0.5;
    if (ringB.current && !view.reduced) ringB.current.rotation.x += d * 0.38;
  });

  return (
    <group ref={group} position={[0, 2.2, -6]}>
      <group ref={shell}>
        {/* Faceted metal shell */}
        <mesh castShadow>
          <icosahedronGeometry args={[1.15, 1]} />
          <meshStandardMaterial
            color="#0e1b33"
            metalness={0.95}
            roughness={0.24}
            emissive="#1f5fd6"
            emissiveIntensity={0.35}
            flatShading
          />
        </mesh>
        {/* Wireframe cage */}
        <mesh scale={1.28}>
          <icosahedronGeometry args={[1.15, 1]} />
          <meshBasicMaterial color="#4c8dff" wireframe transparent opacity={0.35} />
        </mesh>
        {/* Emissive heart */}
        <mesh ref={heart}>
          <icosahedronGeometry args={[0.52, 2]} />
          <meshStandardMaterial
            ref={heartMat}
            color="#ffb454"
            emissive="#ff9d3c"
            emissiveIntensity={2.4}
            toneMapped={false}
          />
        </mesh>
      </group>

      {/* Orbiting rings */}
      <group ref={ringA} rotation={[Math.PI / 2.4, 0, 0]}>
        <mesh>
          <torusGeometry args={[2.05, 0.012, 8, 128]} />
          <meshBasicMaterial color="#4c8dff" transparent opacity={0.55} toneMapped={false} />
        </mesh>
      </group>
      <group ref={ringB} rotation={[0, Math.PI / 3, Math.PI / 5]}>
        <mesh>
          <torusGeometry args={[2.45, 0.008, 8, 128]} />
          <meshBasicMaterial color="#7aa8ff" transparent opacity={0.35} toneMapped={false} />
        </mesh>
      </group>
    </group>
  );
}
