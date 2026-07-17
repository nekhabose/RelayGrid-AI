'use client';

import { Suspense, useEffect, useMemo, type RefObject } from 'react';
import { Canvas, useThree } from '@react-three/fiber';
import { NoToneMapping, Color } from 'three';
import { buildNetwork } from '../lib/network';
import { dprCeiling } from '../lib/device';
import type { Quality } from '../lib/store';
import { CameraRig } from './CameraRig';
import { SceneEnvironment } from './SceneEnvironment';
import { RelayCore } from './RelayCore';
import { RelayNetwork } from './RelayNetwork';
import { Particles } from './Particles';
import { Hotspots } from './Hotspots';
import { Effects } from './Effects';

const FOG_COLOR = '#05070d';

/** Pauses the render loop when the tab is hidden (battery / heat friendly). */
function VisibilityGate(): null {
  const setFrameloop = useThree((s) => s.setFrameloop);
  useEffect(() => {
    const onVis = (): void =>
      setFrameloop(document.visibilityState === 'visible' ? 'always' : 'never');
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [setFrameloop]);
  return null;
}

export interface SceneProps {
  quality: Quality;
  onReady: () => void;
  hotspotPortal: RefObject<HTMLDivElement | null>;
}

export default function Scene({ quality, onReady, hotspotPortal }: SceneProps): React.JSX.Element {
  const graph = useMemo(() => buildNetwork(), []);
  const dpr = dprCeiling(quality);

  return (
    <Canvas
      className="rg-canvas"
      dpr={dpr}
      shadows={quality === 'high'}
      gl={{ antialias: false, alpha: false, powerPreference: 'high-performance', stencil: false }}
      camera={{ position: [0, 3.2, 15], fov: 42, near: 0.1, far: 120 }}
      onCreated={({ gl, scene }) => {
        // Tone mapping is handled by the ToneMapping post effect (single pass).
        gl.toneMapping = NoToneMapping;
        scene.background = new Color(FOG_COLOR);
        // Next frame → let the first paint land, then reveal.
        requestAnimationFrame(() => requestAnimationFrame(onReady));
      }}
    >
      <fogExp2 attach="fog" args={[FOG_COLOR, 0.032]} />
      <VisibilityGate />
      <CameraRig />
      <Suspense fallback={null}>
        <SceneEnvironment quality={quality} />
        <RelayCore />
        <RelayNetwork graph={graph} />
        <Particles quality={quality} />
        <Hotspots graph={graph} portal={hotspotPortal} />
      </Suspense>
      <Effects quality={quality} />
    </Canvas>
  );
}
