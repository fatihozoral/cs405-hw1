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
import { createShader, fragmentConstants } from '../render/shader.js';
import { DEPTH_FORMAT } from '../render/renderer.js';
import { cube } from './geometry.js';
import * as mat4 from '../math/mat4.js';

const CUBE_VERTICES = 36;

/** Starting placement of the Part A boxes: translation, rotation (rad), scale, LINEAR colour. */
const BOXES = [
  { t: [-0.9, -0.35, 0.6], rx: 0.3, ry: 0, s: [0.5, 0.25, 0.25], color: [0.85, 0.55, 0.1], spin: 0.6 },
  { t: [0.85, -0.5, 0.5], rx: 0.4, ry: 0.6, s: [0.35, 0.35, 0.35], color: [0.7, 0.08, 0.06], spin: 0 },
  { t: [0.15, 0.45, 0.8], rx: 0.5, ry: -0.7, s: [0.2, 0.2, 0.2], color: [0.04, 0.4, 0.36], spin: 0 },
];

export function createScene({ gpu, renderer, painting, panel }) {
  const { device } = gpu;
  const state = {
    debugAxes: false,
    trs: true,
  };

  // Example of wiring a control. Add a folder per part as you go.
  const f = panel.folder('Scene');
  f.toggle('debug axes', state, 'debugAxes');
  f.note('Add your objects in src/scene/scene.js.');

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

  const objects = BOXES.map((b, i) => {
    const uniforms = device.createBuffer({
      label: `box ${i} uniforms`,
      size: 144, // mvp + model (2 × mat4x4f) + colour (vec4f)
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const bindGroup = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: uniforms } }],
    });
    const data = new Float32Array(36);
    data.set([...b.color, 1], 32);
    return { ...b, t: [...b.t], s: [...b.s], model: mat4.identity(), uniforms, bindGroup, data };
  });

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

  return {
    state,

    update(dt, time) {
      // TODO: animate nodes, then root.updateWorld()
      for (const o of objects) {
        o.ry += o.spin * dt;
        const p = parts(o);
        o.model = o === shown && !state.trs ? srtOf(p) : trsOf(p);
      }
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
      for (const o of objects) {
        o.data.set(mat4.multiply(viewProj, o.model), 0);
        o.data.set(o.model, 16);
        device.queue.writeBuffer(o.uniforms, 0, o.data);
        pass.setBindGroup(0, o.bindGroup);
        pass.draw(CUBE_VERTICES);
        renderer.countDraw(CUBE_VERTICES);
      }
    },

    reset() {
      objects.forEach((o, i) => {
        const b = BOXES[i];
        o.t = [...b.t];
        o.s = [...b.s];
        o.rx = b.rx;
        o.ry = b.ry;
      });
      state.trs = true;
      trsToggle.update();
    },
  };
}
