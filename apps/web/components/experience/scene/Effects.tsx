'use client';

import {
  EffectComposer,
  Bloom,
  Vignette,
  Noise,
  SMAA,
  ToneMapping,
} from '@react-three/postprocessing';
import { BlendFunction, ToneMappingMode } from 'postprocessing';
import type { Quality } from '../lib/store';

/**
 * The cinematic post pipeline. Bloom does the heavy lifting — turning every
 * emissive surface (core heart, node glow, travelling pulses) into real light.
 * A single ACES tone-mapping pass at the end grades the HDR result filmically
 * (the renderer's own tone mapping is disabled in `Scene`, so this is the one
 * and only map — no double-grading). The high tier adds SMAA + a whisper of
 * film grain; the low tier keeps only bloom + vignette + tone map to stay cheap.
 */
export function Effects({ quality }: { quality: Quality }): React.JSX.Element {
  if (quality === 'low') {
    return (
      <EffectComposer multisampling={0}>
        <Bloom intensity={0.85} luminanceThreshold={0.35} luminanceSmoothing={0.4} mipmapBlur />
        <Vignette eskil={false} offset={0.28} darkness={0.82} />
        <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
      </EffectComposer>
    );
  }
  return (
    <EffectComposer multisampling={0}>
      <SMAA />
      <Bloom intensity={1.1} luminanceThreshold={0.28} luminanceSmoothing={0.45} mipmapBlur />
      <Noise premultiply blendFunction={BlendFunction.OVERLAY} opacity={0.14} />
      <Vignette eskil={false} offset={0.26} darkness={0.9} />
      <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
    </EffectComposer>
  );
}
