/**
 * Entry point: wires GPU, painting, camera, scene and UI together and runs
 * the render loop. You will edit this file a little (camera controls, views);
 * most of your work goes into src/math/ and src/scene/.
 *
 *   p_clip = P · V · M · p_object
 */
import './ui/style.css';
import { initWebGPU, showFatal } from './render/gpu.js';
import { Renderer } from './render/renderer.js';
import { Painting } from './render/painting.js';
import { createCamera, createInspectionCamera, viewProjection } from './scene/camera.js';
import { createScene } from './scene/scene.js';
import { createFrustum } from './scene/frustum.js';
import { projectToPixels, cameraRay, intersectPaintingPlane, worldToUV } from './scene/picking.js';
import { curveToJSON, downloadJSON } from './scene/curveExport.js';
import { createPanel } from './ui/panel.js';
import { Stats } from './ui/stats.js';
import { attachPointer } from './ui/input.js';
import { PAINTINGS, DEFAULT_PAINTING, paintingURL } from './config.js';
import * as mat4 from './math/mat4.js';
import * as vec3 from './math/vec3.js';

async function main() {
  const canvas = document.getElementById('gfx');
  const gpu = await initWebGPU(canvas);
  const renderer = new Renderer(gpu);
  const painting = new Painting(gpu);

  const params = new URLSearchParams(location.search);
  let current = PAINTINGS.find((p) => p.id === params.get('painting'))
    ?? PAINTINGS.find((p) => p.id === DEFAULT_PAINTING);
  await painting.load(paintingURL(current));

  /* ---------------- UI ---------------- */
  const panelRoot = document.getElementById('panel');
  const panel = createPanel(panelRoot);
  const title = document.createElement('h1');
  title.textContent = 'CS405 · Project 1';
  panelRoot.appendChild(title);
  const stats = new Stats(panelRoot);

  const pf = panel.folder('Painting');
  pf.select('painting', PAINTINGS.map((p) => ({ value: p.id, label: `${p.artist} — ${p.title}` })), current.id,
    async (id) => {
      current = PAINTINGS.find((p) => p.id === id);
      await painting.load(paintingURL(current));
      history.replaceState(null, '', `?painting=${id}`);
    });

  const camera = createCamera();
  const inspection = createInspectionCamera();
  let view = 'main'; // which camera we look through; orbit/zoom always move the main one
  const cf = panel.folder('Camera');
  const camStatus = cf.text('');
  const viewSelect = cf.select('view', ['main', 'inspection'], view, (v) => (view = v));
  const projSelect = cf.select('projection', ['perspective', 'orthographic'], camera.projection, (v) => (camera.projection = v));
  const camReadout = cf.text('');
  const nearSlider = cf.slider('near', camera, 'near', 0.01, 1, 0.01);
  const farSlider = cf.slider('far', camera, 'far', 1, 100, 1);

  const scene = createScene({ gpu, renderer, painting, panel });
  const frustum = createFrustum(gpu);

  pf.button('export Bézier JSON', () => {
    const segments = scene.curves.segments();
    downloadJSON(curveToJSON({ painting: current.id, kind: 'bezier-c1', segments }), 'curve.json');
  });
  pf.button('export Catmull–Rom JSON', () => {
    const points = scene.curves.catmull;
    downloadJSON(curveToJSON({ painting: current.id, kind: 'catmull-rom', points }), 'curve-catmull-rom.json');
  });

  const vf = panel.folder('View');
  vf.button('reset', () => {
    Object.assign(camera, createCamera());
    view = 'main';
    viewSelect.set(view);
    projSelect.set(camera.projection);
    nearSlider.update();
    farSlider.update();
    scene.reset();
  });
  vf.note(gpu.encodeSRGB ? 'sRGB: encoded in shader (fallback)' : 'sRGB: canvas -srgb view');

  /* -------------- input --------------- */
  const ORBIT_SPEED = 0.005; // radians per CSS pixel
  const MAX_PITCH = 89 * Math.PI / 180;
  const ZOOM_SPEED = 0.001; // per wheel delta unit, applied as exp(·) so zoom feels even
  const MAX_DIST = 20;
  const MIN_ORTHO = 0.2, MAX_ORTHO = 10;

  /** Rotate eye around target in spherical coordinates (yaw about +y, pitch from the xz-plane). */
  function orbit(dx, dy) {
    const offset = vec3.sub(camera.eye, camera.target);
    const r = vec3.length(offset);
    const yaw = Math.atan2(offset[0], offset[2]) - dx * ORBIT_SPEED;
    const pitch = Math.min(MAX_PITCH, Math.max(-MAX_PITCH, Math.asin(offset[1] / r) + dy * ORBIT_SPEED));
    const dir = [Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), Math.cos(pitch) * Math.cos(yaw)];
    camera.eye = vec3.add(camera.target, vec3.scale(dir, r));
  }

  function zoom(delta) {
    const k = Math.exp(delta * ZOOM_SPEED);
    if (camera.projection === 'orthographic') {
      camera.orthoHeight = Math.min(MAX_ORTHO, Math.max(MIN_ORTHO, camera.orthoHeight * k));
      return;
    }
    const offset = vec3.sub(camera.eye, camera.target);
    const r = vec3.length(offset);
    const minDist = 5 * camera.near; // keep the target well beyond the near plane
    const next = Math.min(MAX_DIST, Math.max(minDist, r * k));
    camera.eye = vec3.add(camera.target, vec3.scale(offset, next / r));
  }

  const PICK_RADIUS = 12; // CSS pixels
  let picked = null; // { curve, index } while a control point is being dragged

  const activeCamera = () => (view === 'inspection' ? inspection : camera);

  /** Nearest visible control point within PICK_RADIUS of the mouse, or null. */
  function pick(px) {
    const vp = viewProjection(activeCamera(), canvas.width / canvas.height, painting.aspect).matrix;
    let best = null, bestDist = PICK_RADIUS;
    for (const p of scene.curves.visiblePoints(scene.state.curves)) {
      const s = projectToPixels(vp, p.world, canvas.clientWidth, canvas.clientHeight);
      if (!s) continue;
      const d = Math.hypot(s[0] - px[0], s[1] - px[1]);
      if (d < bestDist) { best = p; bestDist = d; }
    }
    return best;
  }

  /** Move the picked point to where the mouse ray meets the painting. */
  function dragPicked(ndc) {
    const hit = intersectPaintingPlane(cameraRay(activeCamera(), canvas.width / canvas.height, ndc));
    if (hit) scene.curves.movePoint(picked.curve, picked.index, worldToUV(hit, painting.aspect));
  }

  attachPointer(canvas, {
    down(e) {
      if (e.button === 0) picked = pick(e.px);
    },
    drag(e) {
      if (picked) dragPicked(e.ndc);
      else if (e.button === 0) orbit(e.dx, e.dy);
    },
    up() {
      picked = null;
    },
    wheel(e) {
      zoom(e.delta);
    },
  });

  /* ------------ render loop ----------- */
  let last = performance.now();
  function frame(now) {
    stats.begin(now);
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;

    scene.update(dt, now / 1000);

    const aspect = canvas.width / canvas.height;
    const viewCam = view === 'inspection' ? inspection : camera;
    const vp = viewProjection(viewCam, aspect, painting.aspect);
    camStatus.set(vp.fallback
      ? `PLACEHOLDER view (no camera yet)\n${vp.missing}`
      : `${view} camera: P · V (${viewCam.projection})`);
    camStatus.el.classList.toggle('warn', vp.fallback);
    camReadout.set(
      `eye    ${camera.eye.map((x) => x.toFixed(2)).join(', ')}\n` +
      `target ${camera.target.map((x) => x.toFixed(2)).join(', ')}\n` +
      `fovY ${(camera.fovY * 180 / Math.PI).toFixed(1)}°  near ${camera.near}  far ${camera.far}`
    );

    const paintingMVP = vp.fallback ? vp.matrix : mat4.multiply(vp.matrix, painting.model);
    renderer.render((pass) => {
      painting.draw(pass, paintingMVP, renderer);
      scene.draw(pass, vp.matrix);
      if (view === 'inspection' && scene.state.frustum) frustum.draw(pass, vp.matrix, camera, aspect, renderer);
    });

    stats.end(renderer.stats);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

main().catch((e) => {
  console.error(e);
  showFatal(e.message ?? String(e));
});
