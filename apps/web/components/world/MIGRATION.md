# Whole-app cinematic migration

Turning the RelayGrid console into one continuous WebGL world **without changing
any page logic, routing, forms, or API flows.**

## The key leverage

The console is 100% **class-name driven** (`app/globals.css`, no Tailwind, no
per-page CSS). Every page = server component → `ui.tsx` primitives + raw `.btn`
/ `.card` / `.table-wrap` classes + one `'use client'` action island. So:

- **Reskinning `globals.css` tokens + surfaces reskins all ~24 routes at once.**
- **One persistent `<Canvas>` in the root layout** sits behind everything and
  never unmounts across navigation (App Router keeps the root layout mounted).
- No markup, handlers, `callApi`, guards, or nav change.

## Architecture (maps to the requested structure)

| Requested piece | This repo |
|---|---|
| GlobalAppShell | `world/GlobalAppShell.tsx` (client, in root layout) |
| PersistentWebGLCanvas | `world/GlobalCanvas.tsx` (dynamic ssr:false) |
| SceneController / PageSceneRegistry | `world/scenes.ts` + `SceneController` in canvas |
| CameraController | `CameraRig` in `world/AmbientScene.tsx` |
| EnvironmentController / LightingSystem / ParticleSystem | `world/AmbientScene.tsx` |
| Post-processing | reuses `experience/scene/Effects.tsx` |
| RouteTransitionController / AnimatedPageLayout | `world/RouteTransition.tsx` (in `(app)` layout) |
| MotionProvider / ReducedMotionProvider / PerformanceManager | `world/GlobalAppShell.tsx` + `world/store.ts` |
| Fallback / device detection | reuses `experience/lib/device.ts` |

## Scene-per-area

`scenes.ts` maps each route prefix to a camera vantage + accent + fog + intensity
in the *same* world (broker=blue, carrier=teal, ops=amber, compliance=cool,
admin=violet, auth=calm). Navigating lerps the camera between vantages → "moving
through areas of one environment." Data-dense pages get low intensity so motion
never competes with content. `/experience` keeps its own dedicated immersive
canvas (marketing), so the global ambient canvas is suppressed there.

## Order of work

1. `world/*` foundation (this) 2. `globals.css` → cinematic dark design system
3. Mount shell in root layout 4. Route transitions in `(app)` layout
5. Reskin sidebar/topbar/login chrome 6. Verify build + typecheck + all flows.

## Preserved verbatim

Routing, `middleware`, `pageSession`/`canDo` guards, `nav.ts` RBAC, BFF proxy
(`/api/rg`, `/api/session`), every action island's `callApi` + `router.refresh`,
all `ui.tsx` primitives and their class contract. Dark theme is committed (was
light+dark); all tone/contrast pairs kept for AA.
