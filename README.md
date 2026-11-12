# CS405 Project 1 — Transformations, Projection & Curves from Paintings

Student: Sümer Fatih Özoral 32546
Painting: Şevket Dağ — *II. Selim Türbesi Kapısı*

One WebGPU application: the painting hangs in the scene as a textured quad, with
transformed objects and a scene graph in front of it, an orbiting camera with an
inspection view, and curves traced over the arch and curtain above the door.

## Running

Requirements: **Node.js 20.19+** and a browser with WebGPU — current Chrome or
Edge, Safari 26+, or Firefox 141+ on Windows.

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests for the maths (src/math, src/scene/node.js)
```

## Controls

### Mouse (on the canvas)

| Action | Effect |
|---|---|
| Left-drag on empty space | Orbit the **main** camera around its target (horizontal = yaw, vertical = pitch, pitch limited to ±89°). Works in both views. |
| Left-press on a control point, then drag | Move that point in the plane of the painting (a point is picked if it is within 12 px; only points that are currently drawn can be picked). |
| Wheel | Zoom the main camera: perspective changes the distance to the target (5 × near … 20); orthographic changes the visible height (0.2 … 10). |

Dragging a Bézier point keeps the curve C¹: moving a joint (P3, P6) moves both
neighbouring handles with it; moving a handle next to a joint (P2/P4, P5/P7)
mirrors the other one through the joint.

### Panel

The panel starts with a readout of frame time (ms and fps), CPU time per frame,
and the number of draw calls and vertices submitted per frame.

**Painting**
- `painting` — choose the painting (also sets `?painting=<id>` in the URL).
- `export Bézier JSON` — download the piecewise Bézier as `curve.json`.
- `export Catmull–Rom JSON` — download the Catmull–Rom points as `curve-catmull-rom.json`.

**Camera**
- Status line — which camera is being looked through and its projection.
- `view` — `main` (the orbit camera) or `inspection` (a fixed camera that shows the main camera's frustum).
- `projection` — `perspective` or `orthographic` for the main camera.
- Readout — eye, target, vertical fov, near and far of the main camera.
- `near` (0.01 … 1), `far` (1 … 100) — the main camera's clipping planes.

**Debug**
- `debug axes` — draw every scene-graph node's local axes (x red, y green, z blue).
- `frustum` — draw the main camera's frustum (yellow) in the inspection view.

**Part A**
- `T·R·S order` — build the doormat as M = T·R·S (on) or M = S·R·T (off).
- Readout — both matrices of the doormat, with the active one marked.
- Right column: `x`, `y`, `z` (translation), `angle x`, `angle y` (radians), `scale x`, `scale y`, `scale z`.

**Part B**
- Readout — the scene-graph tree, indented by depth.
- `pause door` — freeze the door and knocker animation; the readout below shows the joint angles (leaf θ, knocker φ, radians) and the `left knocker` node's local and world matrices.

**Part D**
- `Bézier curve` — show the 3-segment C¹ Bézier (orange).
- `control polygon` — show the Bézier control polygon (grey) and its points (white; the computed C¹ handles P4 and P7 in blue).
- `Catmull–Rom` — show the Catmull–Rom curve and its points (green).
- `de Casteljau` — show the de Casteljau construction for one segment.
- `segment` (0 … 2), `t` (0 … 1) — which segment and parameter the construction uses.
- `animate along curve` — move the bird along the Bézier (off: it stays where it is).
- `speed` — how fast the bird moves (fraction of the curve per second).

**View**
- `reset` — put everything back to its starting state: main camera, view, all
  objects and sliders, the door animation, debug toggles, the curves and the bird.
- Note — how sRGB output is handled on this browser.

## What is where

- **Part A** — Three boxes standing on a stone `floor` that continues the painted
  one: two marble columns either side of the door and a doormat. The doormat spins and
  switches between T·R·S and S·R·T; the right column is driven by the sliders.
- **Part B** — A door in front of the painted one: `door frame` (drawn as the lintel)
  → `left leaf` / `right leaf`, which open towards the viewer on their hinges →
  `left knocker` / `right knocker`, which swing on each leaf. Every object is a node
  under one `root`.
- **Part C** — Orbit/zoom with the mouse, perspective/orthographic switch, and the
  `inspection` view with the main camera's frustum drawn in yellow.
- **Part D** — A piecewise Bézier along the pointed arch above the door and a
  Catmull–Rom curve along the lower fold of the gathered curtain, draggable control
  points, the de Casteljau construction, and a small box (`bird`) that follows the
  Bézier, turned along its tangent.

## Project structure

```
src/
  main.js              wiring, camera controls, picking input, render loop
  config.js            list of paintings and the default one
  math/
    vec3.js            3-component vector operations
    mat4.js            4×4 matrices: transforms, rigid inverse, lookAt, projections
    curves.js          Bézier, de Casteljau, C¹ piecewise curve, Catmull–Rom
    todo.js            NotImplemented helper used by the starter
  scene/
    scene.js           objects, scene graph, animation, Part A/B/D panels
    node.js            SceneNode: local/world transforms and traversal
    camera.js          main and inspection cameras, P · V
    frustum.js         line drawing of the main camera's frustum
    curveLayer.js      curve control points, C¹ handles, curve drawing
    picking.js         projecting points to the screen, mouse ray ∩ painting plane
    curveExport.js     curve → JSON, file download
    geometry.js        cube and axes vertex data
  render/
    gpu.js             WebGPU device, canvas, sRGB output, resize
    renderer.js        one render pass per frame with depth; draw/vertex counter
    painting.js        the painting as a textured quad
    shader.js          shader creation with the shared colour helpers
    texture.js         image → sRGB texture with mipmaps
    shaders/           colour.wgsl, painting.wgsl, mesh.wgsl (lit boxes), lines.wgsl (coloured lines)
  ui/
    panel.js           control panel (folders, toggles, sliders, readouts)
    stats.js           frame-time and vertex readout
    input.js           pointer events on the canvas
    style.css          page and panel style
tests/                 unit tests (node --test)
```

## Conventions

- Matrices are `Float32Array(16)` in **column-major** order (element (r, c) at `c*4 + r`),
  column vectors: p′ = M · p.
- Object matrices are built as **M = T·R·S** (scale first, then rotate, then translate).
- Angles are in **radians**; the world is right-handed; the camera looks down −z.
- Projections use **WebGPU depth**: z ∈ [0, 1] after the divide (near → 0, far → 1).
- Colours are computed in linear RGB; shaders return `toOutput(colour)`.

## Deliverables

- `curve.json` and `curve-catmull-rom.json` — the exported curves: painting id,
  kind, and control points in normalised painting coordinates (u, v ∈ [0, 1],
  origin top-left, v down), as Bézier segments of 4 points or a list of Catmull–Rom points.
- `report.pdf` — the report.
- Git tag `project1-final` marks the submitted version.
