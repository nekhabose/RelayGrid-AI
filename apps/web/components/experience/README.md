# RelayGrid — cinematic experience (`/experience`)

A full-screen, scroll-driven WebGL landing experience for RelayGrid AI. Public,
unauthenticated route (`app/(site)/experience`), decoupled from the authenticated
console shell. Built with **React Three Fiber + drei + postprocessing** for the
scene, **GSAP-class scroll choreography via Lenis + Framer Motion** for the DOM
story, and a fully procedural 3D scene (no external assets → instant, tiny).

## Creative concept

**"The Relay Grid — a living freight network at night."** A dark, filmic scene:
a receding neon grid floor, a hovering faceted **relay core** (the AI), and a
scattered network of glowing carrier/broker **nodes** wired by light beams with
travelling pulses (loads being matched). The camera flies through the network as
you scroll; selecting a node in the demo fires an amber **match beam** down the
lane. Controlled palette: deep navy base, blue brand, amber accent.

## Layer model

```
Experience.tsx ............ client root: capability probe + layer composition
├─ Scene (dynamic, ssr:false) ...... WebGL, lazily code-split (three/drei chunk)
│   ├─ CameraRig ........ scroll-driven Catmull-Rom camera + cursor parallax
│   ├─ SceneEnvironment . lights, flicker, receding grid, reflective plate
│   ├─ RelayCore ........ hero object (PBR metal, wireframe, emissive heart)
│   ├─ RelayNetwork ..... instanced nodes + connection lines (pulse shader)
│   ├─ Particles ........ atmospheric motes (all motion in the vertex shader)
│   ├─ Hotspots ......... interactive drei <Html> markers + match beams
│   └─ Effects .......... Bloom · SMAA · grain · vignette · ACES tone map
├─ Fallback ............. static CSS scene when WebGL is unavailable
├─ Nav / Overlay ....... DOM chrome + 7-beat scroll story (masked text reveals)
└─ Loader .............. cinematic boot sequence with determinate progress
```

- `lib/store.ts` — render-free `view` object (scroll, pointer, quality…) read
  inside `useFrame`; a tiny subscribe channel for the few DOM-reactive values.
- `lib/sections.ts` — the 7 camera keyframes **and** all copy in one place.
- `lib/network.ts` — deterministic node/edge/hotspot generation (seeded PRNG).

## Performance & accessibility

- **Lazy WebGL**: the three.js bundle is a dynamic `ssr:false` import — it only
  downloads after `detectQuality()`/`hasWebGL()` confirm the device can use it.
- **Quality tiers**: touch / low-core / small-viewport devices get the `low`
  tier — fewer particles, no reflections, capped DPR. Never forces the desktop
  scene onto phones.
- **Tab-idle**: the render loop is set to `never` when the tab is hidden.
- **Reduced motion**: freezes the camera drift, particles, core spin and pulses;
  content still reveals, just without continuous motion.
- **No-WebGL fallback**: a static CSS cinematic backdrop with the same story.
- **No layout shift / no blank frame**: the loader holds until the first painted
  frame, then lifts like a curtain (8s safety timeout as a backstop).

## Swapping the placeholder geometry for GLB assets

The scene is intentionally asset-free. To drop in a real model (e.g. a truck at a
hotspot), add a lazy, Draco-compressed GLTF component and render it inside
`Scene`'s `<Suspense>`:

```tsx
// scene/TruckModel.tsx
import { useGLTF } from '@react-three/drei';
useGLTF.preload('/models/truck-draco.glb');
export function TruckModel(props) {
  const { scene } = useGLTF('/models/truck-draco.glb'); // Draco auto-decoded
  return <primitive object={scene} {...props} />;
}
```

Keep textures ≤ 2K, meshes low-poly, and use `<Instances>`/`InstancedMesh` (as
`RelayNetwork` already does) for anything repeated. `useGLTF` suspends, so the
existing `<Suspense fallback={null}>` and loader already cover it.
