/**
 * YOUR SCENE — Parts A, B and D live here (and in files you add next to it).
 *
 * main.js calls, every frame:
 *     scene.update(dt, time)          dt and time in seconds
 *     scene.draw(pass, viewProj)      inside the frame's render pass
 * and scene.reset() from the panel's "reset" button.
 *
 * Suggested steps
 *   Part A  Write a small mesh pipeline (copy the structure of
 *           render/painting.js: vertex buffer → uniform buffer → bind group
 *           → pipeline → draw). Use geometry.js for cube data. Place at least
 *           three objects in front of the painting (z > 0) with YOUR mat4.
 *   Part B  Build a SceneNode tree (scene/node.js), call root.updateWorld()
 *           in update(), and draw every node with  viewProj · node.world.
 *   Part D  Draw control points and the curve over the painting
 *           (topology 'line-strip' or 'point-list' works for a start).
 *
 * WebGPU gotcha: queue.writeBuffer() calls all run BEFORE the frame's
 * commands execute. If several objects share ONE uniform buffer, they all
 * see the last value written. Give each object its own uniform buffer (or
 * its own slice of a big one, with a dynamic offset).
 *
 * Call renderer.countDraw(vertexCount) after each draw so the vertex
 * counter in the panel is correct (Part E).
 */
import meshWGSL from '../render/shaders/mesh.wgsl?raw';
import linesWGSL from '../render/shaders/lines.wgsl?raw';
import { createShader, fragmentConstants } from '../render/shader.js';
import { DEPTH_FORMAT } from '../render/renderer.js';
import { cube, axes } from './geometry.js';
import { SceneNode } from './node.js';
import { createCurveLayer } from './curveLayer.js';
import { evalPiecewise, cubicBezierTangent } from '../math/curves.js';
import * as mat4 from '../math/mat4.js';

const CUBE_VERTICES = 36;
const AXES_VERTICES = 6;

/** Starting placement of the Part A boxes: translation, rotation (rad), scale, LINEAR colour. */
const BOXES = [
  { name: 'gold box', t: [-0.9, -0.35, 0.6], rx: 0.3, ry: 0, s: [0.5, 0.25, 0.25], color: [0.85, 0.55, 0.1], spin: 0.6 },
  { name: 'red box', t: [0.85, -0.5, 0.5], rx: 0.4, ry: 0.6, s: [0.35, 0.35, 0.35], color: [0.7, 0.08, 0.06], spin: 0 },
  { name: 'teal box', t: [0.15, 0.45, 0.8], rx: 0.5, ry: -0.7, s: [0.2, 0.2, 0.2], color: [0.04, 0.4, 0.36], spin: 0 },
];

/** Part B arm: base position and the lengths that place each child at its parent's joint. */
const BASE_POS = [0.1, -0.7, 0.4];
const BASE_H = 0.06;
const ARM_LEN = 0.5;
const HAND_LEN = 0.3;

/** Part D curve rider: box size and height in front of the painting. */
const RIDER_SIZE = [0.14, 0.05, 0.05];
const RIDER_Z = 0.05;

export function createScene({ gpu, renderer, painting, panel }) {
  const { device } = gpu;
  const state = {
    debugAxes: false,
    frustum: true, // read by main.js: draw the main camera's frustum in the inspection view
    trs: true,
    curves: { bezier: true, polygon: true, catmull: true, casteljau: true, segment: 0, t: 0.5 },
    rider: { animate: true, speed: 0.1 },
    pauseArm: false,
  };

  const f = panel.folder('Debug');
  const debugToggles = [
    f.toggle('debug axes', state, 'debugAxes'),
    f.toggle('frustum', state, 'frustum'),
  ];

  /* ---------------- Part A: mesh pipeline ---------------- */
  const cubeData = cube();
  const vertices = device.createBuffer({
    label: 'cube',
    size: cubeData.byteLength,
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(vertices, 0, cubeData);

  const module = createShader(device, meshWGSL, 'mesh');
  const pipeline = device.createRenderPipeline({
    label: 'mesh',
    layout: 'auto',
    vertex: {
      module, entryPoint: 'vs',
      buffers: [{
        arrayStride: 6 * 4,
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' }, // position
          { shaderLocation: 1, offset: 3 * 4, format: 'float32x3' }, // normal
        ],
      }],
    },
    fragment: {
      module, entryPoint: 'fs',
      targets: [{ format: gpu.viewFormat }],
      constants: fragmentConstants(gpu),
    },
    primitive: { topology: 'triangle-list', cullMode: 'back' },
    depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'less' },
  });

  /* ---------------- debug axes: line pipeline ---------------- */
  const axesData = axes(0.25);
  const axesVertices = device.createBuffer({
    label: 'axes',
    size: axesData.byteLength,
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(axesVertices, 0, axesData);

  const linesModule = createShader(device, linesWGSL, 'lines');
  const linesPipeline = device.createRenderPipeline({
    label: 'lines',
    layout: 'auto',
    vertex: {
      module: linesModule, entryPoint: 'vs',
      buffers: [{
        arrayStride: 6 * 4,
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' }, // position
          { shaderLocation: 1, offset: 3 * 4, format: 'float32x3' }, // colour
        ],
      }],
    },
    fragment: {
      module: linesModule, entryPoint: 'fs',
      targets: [{ format: gpu.viewFormat }],
      constants: fragmentConstants(gpu),
    },
    primitive: { topology: 'line-list' },
    depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'less' },
  });

  /** Own uniform buffer + bind group for one node's axes. */
  const axesDrawable = (label) => {
    const uniforms = device.createBuffer({
      label: `${label} axes uniforms`,
      size: 64, // one mat4x4f
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const bindGroup = device.createBindGroup({
      layout: linesPipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: uniforms } }],
    });
    return { uniforms, bindGroup };
  };

  /** Own uniform buffer + bind group for one drawn node. */
  const drawable = (label, color) => {
    const uniforms = device.createBuffer({
      label: `${label} uniforms`,
      size: 144, // mvp + model (2 × mat4x4f) + colour (vec4f)
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const bindGroup = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: uniforms } }],
    });
    const data = new Float32Array(36);
    data.set([...color, 1], 32);
    return { uniforms, bindGroup, data };
  };

  /** Draw-only box size, offset so the box starts at the node's joint. Not inherited by children. */
  const shape = (offset, size) => mat4.multiply(mat4.translate(...offset), mat4.scale(...size));

  /* ---------------- Part B: scene graph ---------------- */
  const root = new SceneNode('root');

  const objects = BOXES.map((b) => {
    const node = root.addChild(new SceneNode(b.name));
    node.data.mesh = drawable(b.name, b.color);
    return { ...b, t: [...b.t], s: [...b.s], node };
  });

  const base = root.addChild(new SceneNode('arm base'));
  base.data.mesh = drawable('arm base', [0.3, 0.3, 0.32]);
  base.data.shape = shape([0, BASE_H / 2, 0], [0.4, BASE_H, 0.4]);

  const arm = base.addChild(new SceneNode('arm'));
  arm.data.mesh = drawable('arm', [0.1, 0.2, 0.6]);
  arm.data.shape = shape([0, ARM_LEN / 2, 0], [0.08, ARM_LEN, 0.08]);

  const hand = arm.addChild(new SceneNode('hand'));
  hand.data.mesh = drawable('hand', [0.75, 0.2, 0.4]);
  hand.data.shape = shape([0, HAND_LEN / 2, 0], [0.06, HAND_LEN, 0.06]);

  // Part D: rides the Bézier curve, long axis (local +x) along the tangent.
  const rider = root.addChild(new SceneNode('curve rider'));
  rider.data.mesh = drawable('curve rider', [0.9, 0.9, 0.8]);
  rider.data.shape = mat4.scale(...RIDER_SIZE);

  root.traverse((n) => { n.data.axes = axesDrawable(n.name); });

  let armTime = 0;

  /** The box whose build order the Part A toggle switches. */
  const shown = objects[0];

  const parts = (o) => ({
    T: mat4.translate(...o.t),
    R: mat4.multiply(mat4.rotateY(o.ry), mat4.rotateX(o.rx)),
    S: mat4.scale(...o.s),
  });
  const trsOf = ({ T, R, S }) => mat4.multiply(T, mat4.multiply(R, S));
  const srtOf = ({ T, R, S }) => mat4.multiply(S, mat4.multiply(R, T));

  const pa = panel.folder('Part A');
  const trsToggle = pa.toggle('T·R·S order', state, 'trs');
  pa.note('Applies to the gold box; off → S·R·T.');
  const readout = pa.text('');

  const teal = objects[2];
  pa.note('Teal box:');
  const sliders = [
    pa.slider('x', teal.t, 0, -2, 2, 0.01),
    pa.slider('y', teal.t, 1, -1.5, 1.5, 0.01),
    pa.slider('z', teal.t, 2, -1, 2, 0.01),
    pa.slider('angle x', teal, 'rx', -Math.PI, Math.PI, 0.01),
    pa.slider('angle y', teal, 'ry', -Math.PI, Math.PI, 0.01),
    pa.slider('scale x', teal.s, 0, 0.05, 1, 0.01),
    pa.slider('scale y', teal.s, 1, 0.05, 1, 0.01),
    pa.slider('scale z', teal.s, 2, 0.05, 1, 0.01),
  ];

  const pb = panel.folder('Part B');
  const tree = [];
  root.traverse((n, depth) => tree.push(`${'  '.repeat(depth)}${n.name}`));
  pb.text(tree.join('\n'));
  const pauseToggle = pb.toggle('pause arm', state, 'pauseArm');
  const handReadout = pb.text('');

  /* ---------------- Part D: curves over the painting ---------------- */
  const curves = createCurveLayer(gpu, painting);

  const pd = panel.folder('Part D');
  const curveToggles = [
    pd.toggle('Bézier curve', state.curves, 'bezier'),
    pd.toggle('control polygon', state.curves, 'polygon'),
    pd.toggle('Catmull–Rom', state.curves, 'catmull'),
    pd.toggle('de Casteljau', state.curves, 'casteljau'),
    pd.slider('segment', state.curves, 'segment', 0, 2, 1),
    pd.slider('t', state.curves, 't', 0, 1, 0.01),
  ];
  const riderControls = [
    pd.toggle('animate along curve', state.rider, 'animate'),
    pd.slider('speed', state.rider, 'speed', 0.02, 0.5, 0.01),
  ];
  let riderU = 0; // global curve parameter u ∈ [0, 1)

  /** Place the rider at u on the Bézier, turned so local +x follows the tangent. */
  function placeRider(u) {
    const segs = curves.segments();
    const s = u * segs.length;
    const i = Math.min(Math.floor(s), segs.length - 1);
    const [du, dv] = cubicBezierTangent(...segs[i], s - i);
    // (u, v) → world: x = (2u − 1)·a, y = 1 − 2v, so a tangent scales by (2a, −2)
    const angle = Math.atan2(-2 * dv, 2 * painting.aspect * du);
    const [x, y] = curves.toWorld(evalPiecewise(segs, u));
    rider.local = mat4.multiply(mat4.translate(x, y, RIDER_Z), mat4.rotateZ(angle));
  }

  return {
    state,
    curves,

    update(dt, time) {
      for (const o of objects) {
        o.ry += o.spin * dt;
        const p = parts(o);
        o.node.local = o === shown && !state.trs ? srtOf(p) : trsOf(p);
      }

      if (!state.pauseArm) armTime += dt;
      const t = armTime;
      const baseY = 0.6 * Math.sin(0.5 * t);
      const armZ = 0.5 * Math.sin(1.1 * t);
      const handZ = 0.9 * Math.sin(1.7 * t + 0.5);
      base.local = mat4.multiply(mat4.translate(...BASE_POS), mat4.rotateY(baseY));
      arm.local = mat4.multiply(mat4.translate(0, BASE_H, 0), mat4.rotateZ(armZ));
      hand.local = mat4.multiply(mat4.translate(0, ARM_LEN, 0), mat4.rotateZ(handZ));

      if (state.rider.animate) {
        riderU += state.rider.speed * dt;
        if (riderU >= 1) riderU -= 1;
      }
      placeRider(riderU);

      root.updateWorld();

      handReadout.set(
        `angles (rad)\n` +
        `base Y ${baseY.toFixed(4)}  arm Z ${armZ.toFixed(4)}  hand Z ${handZ.toFixed(4)}\n\n` +
        `hand local\n${mat4.format(hand.local, 4)}\n\n` +
        `hand world\n${mat4.format(hand.world, 4)}`
      );

      const p = parts(shown);
      readout.set(
        `T·R·S${state.trs ? '  (active)' : ''}\n${mat4.format(trsOf(p))}\n\n` +
        `S·R·T${state.trs ? '' : '  (active)'}\n${mat4.format(srtOf(p))}`
      );
    },

    /** @param {GPURenderPassEncoder} pass  @param {Float32Array} viewProj  P · V */
    draw(pass, viewProj) {
      pass.setPipeline(pipeline);
      pass.setVertexBuffer(0, vertices);
      root.traverse((node) => {
        const mesh = node.data.mesh;
        if (!mesh) return;
        const model = node.data.shape ? mat4.multiply(node.world, node.data.shape) : node.world;
        mesh.data.set(mat4.multiply(viewProj, model), 0);
        mesh.data.set(model, 16);
        device.queue.writeBuffer(mesh.uniforms, 0, mesh.data);
        pass.setBindGroup(0, mesh.bindGroup);
        pass.draw(CUBE_VERTICES);
        renderer.countDraw(CUBE_VERTICES);
      });

      curves.draw(pass, viewProj, renderer, state.curves);

      if (!state.debugAxes) return;
      pass.setPipeline(linesPipeline);
      pass.setVertexBuffer(0, axesVertices);
      root.traverse((node) => {
        const ax = node.data.axes;
        device.queue.writeBuffer(ax.uniforms, 0, mat4.multiply(viewProj, node.world));
        pass.setBindGroup(0, ax.bindGroup);
        pass.draw(AXES_VERTICES);
        renderer.countDraw(AXES_VERTICES);
      });
    },

    reset() {
      objects.forEach((o, i) => {
        const b = BOXES[i];
        o.t.splice(0, 3, ...b.t); // in place: the teal sliders hold these arrays
        o.s.splice(0, 3, ...b.s);
        o.rx = b.rx;
        o.ry = b.ry;
      });
      armTime = 0;
      state.debugAxes = false;
      state.frustum = true;
      for (const d of debugToggles) d.update();
      state.pauseArm = false;
      pauseToggle.update();
      state.trs = true;
      trsToggle.update();
      for (const s of sliders) s.update();
      curves.reset();
      Object.assign(state.curves, { bezier: true, polygon: true, catmull: true, casteljau: true, segment: 0, t: 0.5 });
      for (const c of curveToggles) c.update();
      riderU = 0;
      Object.assign(state.rider, { animate: true, speed: 0.1 });
      for (const c of riderControls) c.update();
    },
  };
}
