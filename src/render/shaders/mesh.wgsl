// A lit mesh: one colour per object, simple diffuse shading from the normals.

struct Uniforms {
  mvp: mat4x4f,    // P · V · M, column-major
  model: mat4x4f,  // M, for turning normals into world space
  color: vec4f,    // LINEAR rgb, a = 1
};

@group(0) @binding(0) var<uniform> u: Uniforms;

struct VSOut {
  @builtin(position) position: vec4f,
  @location(0) normal: vec3f,
};

@vertex
fn vs(@location(0) pos: vec3f, @location(1) normal: vec3f) -> VSOut {
  var o: VSOut;
  o.position = u.mvp * vec4f(pos, 1.0);
  // Cofactor matrix of M's upper 3×3 (∝ inverse transpose): normals stay
  // perpendicular to the faces under non-uniform scale.
  let m0 = u.model[0].xyz;
  let m1 = u.model[1].xyz;
  let m2 = u.model[2].xyz;
  o.normal = mat3x3f(cross(m1, m2), cross(m2, m0), cross(m0, m1)) * normal;
  return o;
}

const LIGHT_DIR = vec3f(0.4, 0.7, 0.6); // towards the light, world space
const AMBIENT = 0.15;

@fragment
fn fs(i: VSOut) -> @location(0) vec4f {
  let n = normalize(i.normal);
  let diffuse = max(dot(n, normalize(LIGHT_DIR)), 0.0);
  let rgb = u.color.rgb * (AMBIENT + (1.0 - AMBIENT) * diffuse);
  return toOutput(vec4f(rgb, u.color.a));
}
