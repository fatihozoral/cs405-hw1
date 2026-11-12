/**
 * Curves over the painting — Part D.
 *
 * Control points live in NORMALISED painting coordinates (u, v ∈ [0, 1],
 * origin top-left, v down), the same as curveExport.js. They are taken to
 * world space every frame with the painting's current aspect a:
 *     x = (2u − 1)·a,   y = 1 − 2v,   z = Z_OFFSET (just in front of the quad)
 *
 * Bézier: 3 segments = 10 control points P0..P9, segment i = P3i..P3i+3.
 * The handles right after each joint (P4, P7) are not free: enforceC1()
 * computes them so the curve is C¹ at P3 and P6.
 */
import linesWGSL from '../render/shaders/lines.wgsl?raw';
import { createShader, fragmentConstants } from '../render/shader.js';
import { DEPTH_FORMAT } from '../render/renderer.js';
import { cubicBezier, c1NextControl, catmullRom, deCasteljau } from '../math/curves.js';

const Z_OFFSET = 0.005;
const SAMPLES = 32; // per segment
const POINT_SIZE = 0.025; // side of a control-point square, world units
const CURVE_POINT_SIZE = 0.04; // the de Casteljau point on the curve

/** Joints of the piecewise Bézier; the point after each one is a C¹ handle. */
const JOINTS = [3, 6];
export const C1_HANDLES = JOINTS.map((j) => j + 1);

/**
 * Pointed arch above the door in "selim-turbesi", left foot → apex → right foot.
 * The apex falls in the middle of segment 1. P4 and P7 are recomputed by enforceC1().
 */
const BEZIER_START = [
  [0.250, 0.360], [0.250, 0.290], [0.280, 0.200], [0.320, 0.100],
  [0.360, 0.000], [0.710, 0.000], [0.750, 0.100],
  [0.790, 0.200], [0.820, 0.290], [0.820, 0.360],
];

/** Lower fold of the gathered curtain above the door; the curve runs through the inner four points. */
const CATMULL_START = [
  [0.270, 0.380], [0.380, 0.410], [0.500, 0.420], [0.620, 0.410], [0.740, 0.400], [0.850, 0.370],
];

/* LINEAR colours */
const ORANGE = [1, 0.35, 0.02];
const GREY = [0.3, 0.3, 0.3];
const WHITE = [1, 1, 1];
const BLUE = [0.1, 0.3, 1];
const GREEN = [0.1, 0.75, 0.15];
/** de Casteljau levels 1, 2, 3 (level 0 is the control polygon itself). */
const LEVEL_COLORS = [null, [0.3, 0.7, 1], [0.5, 0.1, 0.8], [1, 0.03, 0.03]];

const CASTELJAU_LINE_VERTICES = (2 + 1) * 2;
const CASTELJAU_POINT_VERTICES = (3 + 2 + 1) * 6;
const MAX_LINE_VERTICES = (3 * SAMPLES * 2) + (BEZIER_START.length - 1) * 2 + (3 * SAMPLES * 2) + CASTELJAU_LINE_VERTICES;
const MAX_POINT_VERTICES = (BEZIER_START.length + CATMULL_START.length) * 6 + CASTELJAU_POINT_VERTICES;

export function createCurveLayer(gpu, painting) {
  const { device } = gpu;

  /** Edited in place (so references held by the UI stay valid). */
  const bezier = BEZIER_START.map((p) => [...p]);
  const catmull = CATMULL_START.map((p) => [...p]);

  /** Recompute P4 and P7 from the point before each joint, mirrored through the joint. */
  function enforceC1() {
    for (const j of JOINTS) bezier[j + 1] = c1NextControl(bezier[j - 1], bezier[j]);
  }
  enforceC1();

  function reset() {
    BEZIER_START.forEach((p, i) => { bezier[i] = [...p]; });
    CATMULL_START.forEach((p, i) => { catmull[i] = [...p]; });
    enforceC1();
  }

  const toWorld = ([u, v]) => [(2 * u - 1) * painting.aspect, 1 - 2 * v, Z_OFFSET];

  /** The Bézier as its segments [P3i, P3i+1, P3i+2, P3i+3]. */
  const segments = () => [0, ...JOINTS].map((s) => bezier.slice(s, s + 4));

  /** Control points currently drawn (so they can be picked): { curve, index, world }. */
  function visiblePoints(show) {
    const out = [];
    if (show.polygon) bezier.forEach((p, index) => out.push({ curve: 'bezier', index, world: toWorld(p) }));
    if (show.catmull) catmull.forEach((p, index) => out.push({ curve: 'catmull', index, world: toWorld(p) }));
    return out;
  }

  /**
   * Move one control point to `uv`, keeping the Bézier C¹:
   *   a computed handle (P4, P7) moves its partner across the joint instead,
   *   a joint (P3, P6) carries both neighbouring handles with it.
   */
  function movePoint(curve, i, uv) {
    if (curve === 'catmull') {
      catmull[i] = [...uv];
      return;
    }
    const h = C1_HANDLES.indexOf(i);
    if (h >= 0) {
      const j = JOINTS[h];
      bezier[j - 1] = bezier[j].map((x, k) => 2 * x - uv[k]);
    } else if (JOINTS.includes(i)) {
      const d = uv.map((x, k) => x - bezier[i][k]);
      for (const n of [i - 1, i + 1]) bezier[n] = bezier[n].map((x, k) => x + d[k]);
      bezier[i] = [...uv];
    } else {
      bezier[i] = [...uv];
    }
    enforceC1();
  }

  /* ---------------- GPU objects ---------------- */
  const module = createShader(device, linesWGSL, 'curves');
  const makePipeline = (label, topology) => device.createRenderPipeline({
    label,
    layout: 'auto',
    vertex: {
      module, entryPoint: 'vs',
      buffers: [{
        arrayStride: 6 * 4,
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' }, // position
          { shaderLocation: 1, offset: 3 * 4, format: 'float32x3' }, // colour
        ],
      }],
    },
    fragment: {
      module, entryPoint: 'fs',
      targets: [{ format: gpu.viewFormat }],
      constants: fragmentConstants(gpu),
    },
    primitive: { topology },
    depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'less' },
  });

  /** Pipeline + its own vertex buffer, uniform buffer and bind group. */
  const makeLayer = (label, topology, maxVertices) => {
    const pipeline = makePipeline(label, topology);
    const uniforms = device.createBuffer({
      label: `${label} uniforms`,
      size: 64, // one mat4x4f
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const data = new Float32Array(maxVertices * 6);
    return {
      pipeline, uniforms, data,
      vertices: device.createBuffer({
        label: `${label} vertices`,
        size: data.byteLength,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      }),
      bindGroup: device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: uniforms } }],
      }),
    };
  };
  const lines = makeLayer('curve lines', 'line-list', MAX_LINE_VERTICES);
  const points = makeLayer('curve points', 'triangle-list', MAX_POINT_VERTICES);

  /* ---------------- vertex data ---------------- */

  /** Sample one curve segment f(t), t ∈ [0, 1], as line-list pairs. */
  function pushCurve(out, f, color) {
    let prev = toWorld(f(0));
    for (let k = 1; k <= SAMPLES; k++) {
      const next = toWorld(f(k / SAMPLES));
      out.push(...prev, ...color, ...next, ...color);
      prev = next;
    }
  }

  /** Square of side `size` in the painting plane, centred on p. */
  function pushSquare(out, p, color, size = POINT_SIZE) {
    const [x, y, z] = toWorld(p), h = size / 2;
    const c = [[x - h, y - h], [x + h, y - h], [x + h, y + h], [x - h, y + h]];
    for (const i of [0, 1, 2, 0, 2, 3]) out.push(c[i][0], c[i][1], z, ...color);
  }

  /** All de Casteljau levels of the selected Bézier segment at the panel's t. */
  function casteljauLevels(show) {
    const s = 3 * Math.round(show.segment);
    return deCasteljau(bezier.slice(s, s + 4), show.t);
  }

  function buildLines(show) {
    const out = [];
    if (show.casteljau) {
      casteljauLevels(show).forEach((level, l) => {
        if (l === 0) return;
        for (let i = 0; i + 1 < level.length; i++) {
          out.push(...toWorld(level[i]), ...LEVEL_COLORS[l], ...toWorld(level[i + 1]), ...LEVEL_COLORS[l]);
        }
      });
    }
    if (show.bezier) {
      for (let s = 0; s + 3 < bezier.length; s += 3) {
        const [p0, p1, p2, p3] = bezier.slice(s, s + 4);
        pushCurve(out, (t) => cubicBezier(p0, p1, p2, p3, t), ORANGE);
      }
    }
    if (show.polygon) {
      for (let i = 0; i + 1 < bezier.length; i++) {
        out.push(...toWorld(bezier[i]), ...GREY, ...toWorld(bezier[i + 1]), ...GREY);
      }
    }
    if (show.catmull) {
      for (let i = 0; i + 3 < catmull.length; i++) {
        const [p0, p1, p2, p3] = catmull.slice(i, i + 4);
        pushCurve(out, (t) => catmullRom(p0, p1, p2, p3, t), GREEN);
      }
    }
    return out;
  }

  function buildPoints(show) {
    const out = [];
    if (show.polygon) {
      bezier.forEach((p, i) => pushSquare(out, p, C1_HANDLES.includes(i) ? BLUE : WHITE));
    }
    if (show.catmull) {
      for (const p of catmull) pushSquare(out, p, GREEN);
    }
    if (show.casteljau) {
      const levels = casteljauLevels(show);
      levels.forEach((level, l) => {
        if (l === 0) return;
        const size = l === levels.length - 1 ? CURVE_POINT_SIZE : POINT_SIZE;
        for (const p of level) pushSquare(out, p, LEVEL_COLORS[l], size);
      });
    }
    return out;
  }

  function drawLayer(pass, layer, values, viewProj, renderer) {
    const count = values.length / 6;
    if (count === 0) return;
    layer.data.set(values);
    device.queue.writeBuffer(layer.vertices, 0, layer.data, 0, values.length);
    device.queue.writeBuffer(layer.uniforms, 0, viewProj); // vertices are already in world space
    pass.setPipeline(layer.pipeline);
    pass.setBindGroup(0, layer.bindGroup);
    pass.setVertexBuffer(0, layer.vertices);
    pass.draw(count);
    renderer.countDraw(count);
  }

  return {
    bezier,
    catmull,
    enforceC1,
    reset,
    visiblePoints,
    movePoint,
    segments,
    toWorld,

    /**
     * @param {GPURenderPassEncoder} pass
     * @param {Float32Array} viewProj  P · V
     * @param {import('../render/renderer.js').Renderer} renderer
     * @param {{ bezier: boolean, polygon: boolean, catmull: boolean, casteljau: boolean, segment: number, t: number }} show
     */
    draw(pass, viewProj, renderer, show) {
      // Squares first, so the lines (same depth) do not cover them.
      drawLayer(pass, points, buildPoints(show), viewProj, renderer);
      drawLayer(pass, lines, buildLines(show), viewProj, renderer);
    },
  };
}
