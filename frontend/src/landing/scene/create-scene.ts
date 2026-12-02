import {
  ACESFilmicToneMapping,
  AmbientLight,
  CanvasTexture,
  Color,
  DirectionalLight,
  LinearFilter,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Scene,
  ShaderMaterial,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { INITIAL_SCENE_STATE, type LandingScene, type SceneState } from '../types';
import { measureStage } from '../stage-layout';
import { clamp01, FOV, frameStage, lerp, poseAt, smooth, type StageFrame } from './framing';
import { buildLaptop } from './laptop';
import { createRenderGate } from './render-gate';
import { DEMO_CYCLE, demoKey, demoState, drawScreen } from './screen-demo';
import { createStreaks } from './streaks';
import { BLIT_FRAG, FLOW_FRAG, FULLSCREEN_VERT } from './shaders';

/** Phones render at 1x. This only tunes cost; the layout (wide or portrait) comes from measureStage. */
const SMALL_MAX_WIDTH = 768;
const TAN_HALF_FOV = Math.tan((FOV * Math.PI) / 360);
const SCREEN_CANVAS = { w: 1280, h: 800 };

async function waitForFonts(): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts) return;
  const load = Promise.all([
    document.fonts.load('800 100px "Epilogue Variable"'),
    document.fonts.load('700 40px "Epilogue Variable"'),
    document.fonts.load('600 34px "Nunito Variable"'),
  ]).catch(() => undefined);
  await Promise.race([load, new Promise((resolve) => setTimeout(resolve, 900))]);
}

function makeCanvas(w: number, h: number, software = false): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  // `software`: keep the canvas on the CPU. Uploading a GPU-accelerated 2D canvas into WebGL makes the
  // browser flush its GPU raster first (and compile those raster shaders the first time), which
  // showed up as a multi-second frame in the middle of a scroll.
  const ctx = c.getContext('2d', software ? { willReadFrequently: true } : undefined);
  if (!ctx) throw new Error('2D canvas unavailable');
  return [c, ctx];
}

function wordmarkTexture(): { texture: CanvasTexture; aspect: number } {
  const w = 2400;
  const h = 760;
  const [canvas, ctx] = makeCanvas(w, h);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let size = 640;
  ctx.font = `800 ${size}px "Epilogue Variable", system-ui, sans-serif`;
  const measured = ctx.measureText('Minuvo').width;
  size = Math.floor((size * (w * 0.96)) / measured);
  ctx.font = `800 ${size}px "Epilogue Variable", system-ui, sans-serif`;
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, 'rgba(232,168,104,0.5)');
  g.addColorStop(0.5, 'rgba(232,168,104,0.2)');
  g.addColorStop(1, 'rgba(232,168,104,0.03)');
  ctx.fillStyle = g;
  ctx.fillText('Minuvo', w / 2, h / 2 + size * 0.04);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return { texture, aspect: w / h };
}

function shadowTexture(): CanvasTexture {
  const [canvas, ctx] = makeCanvas(256, 256);
  const g = ctx.createRadialGradient(128, 128, 10, 128, 128, 128);
  g.addColorStop(0, 'rgba(96,56,24,0.7)');
  g.addColorStop(0.45, 'rgba(96,56,24,0.34)');
  g.addColorStop(1, 'rgba(96,56,24,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  return new CanvasTexture(canvas);
}

function glareTexture(): CanvasTexture {
  const [canvas, ctx] = makeCanvas(512, 320);
  const g = ctx.createLinearGradient(0, 0, 512, 320);
  g.addColorStop(0, 'rgba(255,255,255,0.0)');
  g.addColorStop(0.28, 'rgba(255,255,255,0.0)');
  g.addColorStop(0.4, 'rgba(255,255,255,0.09)');
  g.addColorStop(0.5, 'rgba(255,255,255,0.0)');
  g.addColorStop(1, 'rgba(255,255,255,0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 512, 320);
  const top = ctx.createLinearGradient(0, 0, 0, 320);
  top.addColorStop(0, 'rgba(255,255,255,0.07)');
  top.addColorStop(0.3, 'rgba(255,255,255,0)');
  ctx.fillStyle = top;
  ctx.fillRect(0, 0, 512, 320);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

/**
 * Calls back when devicePixelRatio changes. Moving the window to a monitor with another scale can keep
 * the CSS size, so the ResizeObserver stays silent and the picture would stay blurry.
 */
function watchPixelRatio(onChange: () => void): () => void {
  if (typeof window.matchMedia !== 'function') return () => undefined;
  let query: MediaQueryList | null = null;
  const arm = () => {
    query?.removeEventListener?.('change', changed);
    query = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    query.addEventListener?.('change', changed);
  };
  const changed = () => {
    arm();
    onChange();
  };
  arm();
  return () => query?.removeEventListener?.('change', changed);
}

/** Builds the hero light + laptop scene. Returns null when WebGL is not available. */
export async function createLandingScene(host: HTMLElement): Promise<LandingScene | null> {
  // The scene owns a fresh canvas: a canvas whose context was force-lost can never be reused.
  const canvas = document.createElement('canvas');
  canvas.className = 'lp-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
  } catch {
    return null;
  }
  if (!renderer.getContext()) {
    renderer.dispose();
    return null;
  }
  host.appendChild(canvas);
  await waitForFonts();

  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.setClearColor(new Color(0xfef5ef), 1);
  const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());

  // Background pass: the shader renders into a small target, then it is blitted full screen.
  const bgTarget = new WebGLRenderTarget(16, 16, { minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false });
  const flowUniforms = { uTime: { value: 0 }, uRes: { value: new Vector2(16, 16) } };
  const flowMat = new ShaderMaterial({
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: FLOW_FRAG,
    uniforms: flowUniforms,
    depthTest: false,
    depthWrite: false,
  });
  const quadGeometry = new PlaneGeometry(2, 2);
  const flowScene = new Scene();
  const flowMesh = new Mesh(quadGeometry, flowMat);
  flowMesh.frustumCulled = false;
  flowScene.add(flowMesh);
  const flowCamera = new PerspectiveCamera();

  const blitUniforms = { uMap: { value: bgTarget.texture }, uDim: { value: 0 } };
  const blitMat = new ShaderMaterial({
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: BLIT_FRAG,
    uniforms: blitUniforms,
    depthTest: false,
    depthWrite: false,
  });
  const blit = new Mesh(quadGeometry, blitMat);
  blit.frustumCulled = false;
  blit.renderOrder = -10;

  // Main scene.
  const scene = new Scene();
  scene.add(blit);
  const pmrem = new PMREMGenerator(renderer);
  const envScene = new RoomEnvironment();
  const envTarget = pmrem.fromScene(envScene, 0.04);
  scene.add(new AmbientLight(0xfff0e4, 0.55));
  const key = new DirectionalLight(0xfff1e2, 2.2);
  key.position.set(4, 5, 4);
  scene.add(key);
  const rim = new DirectionalLight(0x6fcab7, 1.4);
  rim.position.set(-5, 3, -4);
  scene.add(rim);

  const screenCanvas = makeCanvas(SCREEN_CANVAS.w, SCREEN_CANVAS.h, true);
  const screenTexture = new CanvasTexture(screenCanvas[0]);
  screenTexture.colorSpace = SRGBColorSpace;
  screenTexture.anisotropy = maxAniso;
  const screenMat = new MeshBasicMaterial({ map: screenTexture, toneMapped: false, transparent: true });
  const glareTex = glareTexture();
  const glareMat = new MeshBasicMaterial({ map: glareTex, toneMapped: false, transparent: true, depthWrite: false });

  const laptop = buildLaptop(screenMat, glareMat, envTarget.texture);
  scene.add(laptop.group);

  // Cream backing right behind the screen panel: the screen fades into the page colour, not into the black bezel glass.
  const backingMat = new MeshBasicMaterial({ color: 0xfef5ef, toneMapped: false });
  const backing = new Mesh(laptop.screen.geometry, backingMat);
  backing.position.copy(laptop.screen.position);
  backing.position.z -= 0.0005;
  backing.visible = false;
  laptop.screen.parent?.add(backing);

  const shadowTex = shadowTexture();
  const shadowMat = new MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false, toneMapped: false });
  const shadowGeo = new PlaneGeometry(1, 1);
  const shadow = new Mesh(shadowGeo, shadowMat);
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.set(0, -0.004, 0.1);
  shadow.scale.set(5.6, 4.2, 1);
  laptop.group.add(shadow);

  const wm = wordmarkTexture();
  const wordmarkMat = new MeshBasicMaterial({ map: wm.texture, transparent: true, depthWrite: false, toneMapped: false, opacity: 0 });
  const wordmarkGeo = new PlaneGeometry(1, 1);
  const wordmark = new Mesh(wordmarkGeo, wordmarkMat);
  wordmark.renderOrder = -5;
  scene.add(wordmark);

  const camera = new PerspectiveCamera(FOV, 1, 0.1, 80);
  const streaks = createStreaks();
  scene.add(streaks.mesh);
  const streakTarget = new Vector2();

  // Values derived from the viewport (recomputed on resize only).
  let frame: StageFrame;
  let state: SceneState = { ...INITIAL_SCENE_STATE };
  let disposed = false;

  const tmp = new Vector3();
  const sizeVec = new Vector2();

  function layout(width: number, height: number) {
    const small = width < SMALL_MAX_WIDTH;
    const aspect = width / Math.max(1, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, small ? 1 : 1.5));
    renderer.setSize(width, height, false);
    renderer.getDrawingBufferSize(sizeVec);
    const scale = small ? 0.4 : 0.5;
    bgTarget.setSize(Math.max(16, Math.round(sizeVec.x * scale)), Math.max(16, Math.round(sizeVec.y * scale)));
    flowUniforms.uRes.value.set(width, height);
    streaks.setViewport(aspect, sizeVec.x, sizeVec.y);

    frame = frameStage(measureStage(host, width, height));
    camera.aspect = aspect;

    // Wordmark: ~96% of the visible width at its depth.
    const wmZ = -2.6;
    const visW = 2 * TAN_HALF_FOV * aspect * (frame.distance + 2.6);
    wordmark.scale.set(visW * 0.98, (visW * 0.98) / wm.aspect, 1);
    wordmark.position.z = wmZ;

    applyState();
  }

  function applyState() {
    const rise = smooth(clamp01(state.rise));
    const open = smooth(clamp01(state.open));
    const pose = poseAt(frame, state);

    laptop.group.position.y = pose.laptopY;
    laptop.lid.rotation.x = pose.lidAngle;

    camera.position.set(0, pose.camera.y, pose.camera.z);
    camera.lookAt(0, pose.target.y, pose.target.z);
    // A lens shift moves the picture by exact pixels without changing the perspective.
    const { width, height } = frame.box;
    camera.setViewOffset(width, height, 0, -pose.shift, width, height);

    wordmarkMat.opacity = clamp01(state.wordmark);
    wordmark.position.y = lerp(-0.2, 0.85, smooth(clamp01(state.wordmark)));
    blitUniforms.uDim.value = clamp01(state.dolly) * 0.9;
    shadowMat.opacity = 0.35 + 0.5 * rise;

    const screenAlpha = 1 - clamp01(state.handoff);
    screenMat.opacity = screenAlpha;
    glareMat.opacity = screenAlpha;
    laptop.screen.visible = open > 0.02 && screenAlpha > 0.001;
    backing.visible = open > 0.02;

    // Light streaks converge on the screen centre while the lid opens.
    if (streaks.update(state, streakTarget) > 0.002) {
      camera.updateMatrixWorld(true);
      laptop.group.updateMatrixWorld(true);
      laptop.screen.getWorldPosition(tmp).project(camera);
      streakTarget.set(tmp.x, tmp.y);
      streaks.update(state, streakTarget);
    }
  }

  let raf = 0;
  let lastScreenKey = '';
  const tick = (now: number) => {
    raf = requestAnimationFrame(tick);
    flowUniforms.uTime.value = now / 1000;
    streaks.setTime(now / 1000);
    renderer.setRenderTarget(bgTarget);
    renderer.render(flowScene, flowCamera);
    renderer.setRenderTarget(null);

    if (laptop.screen.visible && state.open > 0.2) {
      // Repaint (and re-upload the texture) only when the demo state actually changed.
      const demo = demoState(now / 1000);
      const key = demoKey(demo);
      if (key !== lastScreenKey) {
        lastScreenKey = key;
        drawScreen(screenCanvas[1], SCREEN_CANVAS.w, SCREEN_CANVAS.h, demo);
        screenTexture.needsUpdate = true;
      }
    }
    renderer.render(scene, camera);
  };
  const gate = createRenderGate(canvas, (active) => {
    cancelAnimationFrame(raf);
    if (active && !disposed) raf = requestAnimationFrame(tick);
  });

  let observer: ResizeObserver | null = null;
  layout(canvas.clientWidth || 1, canvas.clientHeight || 1);

  // Warm-up: compile every program, upload the screen texture and draw one frame with every part
  // visible (open screen, streaks, wordmark) at the real size. Drivers such as ANGLE/SwiftShader build
  // the actual pipeline on the first draw, which otherwise lands mid-scroll as a multi-second frame.
  // The real frame is drawn right after, in the same task, so the warm-up frame is never shown.
  // Paint a full demo frame (every caption and note) once, so glyphs and gradients are warm too.
  drawScreen(screenCanvas[1], SCREEN_CANVAS.w, SCREEN_CANVAS.h, demoState(DEMO_CYCLE - 0.01));
  screenTexture.needsUpdate = true;
  try {
    renderer.initTexture(screenTexture);
    const real = state;
    state = { rise: 1, open: 1, dolly: 0.2, wordmark: 1, handoff: 0 };
    applyState();
    const hidden = [streaks.mesh, laptop.screen, backing].filter((o) => !o.visible);
    hidden.forEach((o) => (o.visible = true));
    await renderer.compileAsync(scene, camera);
    if (!disposed) {
      renderer.setRenderTarget(bgTarget);
      renderer.render(flowScene, flowCamera);
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
    }
    hidden.forEach((o) => (o.visible = false));
    state = real;
    applyState();
    if (!disposed) renderer.render(scene, camera);
  } catch {
    // Warm-up is an optimisation only.
  }
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver((entries) => {
      const rect = entries[entries.length - 1]?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0) layout(rect.width, rect.height);
    });
    observer.observe(canvas);
  }
  const relayout = () => {
    if (!disposed && canvas.clientWidth > 0 && canvas.clientHeight > 0) layout(canvas.clientWidth, canvas.clientHeight);
  };
  // Late fonts change the height of the lead line and the portrait card that the laptop is fitted between.
  void document.fonts?.ready.then(relayout);
  const unwatchPixelRatio = watchPixelRatio(relayout);

  return {
    setState(next) {
      state = { ...next };
      if (!disposed) applyState();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(raf);
      gate.dispose();
      observer?.disconnect();
      unwatchPixelRatio();
      laptop.dispose();
      streaks.dispose();
      [quadGeometry, shadowGeo, wordmarkGeo].forEach((g) => g.dispose());
      [flowMat, blitMat, screenMat, glareMat, shadowMat, wordmarkMat, backingMat].forEach((m) => m.dispose());
      [screenTexture, glareTex, shadowTex, wm.texture].forEach((t) => t.dispose());
      envTarget.dispose();
      envScene.dispose();
      pmrem.dispose();
      bgTarget.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
