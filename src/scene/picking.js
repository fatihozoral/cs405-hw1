/**
 * Mouse picking for the curve control points (Part D).
 *
 * Two directions:
 *   world → screen: project with P · V and divide by w (NDC), then to CSS pixels.
 *   screen → world: build the camera ray through the mouse in VIEW space,
 *                   take it to world space with invertRigid(view), and
 *                   intersect it with the painting plane z = 0.
 */
import * as mat4 from '../math/mat4.js';
import * as vec3 from '../math/vec3.js';

/** World point → CSS pixels on a canvas of size width × height, or null if it is behind the camera. */
export function projectToPixels(viewProj, p, width, height) {
  const c = mat4.transformVec4(viewProj, [p[0], p[1], p[2], 1]);
  if (c[3] <= 0) return null;
  const x = c[0] / c[3], y = c[1] / c[3];
  return [(x + 1) / 2 * width, (1 - y) / 2 * height];
}

/** Camera ray through the NDC position `ndc` = [x, y], in world space: { origin, dir }. */
export function cameraRay(cam, aspect, ndc) {
  let origin, dir;
  if (cam.projection === 'orthographic') {
    const h = cam.orthoHeight / 2, w = h * aspect;
    origin = [ndc[0] * w, ndc[1] * h, 0, 1];
    dir = [0, 0, -1, 0];
  } else {
    const k = Math.tan(cam.fovY / 2);
    origin = [0, 0, 0, 1];
    dir = [ndc[0] * k * aspect, ndc[1] * k, -1, 0];
  }
  const toWorld = mat4.invertRigid(mat4.lookAt(cam.eye, cam.target, cam.up));
  return {
    origin: mat4.transformVec4(toWorld, origin).slice(0, 3),
    dir: mat4.transformVec4(toWorld, dir).slice(0, 3), // w = 0: rotated, not translated
  };
}

/** Where the ray meets the plane z = 0, or null if it is parallel to it or points away. */
export function intersectPaintingPlane({ origin, dir }) {
  if (Math.abs(dir[2]) < 1e-9) return null;
  const t = -origin[2] / dir[2];
  if (t < 0) return null;
  return vec3.add(origin, vec3.scale(dir, t));
}

/** World point on the painting plane → normalised painting coordinates (u, v), clamped to [0, 1]. */
export function worldToUV(p, aspect) {
  const clamp = (x) => Math.min(1, Math.max(0, x));
  return [clamp((p[0] / aspect + 1) / 2), clamp((1 - p[1]) / 2)];
}
