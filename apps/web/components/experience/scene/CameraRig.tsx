'use client';

import { useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { CatmullRomCurve3, Vector3, MathUtils } from 'three';
import { EYE_POINTS, LOOK_POINTS } from '../lib/sections';
import { view } from '../lib/store';

/**
 * Scroll-driven cinematic camera. The eye position and look-at target each ride
 * a Catmull-Rom curve through the seven section keyframes, so scrolling flies
 * the camera continuously through the network instead of cutting. On top of the
 * scroll path we add a slow idle bob and cursor parallax (both suppressed under
 * reduced-motion), then critically-damp toward the target every frame so it
 * stays smooth regardless of framerate.
 */
export function CameraRig(): null {
  const eyeCurve = useMemo(
    () => new CatmullRomCurve3(EYE_POINTS, false, 'catmullrom', 0.35),
    [],
  );
  const lookCurve = useMemo(
    () => new CatmullRomCurve3(LOOK_POINTS, false, 'catmullrom', 0.35),
    [],
  );
  const targetEye = useRef(new Vector3(0, 3.2, 15));
  const targetLook = useRef(new Vector3(0, 2.1, -6));
  const smoothLook = useRef(new Vector3(0, 2.1, -6));
  const { camera } = useThree();

  useFrame((state, delta) => {
    if (!view.visible) return;
    const d = Math.min(delta, 0.05);
    const t = MathUtils.clamp(view.scroll, 0, 1);
    const time = state.clock.elapsedTime;

    eyeCurve.getPoint(t, targetEye.current);
    lookCurve.getPoint(t, targetLook.current);

    if (!view.reduced) {
      targetEye.current.x += Math.sin(time * 0.24) * 0.14;
      targetEye.current.y += Math.cos(time * 0.19) * 0.09;
      // Cursor parallax: eye leans with the pointer, target leans a little less.
      targetEye.current.x += view.pointerX * 0.62;
      targetEye.current.y += view.pointerY * 0.34;
      targetLook.current.x += view.pointerX * 0.22;
      targetLook.current.y += view.pointerY * 0.1;
    }

    const lambda = view.reduced ? 7 : 3.4;
    camera.position.x = MathUtils.damp(camera.position.x, targetEye.current.x, lambda, d);
    camera.position.y = MathUtils.damp(camera.position.y, targetEye.current.y, lambda, d);
    camera.position.z = MathUtils.damp(camera.position.z, targetEye.current.z, lambda, d);

    smoothLook.current.x = MathUtils.damp(smoothLook.current.x, targetLook.current.x, lambda, d);
    smoothLook.current.y = MathUtils.damp(smoothLook.current.y, targetLook.current.y, lambda, d);
    smoothLook.current.z = MathUtils.damp(smoothLook.current.z, targetLook.current.z, lambda, d);
    camera.lookAt(smoothLook.current);
  });

  return null;
}
