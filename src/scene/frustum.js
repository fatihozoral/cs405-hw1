/**
 * The main camera's view volume as yellow lines (Part C), for the inspection view.
 *
 * Corners are built in the main camera's VIEW space (camera at the origin
 * looking down −z) and taken to world space with invertRigid(view), since
 * the view matrix is a rotation + translation only.
 */
import linesWGSL from '../render/shaders/lines.wgsl?raw';
import { createShader, fragmentConstants } from '../render/shader.js';
import { DEPTH_FORMAT } from '../render/renderer.js';
import * as mat4 from '../math/mat4.js';

const COLOR = [1, 0.85, 0];

// Corner order per plane: bottom-left, bottom-right, top-right, top-left.
const EDGES = [
  [0, 1], [1, 2], [2, 3], [3, 0], // near
  [4, 5], [5, 6], [6, 7], [7, 4], // far
  [0, 4], [1, 5], [2, 6], [3, 7], // sides
];
const VERTEX_COUNT = (EDGES.length + 4) * 2; // + eye → each near corner

export function createFrustum(gpu) {
  const { device } = gpu;
  const data = new Float32Array(VERTEX_COUNT * 6);

  const vertices = device.createBuffer({
    label: 'frustum lines',
    size: data.byteLength,
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
  });
  const uniforms = device.createBuffer({
    label: 'frustum uniforms',
    size: 64, // one mat4x4f
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });

  const module = createShader(device, linesWGSL, 'frustum');
  const pipeline = device.createRenderPipeline({
    label: 'frustum',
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
    primitive: { topology: 'line-list' },
    depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'less' },
  });
  const bindGroup = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: uniforms } }],
  });

  /** Half extents [w, h] of the view volume at distance d in front of the camera. */
  function halfSize(cam, aspect, d) {
    const h = cam.projection === 'orthographic' ? cam.orthoHeight / 2 : d * Math.tan(cam.fovY / 2);
    return [h * aspect, h];
  }

  /** The 8 corners in world space: near plane first, then far. */
  function corners(cam, aspect) {
    const toWorld = mat4.invertRigid(mat4.lookAt(cam.eye, cam.target, cam.up));
    const out = [];
    for (const d of [cam.near, cam.far]) {
      const [w, h] = halfSize(cam, aspect, d);
      for (const [x, y] of [[-w, -h], [w, -h], [w, h], [-w, h]]) {
        out.push(mat4.transformVec4(toWorld, [x, y, -d, 1]).slice(0, 3));
      }
    }
    return out;
  }

  return {
    /**
     * @param {GPURenderPassEncoder} pass
     * @param {Float32Array} viewProj  P · V of the camera we are LOOKING THROUGH
     * @param {object} cam  the camera whose frustum is drawn
     * @param {number} aspect  canvas width / height
     * @param {import('../render/renderer.js').Renderer} renderer
     */
    draw(pass, viewProj, cam, aspect, renderer) {
      const c = corners(cam, aspect);
      const lines = [...EDGES.map(([a, b]) => [c[a], c[b]]), ...[0, 1, 2, 3].map((i) => [cam.eye, c[i]])];
      let k = 0;
      for (const [a, b] of lines) {
        data.set([...a, ...COLOR, ...b, ...COLOR], k);
        k += 12;
      }
      device.queue.writeBuffer(vertices, 0, data);
      device.queue.writeBuffer(uniforms, 0, viewProj); // vertices are already in world space

      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.setVertexBuffer(0, vertices);
      pass.draw(VERTEX_COUNT);
      renderer.countDraw(VERTEX_COUNT);
    },
  };
}
