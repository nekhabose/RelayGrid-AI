'use client';

import { useEffect, useRef } from 'react';

/**
 * RelayGridCanvas — an interactive, animated WebGL backdrop for the login
 * surface. It renders a receding "relay grid" (a data-plane flowing toward the
 * viewer) with glowing pulses travelling the lines, softly pulsing nodes at the
 * intersections, a cursor spotlight, and expanding ripples on click.
 *
 * Deliberately dependency-free (raw WebGL, no three.js) to match the console's
 * low-dependency ethos. It is purely decorative: `aria-hidden`, `pointer-events:
 * none`, theme-aware (light/dark), honours `prefers-reduced-motion`, pauses when
 * the tab is hidden, recovers from GPU context loss, and no-ops (leaving the CSS
 * gradient behind) when WebGL is unavailable.
 */

const VERT_SRC = `
attribute vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }
`;

const FRAG_SRC = `
precision highp float;

uniform vec2  u_res;      // canvas size in device pixels
uniform float u_time;     // seconds
uniform vec2  u_mouse;    // pointer, device pixels (y up)
uniform vec2  u_click;    // last click, device pixels (y up)
uniform float u_clickT;   // time of last click
uniform float u_theme;    // 1.0 = dark, 0.0 = light
uniform float u_reduced;  // 1.0 = reduced motion

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 345.45));
  p += dot(p, p + 34.345);
  return fract(p.x * p.y);
}

// Distance to the nearest integer grid line, per axis.
vec2 gridDist(vec2 g) { return abs(fract(g + 0.5) - 0.5); }

void main() {
  vec2 frag = gl_FragCoord.xy;
  vec2 uv = (frag - 0.5 * u_res) / u_res.y;   // centred, aspect-correct, y up
  float t = u_time;

  // ---- palette -------------------------------------------------------------
  vec3 brand     = vec3(0.121, 0.372, 0.839); // #1f5fd6
  vec3 brandLite = vec3(0.298, 0.553, 1.000); // #4c8dff
  vec3 accent    = vec3(0.478, 0.780, 1.000); // cool cyan-blue highlight

  // Background gradient, mixed between dark and light themes.
  vec3 bgDark = mix(vec3(0.031, 0.055, 0.086), vec3(0.055, 0.086, 0.145), uv.y * 0.5 + 0.5);
  vec3 bgLite = mix(vec3(0.878, 0.905, 0.945), vec3(0.945, 0.960, 0.984), uv.y * 0.5 + 0.5);
  vec3 col = mix(bgLite, bgDark, u_theme);

  // ---- receding relay grid (a floor plane) --------------------------------
  float horizon = 0.16;
  vec3  ro = vec3(0.0, 1.0, 0.0);                       // camera height
  vec3  rd = normalize(vec3(uv.x, uv.y - horizon, -1.0));

  if (rd.y < -0.001) {
    float hit = -ro.y / rd.y;                           // distance to y=0 plane
    vec3  p   = ro + hit * rd;
    vec2  g   = vec2(p.x, p.z);
    g.y += t * 1.4;                                     // flow toward viewer

    vec2  d  = gridDist(g);
    float lw = 0.015 + hit * 0.004;                     // line half-width (world)
    float lineX = smoothstep(lw, 0.0, d.x);             // lines running in z
    float lineZ = smoothstep(lw, 0.0, d.y);             // lines running in x
    float grid  = max(lineX, lineZ);

    float fog = exp(-hit * 0.055);                      // fade into the distance

    // Pulses of light travelling the z-lines toward the camera.
    float flow  = fract(g.y * 0.25 - t * 0.45);
    float pulse = lineX * smoothstep(0.0, 0.06, flow) * smoothstep(0.22, 0.06, flow);

    // Nodes glowing at the grid intersections, each on its own phase.
    vec2  cell = floor(g + 0.5);
    vec2  nd   = fract(g + 0.5) - 0.5;
    float phase = hash(cell) * 6.2831;
    float node  = smoothstep(0.14, 0.0, length(nd));
    node *= 0.35 + 0.65 * (0.5 + 0.5 * sin(t * 1.6 + phase));

    vec3 gridCol = mix(brand, brandLite, 0.35);
    col = mix(col, gridCol, grid * fog * 0.85);
    col += brandLite * pulse * fog * 1.6;
    col += accent * node * fog * 1.1;

    // A soft spotlight cast onto the floor beneath the cursor.
    vec2  m  = (u_mouse - 0.5 * u_res) / u_res.y;
    vec3  mrd = normalize(vec3(m.x, m.y - horizon, -1.0));
    if (mrd.y < -0.001) {
      vec3 mp = ro + (-ro.y / mrd.y) * mrd;
      float ms = smoothstep(2.2, 0.0, length(g - vec2(mp.x, mp.z + t * 1.4)));
      col += accent * ms * ms * fog * 0.5;
    }
  }

  // ---- sky glints above the horizon ---------------------------------------
  if (uv.y >= horizon) {
    vec2  s = uv * vec2(6.0, 6.0) + vec2(t * 0.05, 0.0);
    vec2  sc = floor(s);
    float twinkle = hash(sc);
    if (twinkle > 0.86) {
      float g = smoothstep(0.35, 0.0, length(fract(s) - 0.5));
      col += accent * g * (0.4 + 0.6 * sin(t * 2.0 + twinkle * 30.0)) * 0.5
             * smoothstep(horizon, 0.7, uv.y);
    }
  }

  // ---- cursor bloom (screen space) ----------------------------------------
  vec2  mm = (u_mouse - 0.5 * u_res) / u_res.y;
  float bloom = smoothstep(0.55, 0.0, length(uv - mm));
  col += brandLite * bloom * 0.14;

  // ---- click ripple --------------------------------------------------------
  float age = t - u_clickT;
  if (age >= 0.0 && age < 2.2) {
    vec2  c = (u_click - 0.5 * u_res) / u_res.y;
    float r = age * 1.15;
    float ring = smoothstep(0.05, 0.0, abs(length(uv - c) - r));
    col += accent * ring * exp(-age * 1.6) * 1.2;
  }

  // ---- vignette to focus the centred sign-in card -------------------------
  float vig = smoothstep(1.25, 0.25, length(uv));
  col *= mix(0.82, 1.0, vig);

  // Subtle dithering to avoid banding in the gradients.
  float dither = (hash(frag) - 0.5) / 255.0;
  col += dither;

  gl_FragColor = vec4(col, 1.0);
}
`;

function compile(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    // eslint-disable-next-line no-console
    console.warn('RelayGridCanvas: shader compile failed', gl.getShaderInfoLog(sh));
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

export function RelayGridCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const gl = (canvas.getContext('webgl', { antialias: true, alpha: false, premultipliedAlpha: false }) ||
      canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
    if (!gl) return; // graceful fallback: CSS gradient remains visible

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const darkTheme = window.matchMedia('(prefers-color-scheme: dark)');

    let program: WebGLProgram | null = null;
    let buffer: WebGLBuffer | null = null;
    let raf = 0;
    let start = performance.now();
    let running = true;

    // Pointer / click state, kept in device pixels with y pointing up.
    const mouse = { x: 0, y: 0 };
    const click = { x: 0, y: 0, t: -10 };

    type UniformName = 'u_res' | 'u_time' | 'u_mouse' | 'u_click' | 'u_clickT' | 'u_theme' | 'u_reduced';
    const uniforms = {} as Record<UniformName, WebGLUniformLocation | null>;

    function buildProgram(): boolean {
      const vs = compile(gl!, gl!.VERTEX_SHADER, VERT_SRC);
      const fs = compile(gl!, gl!.FRAGMENT_SHADER, FRAG_SRC);
      if (!vs || !fs) return false;
      const prog = gl!.createProgram();
      if (!prog) return false;
      gl!.attachShader(prog, vs);
      gl!.attachShader(prog, fs);
      gl!.linkProgram(prog);
      gl!.deleteShader(vs);
      gl!.deleteShader(fs);
      if (!gl!.getProgramParameter(prog, gl!.LINK_STATUS)) {
        // eslint-disable-next-line no-console
        console.warn('RelayGridCanvas: program link failed', gl!.getProgramInfoLog(prog));
        return false;
      }
      program = prog;

      buffer = gl!.createBuffer();
      gl!.bindBuffer(gl!.ARRAY_BUFFER, buffer);
      // A single fullscreen triangle.
      gl!.bufferData(gl!.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl!.STATIC_DRAW);
      const loc = gl!.getAttribLocation(program, 'a_pos');
      gl!.enableVertexAttribArray(loc);
      gl!.vertexAttribPointer(loc, 2, gl!.FLOAT, false, 0, 0);

      const names: UniformName[] = ['u_res', 'u_time', 'u_mouse', 'u_click', 'u_clickT', 'u_theme', 'u_reduced'];
      for (const name of names) {
        uniforms[name] = gl!.getUniformLocation(program, name);
      }
      return true;
    }

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.floor(canvas!.clientWidth * dpr);
      const h = Math.floor(canvas!.clientHeight * dpr);
      if (canvas!.width !== w || canvas!.height !== h) {
        canvas!.width = w;
        canvas!.height = h;
      }
      gl!.viewport(0, 0, canvas!.width, canvas!.height);
      // Centre the pointer initially / keep it valid after resize.
      if (mouse.x === 0 && mouse.y === 0) {
        mouse.x = canvas!.width * 0.5;
        mouse.y = canvas!.height * 0.62;
      }
    }

    function render(now: number) {
      if (!running || !program) return;
      const reduce = reducedMotion.matches;
      // With reduced motion we freeze time to a pleasant static frame.
      const time = reduce ? 6.0 : (now - start) / 1000;

      gl!.useProgram(program);
      gl!.uniform2f(uniforms.u_res, canvas!.width, canvas!.height);
      gl!.uniform1f(uniforms.u_time, time);
      gl!.uniform2f(uniforms.u_mouse, mouse.x, mouse.y);
      gl!.uniform2f(uniforms.u_click, click.x, click.y);
      gl!.uniform1f(uniforms.u_clickT, reduce ? -10 : click.t);
      gl!.uniform1f(uniforms.u_theme, darkTheme.matches ? 1 : 0);
      gl!.uniform1f(uniforms.u_reduced, reduce ? 1 : 0);
      gl!.drawArrays(gl!.TRIANGLES, 0, 3);

      if (reduce) return; // one static frame is enough
      raf = requestAnimationFrame(render);
    }

    function loop() {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(render);
    }

    // ---- events -------------------------------------------------------------
    const toDevice = (clientX: number, clientY: number) => {
      const rect = canvas!.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const x = (clientX - rect.left) * dpr;
      const y = (rect.height - (clientY - rect.top)) * dpr; // flip: y up
      return { x, y };
    };

    const onMove = (e: PointerEvent) => {
      const p = toDevice(e.clientX, e.clientY);
      mouse.x = p.x;
      mouse.y = p.y;
    };
    const onDown = (e: PointerEvent) => {
      const p = toDevice(e.clientX, e.clientY);
      click.x = p.x;
      click.y = p.y;
      click.t = (performance.now() - start) / 1000;
    };

    const onResize = () => resize();
    const onVisibility = () => {
      running = !document.hidden;
      if (running) {
        // Rebase the clock so the animation resumes smoothly, not with a jump.
        start = performance.now();
        loop();
      } else {
        cancelAnimationFrame(raf);
      }
    };
    const onContextLost = (e: Event) => {
      e.preventDefault();
      cancelAnimationFrame(raf);
      program = null;
    };
    const onContextRestored = () => {
      if (buildProgram()) {
        resize();
        loop();
      }
    };
    const onMotionChange = () => loop();

    canvas.addEventListener('webglcontextlost', onContextLost as EventListener);
    canvas.addEventListener('webglcontextrestored', onContextRestored as EventListener);
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerdown', onDown, { passive: true });
    window.addEventListener('resize', onResize);
    document.addEventListener('visibilitychange', onVisibility);
    reducedMotion.addEventListener?.('change', onMotionChange);

    if (buildProgram()) {
      resize();
      loop();
    }

    return () => {
      running = false;
      cancelAnimationFrame(raf);
      canvas.removeEventListener('webglcontextlost', onContextLost as EventListener);
      canvas.removeEventListener('webglcontextrestored', onContextRestored as EventListener);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisibility);
      reducedMotion.removeEventListener?.('change', onMotionChange);
      if (buffer) gl.deleteBuffer(buffer);
      if (program) gl.deleteProgram(program);
    };
  }, []);

  return <canvas ref={canvasRef} className="relaygrid-canvas" aria-hidden="true" />;
}
