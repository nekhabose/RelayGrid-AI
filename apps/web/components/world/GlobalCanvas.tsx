'use client';

import { Suspense, useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { Canvas, useThree } from '@react-three/fiber';
import { NoToneMapping, Color } from 'three';
import { dprCeiling } from '../experience/lib/device';
import type { Quality } from '../experience/lib/store';
import { AmbientScene } from './AmbientScene';
import { world } from './store';
import { sceneForPath } from './scenes';

const BG = '#05070d';

/** Idle the render loop when the tab is hidden. */
function VisibilityGate(): null {
  const setFrameloop = useThree((s) => s.setFrameloop);
  useEffect(() => {
    const onVis = (): void => {
      world.visible = document.visibilityState === 'visible';
      setFrameloop(world.visible ? 'always' : 'never');
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [setFrameloop]);
  return null;
}

/**
 * The one persistent canvas behind the whole console. Mounted once by
 * `GlobalAppShell` (via a dynamic ssr:false import) and never unmounted across
 * navigation. It watches the pathname and points the ambient world's lerp
 * target at the active area's scene — the scene graph itself never re-renders.
 */
export function GlobalCanvas({ quality }: { quality: Quality }): React.JSX.Element {
  const pathname = usePathname();

  // Route → scene target. Cheap object swap; the rig eases toward it per-frame.
  useEffect(() => {
    world.target = sceneForPath(pathname);
  }, [pathname]);

  return (
    <Canvas
      className="world-canvas-el"
      dpr={dprCeiling(quality)}
      gl={{ antialias: false, alpha: false, powerPreference: 'high-performance', stencil: false }}
      camera={{ position: [0, 2.6, 10], fov: 45, near: 0.1, far: 120 }}
      onCreated={({ gl, scene }) => {
        gl.toneMapping = NoToneMapping; // ToneMapping effect owns grading
        scene.background = new Color(BG);
      }}
    >
      <VisibilityGate />
      <Suspense fallback={null}>
        <AmbientScene quality={quality} />
      </Suspense>
    </Canvas>
  );
}
