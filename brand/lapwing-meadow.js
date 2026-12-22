/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * The brand scene: a meadow, a nest with three eggs, and the lapwing that leads
 * whoever is watching away from it. The pointer is the watcher:
 * - near the nest, the lapwing runs over, drops a wing as if it were broken and
 *   cries until the watcher follows it away (decoy);
 * - away from the nest, it keeps a sly eye on the watcher (on guard);
 * - when the pointer leaves, it goes back to the nest and sleeps (all clear).
 *
 * Kept light on purpose:
 * - No textures, no render targets, no shadow maps, no loaded models. Every shape
 *   is built in code from spheres, cones, tubes and two extruded outlines: 15
 *   geometries, under 40 draw calls. The eyes, the face,
 *   the feathers and the weave of the nest are drawn in the shaders.
 * - One small toon shader for everything solid; the ink outline is the same
 *   geometry drawn again, inflated and turned inside out.
 * - No multisampling. The interactive scene has a pixel budget, a 30 fps limit
 *   and a finite animation after each interaction. Fixed renders can opt into
 *   more detail for still images.
 * - The loop stops while the canvas is off screen or the tab is hidden, and with
 *   reduced motion one still frame is drawn.
 *
 * Usage:
 *   const scene = mountMeadow(canvas);               // live, follows the pointer
 *   const still = mountMeadow(canvas, { time: 2 });  // one frame, for images
 *   scene.dispose();                                 // frees the GPU memory at once
 */

import {
  BackSide,
  BufferAttribute,
  BufferGeometry,
  CatmullRomCurve3,
  CircleGeometry,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  ExtrudeGeometry,
  Group,
  Mesh,
  PerspectiveCamera,
  Plane,
  PlaneGeometry,
  Raycaster,
  Scene,
  ShaderMaterial,
  Shape,
  SphereGeometry,
  TorusGeometry,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';

// The palette, as sRGB. Shading picks between these, so they show as written.
export const PALETTE = {
  paper: '#f7f0e3', // the page
  ground: '#e9e4c6',
  ink: '#1d1a27', // outlines, crown, back
  inkLit: '#2a2537', // ink where the light falls
  white: '#fffdf7', // face and belly
  whiteShade: '#ddd6e4',
  wingGreen: '#2f6a58',
  wingBlue: '#36506f',
  wingPurple: '#57408a',
  beak: '#3a3444',
  cry: '#f4b23e',
  grass: '#9aa65a',
  grassShade: '#7d8a48',
  grassTip: '#b9c27a',
  nest: '#a87f50',
  nestShade: '#7d5a36',
  twig: '#6a4a2b',
  egg: '#efe3c8',
  eggShade: '#d3c3a1',
  speckle: '#7a6c52',
};

const rgb = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return new Vector3(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
};

/* ---------------------------------------------------------------- shaders */

const TOON_VERTEX = /* glsl */ `
  varying vec3 vN;
  varying vec3 vObj;
  varying vec3 vView;
  void main() {
    vObj = position;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vView = mv.xyz;
    vN = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * mv;
  }
`;

// MASK: 0 plain, 1 head (face patch and eyes), 2 body (belly), 3 egg (speckles),
// 4 nest (twigs), 5 wing (iridescent).
const TOON_FRAGMENT = /* glsl */ `
  uniform vec3 uLight;
  uniform vec3 uColor;
  uniform vec3 uShade;
  uniform vec3 uColor2;
  uniform vec3 uShade2;
  uniform vec3 uInk;
  uniform vec2 uLook;   // where the pupils look, in eye units
  uniform float uLid;   // 0 open, 1 shut
  uniform float uSly;   // how much the lower lid rises
  varying vec3 vN;
  varying vec3 vObj;
  varying vec3 vView;

  float aastep(float edge, float x) {
    float w = max(fwidth(x), 1e-4) * 0.75;
    return smoothstep(edge - w, edge + w, x);
  }
  float hash13(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.zyx + 31.32);
    return fract((p.x + p.y) * p.z);
  }
  float noise3(vec3 p) {
    vec3 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float n000 = hash13(i), n100 = hash13(i + vec3(1, 0, 0));
    float n010 = hash13(i + vec3(0, 1, 0)), n110 = hash13(i + vec3(1, 1, 0));
    float n001 = hash13(i + vec3(0, 0, 1)), n101 = hash13(i + vec3(1, 0, 1));
    float n011 = hash13(i + vec3(0, 1, 1)), n111 = hash13(i + vec3(1, 1, 1));
    return mix(mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
               mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y), f.z);
  }

  // One eye, drawn on the head in the eye's own flat coordinates q.
  // Returns (ink, white) coverage.
  vec2 eye(vec2 q) {
    vec2 e = q / vec2(0.31, 0.23);
    float ball = length(e) - 1.0;                       // the eye's outline
    float lidY = mix(0.95, -0.35, uLid) + 0.12 * e.x;   // upper lid, a little higher at the front
    float lowY = mix(-1.2, -0.45, uSly) + 0.25 * e.x * e.x;
    float open = max(ball, max(e.y - lidY, lowY - e.y));
    float edge = fwidth(open) * 0.75;
    float inside = smoothstep(edge, -edge, open);
    float rim = smoothstep(edge, -edge, open - 0.16) - inside;
    float lidLine = smoothstep(edge, -edge, abs(e.y - lidY) - 0.11) * smoothstep(edge, -edge, ball - 0.02);
    vec2 pq = e - uLook;
    float pupil = smoothstep(edge, -edge, length(pq) - 0.58) * inside;
    float shine = smoothstep(edge, -edge, length(pq - vec2(-0.2, 0.24)) - 0.17) * inside;
    // Shut: a soft curve where the eye was.
    float shut = smoothstep(0.55, 0.95, uLid);
    float sleepLine = smoothstep(edge * 2.0, 0.0, abs(e.y - 0.1 + 0.38 * (1.0 - e.x * e.x)) - 0.11) * step(abs(e.x), 0.95);
    float ink = max(max(rim, lidLine * (1.0 - shut)), pupil - shine);
    ink = mix(ink, sleepLine, shut);
    float white = (inside - pupil + shine) * (1.0 - shut);
    return vec2(clamp(ink, 0.0, 1.0), clamp(white, 0.0, 1.0));
  }

  void main() {
    vec3 n = normalize(vN);
    if (!gl_FrontFacing) n = -n;
    vec3 v = normalize(-vView);
    float ndl = dot(n, normalize(uLight));
    float lit = aastep(0.02, ndl);
    float m = 0.0;
    vec3 col1 = uColor, sh1 = uShade, col2 = uColor2, sh2 = uShade2;
    vec2 eyeInk = vec2(0.0);
    vec3 p = vObj;

    #if MASK == 1
      // The white face: a round patch on each cheek, under a black cap that
      // reaches the bill, above a black throat, as on a real lapwing.
      vec3 fl = normalize(vec3(0.38, -0.3, 0.87));
      float cheek = max(dot(p, fl), dot(p, vec3(fl.xy, -fl.z)));
      float crown = aastep(0.42, dot(p, normalize(vec3(-0.1, 1.0, 0.0))));
      m = aastep(0.5, cheek) * (1.0 - crown);
      // The eyes.
      float side = p.z >= 0.0 ? 1.0 : -1.0;
      vec3 ed = normalize(vec3(0.34, 0.08, 0.94 * side));
      if (dot(p, ed) > 0.8) {
        vec3 ux = normalize(vec3(1.0, 0.0, 0.0) - ed * dot(vec3(1.0, 0.0, 0.0), ed));
        vec3 uy = normalize(cross(ux, ed) * -side);
        eyeInk = eye(vec2(dot(p, ux), dot(p, uy)));
      }
    #elif MASK == 2
      m = aastep(0.24, dot(p, normalize(vec3(0.62, -0.78, 0.0))));
    #elif MASK == 3
      float s = noise3(p * 7.0 + 3.1) * 0.65 + noise3(p * 15.0) * 0.35;
      m = aastep(0.66, s);
    #elif MASK == 4
      // Woven twigs: short strokes round the bowl at two slants, broken up.
      float a = atan(p.y, p.x);
      float b = atan(p.z, length(p.xy) - 0.56);
      float wob = noise3(p * 7.0);
      float s1 = sin(a * 30.0 + b * 3.0 + wob * 3.0);
      float s2 = sin(a * 23.0 - b * 3.5 + 1.7 + wob * 3.0);
      float cut1 = step(0.42, noise3(vec3(a * 5.0, b * 2.0, 1.0)));
      float cut2 = step(0.5, noise3(vec3(a * 4.0, b * 2.5, 7.0)));
      m = max(aastep(0.7, s1) * cut1, aastep(0.76, s2) * cut2) * 0.9;
      col1 = mix(col1, col1 * 1.14, aastep(0.55, sin(a * 13.0 + b * 1.5 + wob * 4.0)) * 0.6);
    #elif MASK == 5
      // Iridescent: green at the shoulder to purple at the tips, and the hue
      // turns with the angle it is seen at.
      float u = clamp(-p.y * 0.85 - p.x * 0.25, 0.0, 1.0);
      u = clamp(u + 0.3 * (1.0 - abs(dot(n, v))) - 0.1, 0.0, 1.0);
      vec3 g = mix(vec3(${rgb(PALETTE.wingGreen).toArray().join(',')}), vec3(${rgb(PALETTE.wingBlue).toArray().join(',')}), smoothstep(0.0, 0.55, u));
      g = mix(g, vec3(${rgb(PALETTE.wingPurple).toArray().join(',')}), smoothstep(0.45, 1.0, u));
      col1 = g;
      sh1 = g * 0.68;
      // Feathers: a scalloped edge to the coverts, and short lines between the
      // long flight feathers, running in from the notches toward the wrist.
      vec2 wrist = vec2(-0.57, -0.29);
      float dl = 1e3;
      vec2 notches[5];
      notches[0] = vec2(-0.878, -0.908);
      notches[1] = vec2(-0.694, -1.031);
      notches[2] = vec2(-0.490, -1.061);
      notches[3] = vec2(-0.276, -1.041);
      notches[4] = vec2(-0.061, -0.959);
      for (int i = 0; i < 5; i++) {
        vec2 a = notches[i];
        vec2 b = a + normalize(wrist - a) * 0.34;
        vec2 pa = p.xy - a, ba = b - a;
        dl = min(dl, length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0)));
      }
      float covert = p.y + 0.5 + 0.18 * p.x - 0.035 * abs(sin(p.x * 14.0));
      float band = abs(covert) - 0.012;
      m = max(1.0 - aastep(0.014, dl), 1.0 - aastep(0.0, band)) * 0.6;
      col2 = uInk;
      sh2 = uInk;
      col1 = mix(col1, col1 * 1.18, aastep(0.0, covert) * 0.6);
      // A highlight along the leading edge, as in the logo.
      vec2 s0 = vec2(-0.08, -0.07), s1 = vec2(-0.5, -0.33);
      vec2 sa = p.xy - s0, sb = s1 - s0;
      float ds = length(sa - sb * clamp(dot(sa, sb) / dot(sb, sb), 0.0, 1.0));
      col1 = mix(col1, vec3(0.50, 0.75, 0.60), (1.0 - aastep(0.028, ds)) * 0.5);
    #elif MASK == 6
      // A folded wing, on a flattened sphere: green at the front, purple at the
      // tip, a scalloped edge to the coverts and the flight feathers behind.
      float u = clamp(0.55 - p.x * 0.5 + 0.2 * (1.0 - abs(dot(n, v))), 0.0, 1.0);
      vec3 g = mix(vec3(${rgb(PALETTE.wingGreen).toArray().join(',')}), vec3(${rgb(PALETTE.wingBlue).toArray().join(',')}), smoothstep(0.0, 0.55, u));
      g = mix(g, vec3(${rgb(PALETTE.wingPurple).toArray().join(',')}), smoothstep(0.45, 1.0, u));
      col1 = mix(g, g * 1.18, aastep(0.2, p.x - 0.06 * abs(sin(p.y * 8.0))) * 0.6);
      sh1 = g * 0.68;
      float covert = abs(p.x - 0.2 - 0.06 * abs(sin(p.y * 8.0))) - 0.025;
      float quill = abs(fract(p.y * 2.4 + 0.5) - 0.5);
      m = max(1.0 - aastep(0.0, covert), (1.0 - aastep(0.05, quill)) * aastep(0.45, -p.x)) * 0.6;
      col2 = uInk;
      sh2 = uInk;
      col1 = mix(col1, vec3(0.50, 0.75, 0.60), (1.0 - aastep(0.09, abs(p.y - 0.5))) * aastep(-0.1, p.x) * (1.0 - aastep(0.75, p.x)) * 0.5);
    #endif

    vec3 base = mix(mix(sh1, col1, lit), mix(sh2, col2, lit), m);
    base = mix(base, uInk, eyeInk.x);
    base = mix(base, vec3(1.0, 0.992, 0.969), eyeInk.y);
    gl_FragColor = vec4(base, 1.0);
  }
`;

// The ink outline: the same mesh, pushed out along its normals by a fixed
// number of screen pixels, with its front faces culled.
const OUTLINE_VERTEX = /* glsl */ `
  uniform float uOutline;
  attribute vec3 aOutlineNormal;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vec3 n = normalize(normalMatrix * aOutlineNormal);
    mv.xyz += n * uOutline * max(-mv.z, 0.1);
    gl_Position = projectionMatrix * mv;
  }
`;
const OUTLINE_FRAGMENT = /* glsl */ `
  uniform vec3 uInk;
  void main() { gl_FragColor = vec4(uInk, 1.0); }
`;

// Flat shapes that always face the camera: the cry, and the Zs of sleep.
const SPRITE_VERTEX = /* glsl */ `
  uniform vec2 uSize;
  uniform float uAngle;
  varying vec2 vP;
  void main() {
    vP = position.xy * uSize;
    vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    float s = sin(uAngle), c = cos(uAngle);
    mv.xy += mat2(c, s, -s, c) * vP;
    gl_Position = projectionMatrix * mv;
  }
`;
const SPRITE_FRAGMENT = /* glsl */ `
  uniform vec2 uSize;
  uniform vec3 uColor;
  uniform float uOpacity;
  uniform int uShape; // 0 a dash, 1 the letter z
  varying vec2 vP;
  float seg(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p - a, ba = b - a;
    return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0));
  }
  void main() {
    float d;
    if (uShape == 0) {
      float r = uSize.y * 0.5;
      d = seg(vP, vec2(-uSize.x * 0.5 + r, 0.0), vec2(uSize.x * 0.5 - r, 0.0)) - r * 0.92;
    } else {
      float h = uSize.y * 0.36, w = uSize.x * 0.32, r = uSize.y * 0.09;
      d = min(min(seg(vP, vec2(-w, h), vec2(w, h)), seg(vP, vec2(w, h), vec2(-w, -h))), seg(vP, vec2(-w, -h), vec2(w, -h))) - r;
    }
    float e = fwidth(d) * 0.75;
    float a = smoothstep(e, -e, d) * uOpacity;
    if (a < 0.01) discard;
    gl_FragColor = vec4(uColor, a);
  }
`;

// Soft round shapes on the ground: the meadow itself, and shadows.
const BLOB_VERTEX = /* glsl */ `
  varying vec2 vP;
  void main() {
    vP = position.xy;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const BLOB_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  uniform float uInner;
  varying vec2 vP;
  void main() {
    float r = length(vP);
    float a = (1.0 - smoothstep(uInner, 1.0, r)) * uOpacity;
    if (a < 0.003) discard;
    gl_FragColor = vec4(uColor, a);
  }
`;

// The meadow: opaque, fading to the colour of the page at its edge, so it can be
// drawn first and nothing that touches the ground is ever hidden by it.
const GROUND_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform vec3 uPaper;
  uniform float uInner;
  varying vec2 vP;
  void main() {
    float a = 1.0 - smoothstep(uInner, 1.0, length(vP));
    gl_FragColor = vec4(mix(uPaper, uColor, a), 1.0);
  }
`;

const GRASS_VERTEX = /* glsl */ `
  uniform float uTime;
  attribute float aH;
  attribute float aPhase;
  varying float vH;
  varying float vSide;
  void main() {
    vH = aH;
    vSide = aPhase;
    vec3 p = position;
    float sway = sin(uTime * 1.3 + aPhase * 6.2832 + p.x * 0.7) * 0.05 + sin(uTime * 2.1 + aPhase * 3.0) * 0.015;
    p.x += sway * aH * aH;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;
const GRASS_FRAGMENT = /* glsl */ `
  uniform vec3 uBase;
  uniform vec3 uShade;
  uniform vec3 uTip;
  varying float vH;
  varying float vSide;
  void main() {
    vec3 c = mix(uShade, uBase, smoothstep(0.0, 0.45, vH));
    c = mix(c, uTip, smoothstep(0.55, 1.0, vH) * step(0.5, fract(vSide * 7.0)));
    gl_FragColor = vec4(c, 1.0);
  }
`;

/* -------------------------------------------------------------- geometry */

// A tube that narrows from r0 to r1 along a curve: the crest's feathers.
function taperedTube(points, r0, r1, segments = 28, radial = 10) {
  const curve = new CatmullRomCurve3(points);
  const frames = curve.computeFrenetFrames(segments, false);
  const pos = [];
  const nor = [];
  const idx = [];
  const p = new Vector3();
  const n = new Vector3();
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    curve.getPointAt(t, p);
    const r = r0 + (r1 - r0) * Math.pow(t, 0.8);
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      n.copy(frames.normals[i]).multiplyScalar(Math.cos(a)).addScaledVector(frames.binormals[i], Math.sin(a));
      pos.push(p.x + n.x * r, p.y + n.y * r, p.z + n.z * r);
      nor.push(n.x, n.y, n.z);
    }
  }
  for (let i = 0; i < segments; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * (radial + 1) + j;
      const b = a + radial + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
  g.setIndex(idx);
  return g;
}

// A flat outline from the logo's SVG path (M, C and Z, one C per curve), as a Shape in units
// where the logo's head is one unit across, with y pointing up.
function shapeFromPath(d, ox, oy, k = 1 / 196) {
  const nums = d.match(/-?\d*\.?\d+/g).map(Number);
  const cmds = d.match(/[MCZ]/g);
  const shape = new Shape();
  let i = 0;
  const X = (x) => (x - ox) * k;
  const Y = (y) => -(y - oy) * k;
  for (const c of cmds) {
    if (c === 'M') {
      shape.moveTo(X(nums[i]), Y(nums[i + 1]));
      i += 2;
    } else if (c === 'C') {
      shape.bezierCurveTo(X(nums[i]), Y(nums[i + 1]), X(nums[i + 2]), Y(nums[i + 3]), X(nums[i + 4]), Y(nums[i + 5]));
      i += 6;
    }
  }
  return shape;
}

// Several indexed geometries with positions and normals, as one.
function mergeGeometries(list) {
  const pos = [];
  const nor = [];
  const idx = [];
  let offset = 0;
  for (const g of list) {
    pos.push(...g.attributes.position.array);
    nor.push(...g.attributes.normal.array);
    for (const i of g.index.array) idx.push(i + offset);
    offset += g.attributes.position.count;
  }
  const merged = new BufferGeometry();
  merged.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  merged.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
  merged.setIndex(idx);
  return merged;
}

// Normals for the outline: averaged over every copy of a point, so the inflated
// copy has no cracks where a mesh has hard edges.
function withOutlineNormals(geometry) {
  const pos = geometry.attributes.position;
  const nor = geometry.attributes.normal;
  const acc = new Map();
  const key = (i) => `${Math.round(pos.getX(i) * 1e4)},${Math.round(pos.getY(i) * 1e4)},${Math.round(pos.getZ(i) * 1e4)}`;
  for (let i = 0; i < pos.count; i++) {
    const k = key(i);
    const a = acc.get(k) || [0, 0, 0];
    a[0] += nor.getX(i);
    a[1] += nor.getY(i);
    a[2] += nor.getZ(i);
    acc.set(k, a);
  }
  const out = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const a = acc.get(key(i));
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    out[i * 3] = a[0] / l;
    out[i * 3 + 1] = a[1] / l;
    out[i * 3 + 2] = a[2] / l;
  }
  geometry.setAttribute('aOutlineNormal', new BufferAttribute(out, 3));
  return geometry;
}

// The logo's wing and tail, in its SVG coordinates.
const WING_PATH =
  'M252 244 C214 250 168 270 140 300 C116 326 80 372 56 404 C46 418 50 432 62 432 C70 432 76 428 80 422 C76 440 82 456 96 458 C106 460 112 454 116 446 C116 462 126 472 140 470 C150 468 154 460 156 452 C160 466 172 474 186 468 C196 464 198 456 198 448 C206 458 222 460 232 452 C240 446 242 438 240 432 C254 432 266 420 270 406 C280 380 284 350 280 320 C276 284 268 258 252 244 Z';
const TAIL_PATH = 'M128 280 C100 272 70 270 48 276 C36 280 34 296 44 300 C70 312 100 322 128 326 Z';

/* ---------------------------------------------------------------- scene */

const DEFAULTS = {
  time: null, // a number: draw that moment once, and do not animate
  pose: 'decoy', // the pose for a still frame, or before anyone moves the pointer
  pixelRatio: null, // null: chosen for the screen (see above); a number: exactly that many pixels per CSS pixel
  interactive: true,
  landscape: false, // the project demo supplies the ground and drives every pose
  reducedMotion: null, // null: follow prefers-reduced-motion
  // Where things stand on screen, as fractions of the canvas, by aspect ratio:
  // nest and bird across (from the left), the ground line down (from the top),
  // and the bird's height as a share of the canvas height.
  layout: (aspect) =>
    aspect < 0.9
      ? { nest: 0.17, bird: 0.6, ground: 0.79, size: 0.23 }
      : { nest: 0.22, bird: 0.66, ground: 0.84, size: Math.min(0.33, 0.22 * aspect) },
  pointerTarget: null, // the element whose pointer is the watcher; default: the canvas's parent
  paper: PALETTE.paper, // the colour of the page behind the canvas; the meadow fades into it
};

export function mountMeadow(canvas, options = {}) {
  const opts = { ...DEFAULTS, ...options };
  const reducedMotion =
    opts.reducedMotion ?? (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches);
  const still = typeof opts.time === 'number' || reducedMotion;

  let renderer;
  try {
    renderer = new WebGLRenderer({ canvas, antialias: false, alpha: true, stencil: false, powerPreference: 'low-power' });
  } catch (error) {
    return { ok: false, error, renderAt() {}, info: () => ({}), dispose() {} };
  }
  renderer.setClearColor(0x000000, 0);

  const scene = new Scene();
  const camera = new PerspectiveCamera(24, 1, 0.5, 200);
  const disposables = [];
  const keep = (x) => (disposables.push(x), x);

  const light = new Vector3(-0.35, 0.7, 0.8).normalize();
  const lightView = new Vector3();
  const ink = rgb(PALETTE.ink);
  const outlineUniform = { value: 0.004 };

  const toon = (mask, color, shade, color2 = color, shade2 = shade) =>
    keep(
      new ShaderMaterial({
        vertexShader: TOON_VERTEX,
        fragmentShader: TOON_FRAGMENT,
        defines: { MASK: mask },
        uniforms: {
          uLight: { value: lightView },
          uColor: { value: rgb(color) },
          uShade: { value: rgb(shade) },
          uColor2: { value: rgb(color2) },
          uShade2: { value: rgb(shade2) },
          uInk: { value: ink },
          uLook: { value: new Vector2(-0.35, 0.05) },
          uLid: { value: 0.3 },
          uSly: { value: 0.45 },
        },
      }),
    );
  const outlineMaterial = keep(
    new ShaderMaterial({
      vertexShader: OUTLINE_VERTEX,
      fragmentShader: OUTLINE_FRAGMENT,
      uniforms: { uOutline: outlineUniform, uInk: { value: ink } },
      side: BackSide,
    }),
  );
  // A mesh, and its outline as a child so it follows every move.
  const part = (geometry, material, outline = true) => {
    keep(geometry);
    const mesh = new Mesh(geometry, material);
    if (outline) {
      if (!geometry.attributes.aOutlineNormal) withOutlineNormals(geometry);
      const hull = new Mesh(geometry, outlineMaterial);
      hull.renderOrder = -1;
      mesh.add(hull);
    }
    return mesh;
  };

  const inkMat = toon(0, PALETTE.inkLit, PALETTE.ink);
  const headMat = toon(1, PALETTE.inkLit, PALETTE.ink, PALETTE.white, PALETTE.whiteShade);
  const bodyMat = toon(2, PALETTE.inkLit, PALETTE.ink, PALETTE.white, PALETTE.whiteShade);
  const wingMat = toon(5, PALETTE.wingGreen, PALETTE.wingGreen, PALETTE.ink, PALETTE.ink);
  const beakMat = toon(0, PALETTE.beak, PALETTE.ink);
  const eggMat = toon(3, PALETTE.egg, PALETTE.eggShade, PALETTE.speckle, PALETTE.speckle);
  const nestMat = toon(4, PALETTE.nest, PALETTE.nestShade, PALETTE.twig, PALETTE.twig);
  const nestInsideMat = toon(0, PALETTE.nestShade, PALETTE.twig);

  /* ---- the lapwing, facing +x, standing at the origin, about 2.3 units tall */
  const bird = new Group();
  const sphere = keep(still ? new SphereGeometry(1, 48, 32) : new SphereGeometry(1, 26, 18));
  withOutlineNormals(sphere);

  const bodyGroup = new Group();
  bodyGroup.position.set(0, 0.78, 0);
  bird.add(bodyGroup);
  const body = part(sphere, bodyMat);
  body.scale.set(0.74, 0.58, 0.56);
  bodyGroup.add(body);

  const tailShape = shapeFromPath(TAIL_PATH, 128, 303);
  const tailGeometry = new ExtrudeGeometry(tailShape, { depth: 0.1, bevelEnabled: true, bevelThickness: 0.04, bevelSize: 0.03, bevelSegments: 3, curveSegments: 12 });
  tailGeometry.translate(0, 0, -0.05);
  const tailPivot = new Group();
  tailPivot.position.set(-0.56, 0.06, 0);
  bodyGroup.add(tailPivot);
  const tail = part(tailGeometry, inkMat);
  tailPivot.add(tail);

  const headGroup = new Group();
  headGroup.position.set(0.42, 1.44, 0);
  bird.add(headGroup);
  const head = part(sphere, headMat);
  head.scale.setScalar(0.5);
  headGroup.add(head);

  // The crest: two long feathers swept back, curling up at the ends.
  const crestA = part(
    taperedTube([new Vector3(0.02, 0.42, 0.02), new Vector3(-0.28, 0.6, 0.03), new Vector3(-0.66, 0.64, 0.02), new Vector3(-0.9, 0.74, 0), new Vector3(-0.96, 0.92, -0.01)], 0.1, 0.012),
    inkMat,
    false,
  );
  const crestB = part(
    taperedTube([new Vector3(0.12, 0.44, -0.03), new Vector3(-0.06, 0.7, -0.03), new Vector3(-0.36, 0.84, -0.02), new Vector3(-0.56, 0.9, 0), new Vector3(-0.6, 1.06, 0.01)], 0.085, 0.01),
    inkMat,
    false,
  );
  const crest = new Group();
  crest.add(crestA, crestB);
  headGroup.add(crest);

  // The beak: two cones; the lower one opens to cry.
  const beakGroup = new Group();
  beakGroup.position.set(0.44, -0.04, 0);
  headGroup.add(beakGroup);
  const upperGeometry = new ConeGeometry(0.115, 0.36, 20, 1);
  upperGeometry.rotateZ(-Math.PI / 2);
  upperGeometry.translate(0.18, 0, 0);
  upperGeometry.scale(1, 0.72, 0.9);
  const upper = part(upperGeometry, beakMat);
  upper.position.y = 0.03;
  beakGroup.add(upper);
  const jaw = new Group();
  jaw.position.set(0.0, -0.02, 0);
  beakGroup.add(jaw);
  const lowerGeometry = new ConeGeometry(0.095, 0.3, 20, 1);
  lowerGeometry.rotateZ(-Math.PI / 2);
  lowerGeometry.translate(0.15, 0, 0);
  lowerGeometry.scale(1, 0.62, 0.8);
  const lower = part(lowerGeometry, beakMat);
  jaw.add(lower);

  // The wings. Folded, each lies along the body. In the act, the near one is
  // spread and dropped to the ground: the logo's wing, given a little depth.
  const foldedMat = toon(6, PALETTE.wingGreen, PALETTE.wingGreen, PALETTE.ink, PALETTE.ink);
  const folded = [0.5, -0.5].map((z) => {
    const wing = part(sphere, foldedMat);
    wing.position.set(-0.24, 0.2, z);
    wing.rotation.set(z > 0 ? -0.12 : 0.12, 0, 0.1);
    wing.scale.set(0.6, 0.27, 0.1);
    bodyGroup.add(wing);
    return wing;
  });
  const wingShape = shapeFromPath(WING_PATH, 252, 244);
  const wingGeometry = new ExtrudeGeometry(wingShape, { depth: 0.05, bevelEnabled: true, bevelThickness: 0.035, bevelSize: 0.03, bevelSegments: 3, curveSegments: 14 });
  wingGeometry.translate(0, 0, -0.025);
  const nearWing = new Group();
  nearWing.position.set(0.1, 1.19, 0.4);
  bird.add(nearWing);
  nearWing.add(part(wingGeometry, wingMat));

  // Legs: a thin shin and a long toe, from the hip down.
  const shinGeometry = new CylinderGeometry(0.034, 0.03, 0.34, 10);
  shinGeometry.translate(0, -0.17, 0);
  const toeGeometry = new CylinderGeometry(0.026, 0.02, 0.2, 8);
  toeGeometry.rotateZ(-Math.PI / 2);
  toeGeometry.translate(0.07, -0.34, 0);
  keep(shinGeometry);
  keep(toeGeometry);
  const legs = [0.14, -0.14].map((z, i) => {
    const hip = new Group();
    hip.position.set(i === 0 ? 0.36 : 0.16, 0.36, z);
    hip.add(new Mesh(shinGeometry, inkMat), new Mesh(toeGeometry, inkMat));
    bird.add(hip);
    return hip;
  });

  // The cry: three dashes in front of the beak.
  const spriteGeometry = keep(new PlaneGeometry(1, 1));
  const sprite = (shape, color, w, h) => {
    const material = keep(
      new ShaderMaterial({
        vertexShader: SPRITE_VERTEX,
        fragmentShader: SPRITE_FRAGMENT,
        uniforms: { uSize: { value: new Vector2(w, h) }, uAngle: { value: 0 }, uColor: { value: rgb(color) }, uOpacity: { value: 1 }, uShape: { value: shape } },
        transparent: true,
        depthWrite: false,
      }),
    );
    const mesh = new Mesh(spriteGeometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 5;
    return mesh;
  };
  const cries = [0, 1, 2].map(() => sprite(0, PALETTE.cry, 0.26, 0.075));
  cries.forEach((c) => scene.add(c));
  const zees = [0, 1, 2].map(() => sprite(1, PALETTE.ink, 0.22, 0.24));
  zees.forEach((z) => scene.add(z));

  // A soft shadow under the bird.
  const blobGeometry = keep(new CircleGeometry(1, 40));
  const blob = (color, opacity, inner) =>
    keep(
      new ShaderMaterial({
        vertexShader: BLOB_VERTEX,
        fragmentShader: BLOB_FRAGMENT,
        uniforms: { uColor: { value: rgb(color) }, uOpacity: { value: opacity }, uInner: { value: inner } },
        transparent: true,
        depthWrite: false,
      }),
    );
  const birdShadow = new Mesh(blobGeometry, blob(PALETTE.ink, 0.16, 0.25));
  birdShadow.rotation.x = -Math.PI / 2;
  birdShadow.renderOrder = 1;
  scene.add(birdShadow);
  scene.add(bird);

  /* ---- the nest, with three eggs */
  const nest = new Group();
  const ring = part(new TorusGeometry(0.56, 0.24, 20, 56), nestMat);
  ring.rotation.x = Math.PI / 2;
  ring.scale.set(1, 1, 0.8);
  ring.position.y = 0.17;
  nest.add(ring);
  const strawRand = mulberry32(11);
  const straws = [];
  for (let i = 0; i < 9; i++) {
    const t = (i / 9) * Math.PI * 2 + strawRand() * 0.5;
    const out = new Vector3(Math.cos(t), 0, Math.sin(t) * 0.8);
    const start = out.clone().multiplyScalar(0.62).setY(0.2 + strawRand() * 0.08);
    const side = new Vector3(-out.z, 0, out.x).multiplyScalar((strawRand() - 0.5) * 0.25);
    const mid = start.clone().addScaledVector(out, 0.16 + strawRand() * 0.06).add(side).setY(start.y + 0.07 + strawRand() * 0.06);
    const end = start.clone().addScaledVector(out, 0.3 + strawRand() * 0.12).addScaledVector(side, 2).setY(start.y + 0.02 + strawRand() * 0.12);
    straws.push(taperedTube([start, mid, end], 0.03, 0.008, 10, 6));
  }
  const strawMesh = part(mergeGeometries(straws), toon(0, '#c9a36b', '#94703f'), false);
  straws.forEach((g) => g.dispose());
  nest.add(strawMesh);
  const hollow = part(new CircleGeometry(0.6, 32), nestInsideMat, false);
  hollow.rotation.x = -Math.PI / 2;
  hollow.position.y = 0.2;
  nest.add(hollow);
  [
    [-0.2, 0.06, 0.6, 0.35],
    [0.18, 0.02, -0.5, -0.2],
    [0.0, -0.18, 0.1, 0.1],
  ].forEach(([x, z, tilt, turn]) => {
    const egg = part(sphere, eggMat);
    egg.scale.set(0.17, 0.22, 0.17);
    egg.position.set(x, 0.32, z);
    egg.rotation.set(turn, 0, tilt);
    nest.add(egg);
  });
  const nestShadow = new Mesh(blobGeometry, blob(PALETTE.ink, 0.14, 0.35));
  nestShadow.rotation.x = -Math.PI / 2;
  nestShadow.scale.set(1.05, 0.7, 1);
  nestShadow.position.y = 0.002;
  nest.add(nestShadow);
  scene.add(nest);

  /* ---- the meadow: a soft patch of ground and tufts of grass */
  const ground = new Mesh(
    blobGeometry,
    keep(
      new ShaderMaterial({
        vertexShader: BLOB_VERTEX,
        fragmentShader: GROUND_FRAGMENT,
        uniforms: { uColor: { value: rgb(PALETTE.ground) }, uPaper: { value: rgb(opts.paper) }, uInner: { value: 0.55 } },
        depthWrite: false,
      }),
    ),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.002;
  ground.renderOrder = -10;
  if (!opts.landscape) scene.add(ground);

  const grassMaterial = keep(
    new ShaderMaterial({
      vertexShader: GRASS_VERTEX,
      fragmentShader: GRASS_FRAGMENT,
      uniforms: { uTime: { value: 0 }, uBase: { value: rgb(PALETTE.grass) }, uShade: { value: rgb(PALETTE.grassShade) }, uTip: { value: rgb(PALETTE.grassTip) } },
      side: DoubleSide,
    }),
  );
  let grass = null;
  let rand = mulberry32(7);
  const buildGrass = (tufts) => {
    if (grass) {
      scene.remove(grass);
      grass.geometry.dispose();
    }
    const pos = [];
    const hs = [];
    const ph = [];
    const idx = [];
    for (const [tx, tz, scale] of tufts) {
      const blades = 6 + Math.floor(rand() * 4);
      for (let b = 0; b < blades; b++) {
        const lean = (rand() - 0.5) * 1.1;
        const height = (0.28 + rand() * 0.3) * scale;
        const width = 0.05 * scale;
        const bx = tx + (rand() - 0.5) * 0.3 * scale;
        const bz = tz + (rand() - 0.5) * 0.2;
        const phase = rand();
        const base = pos.length / 3;
        const steps = 4;
        for (let s = 0; s <= steps; s++) {
          const t = s / steps;
          const half = width * (1 - t) * 0.5 + 0.002;
          const x = bx + Math.sin(lean) * height * t * t;
          const y = Math.cos(lean * 0.6) * height * t;
          pos.push(x - half, y, bz, x + half, y, bz);
          hs.push(t, t);
          ph.push(phase, phase);
        }
        for (let s = 0; s < steps; s++) {
          const a = base + s * 2;
          idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
        }
      }
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
    g.setAttribute('aH', new BufferAttribute(new Float32Array(hs), 1));
    g.setAttribute('aPhase', new BufferAttribute(new Float32Array(ph), 1));
    g.setIndex(idx);
    grass = new Mesh(g, grassMaterial);
    grass.renderOrder = 2;
    scene.add(grass);
  };

  /* ---- layout: where the camera stands, and where the nest and the bird are */
  const stage = { nestX: -3, homeX: 1.5, minX: -1, maxX: 3, groundY: 0, unitsHigh: 8 };
  let viewW = 1;
  let viewH = 1;
  let pixelRatio = 1;
  let degraded = false;
  const MAX_PIXELS = opts.landscape ? 480000 : 1300000;
  const ratioFor = (w, h) => {
    if (typeof opts.pixelRatio === 'number') return opts.pixelRatio;
    const screen = globalThis.devicePixelRatio || 1;
    const budget = Math.sqrt(MAX_PIXELS / (w * h));
    return Math.min(budget, degraded ? 1 : Math.min(2, Math.max(1.5, screen)));
  };
  const resize = () => {
    viewW = Math.max(1, canvas.clientWidth);
    viewH = Math.max(1, canvas.clientHeight);
    pixelRatio = ratioFor(viewW, viewH);
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(viewW, viewH, false);
    const aspect = viewW / viewH;
    const L = typeof opts.layout === 'function' ? opts.layout(aspect) : opts.layout;
    // The bird is about 2.3 units tall: that fixes how many units the canvas is high.
    const unitsHigh = 2.3 / L.size;
    const halfH = unitsHigh / 2;
    const halfW = halfH * aspect;
    const fov = camera.fov * (Math.PI / 180);
    const distance = halfH / Math.tan(fov / 2);
    // The ground line (y = 0) sits at L.ground from the top.
    const lookY = (L.ground * 2 - 1) * halfH;
    const pitch = 0.07;
    camera.aspect = aspect;
    camera.position.set(0, lookY + Math.sin(pitch) * distance, Math.cos(pitch) * distance);
    camera.lookAt(0, lookY, 0);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    stage.width = 2 * halfW;
    const offset = state.x - stage.homeX;
    stage.nestX = (L.nest * 2 - 1) * halfW;
    stage.homeX = (L.bird * 2 - 1) * halfW;
    stage.minX = stage.nestX + 1.7;
    stage.maxX = Math.max(stage.homeX, halfW - 1.75);
    stage.unitsHigh = unitsHigh;
    nest.position.set(stage.nestX, 0, -0.2);
    ground.scale.set(halfW * 1.15, 2.2, 1);
    ground.position.set(0, -0.002, 0);
    // Grass: a tuft or two by the nest, the rest spread along the meadow.
    // The same seed every time, so a resize does not reshuffle it.
    rand = mulberry32(7);
    const tufts = [
      [stage.nestX - 0.85, 0.15, 1.1],
      [stage.nestX + 0.8, 0.35, 0.9],
      [stage.nestX - 0.3, -0.5, 0.8],
    ];
    for (let x = -halfW * 0.95; x < halfW * 0.95; x += 1.4 + rand() * 1.2) {
      if (Math.abs(x - stage.nestX) < 1.3 || Math.abs(x - stage.homeX) < 1.1) continue;
      tufts.push([x, -0.6 + rand() * 1.1, 0.6 + rand() * 0.5]);
    }
    buildGrass(tufts);
    // Outlines a fixed number of pixels wide, a little thicker on large canvases.
    const outlinePx = Math.min(4.2, Math.max(1.6, viewH * L.size * 0.012));
    outlineUniform.value = (outlinePx * 2 * Math.tan(fov / 2)) / viewH;
    lightView.copy(light).transformDirection(camera.matrixWorldInverse);
    if (sessionFrame) {
      placeSessionBird(sessionFrame);
    } else if (!state.placed) {
      state.x = stage.homeX;
      state.placed = true;
    } else {
      state.x = state.mode === 'sleep' ? stage.nestX + 0.05
        : Math.min(stage.maxX, Math.max(stage.minX, stage.homeX + offset));
    }
  };

  /* ---- behaviour */
  const state = {
    placed: false,
    x: 0,
    facing: 1, // +1 right, -1 left
    turn: 0, // the body's heading, eased
    mode: opts.pose, // 'decoy', 'guard' or 'sleep'
    display: opts.pose === 'decoy' ? 1 : 0, // how far into the broken-wing act
    sleep: opts.pose === 'sleep' ? 1 : 0,
    speed: 0,
    stride: 0,
    lookAt: new Vector3(4, 1.6, 6),
    look: new Vector3(4, 1.6, 6),
    blink: 0,
    nextBlink: 2,
    lift: 0,
    verticalSpeed: 0,
    lean: 0,
    wingSpeed: 0,
  };
  const pointer = { active: false, everActive: false, x: 0, y: 0, left: -1e9, moved: -1e9 };
  const raycaster = new Raycaster();
  const stagePlane = new Plane(new Vector3(0, 0, 1), 0);
  const hit = new Vector3();
  const scratchA = new Vector3();
  const scratchB = new Vector3();
  const ndc = new Vector2();
  let clock = 0;

  // The interactive poster above and the simulation have separate inputs.
  // A session pose is a pure sample, independent of pointer and frame history.
  let sessionFrame = opts.sessionFrame;
  const placeSessionBird = ({ x, distance, stride, active }) => {
    state.x = (x - 0.5) * stage.width;
    state.mode = active ? 'decoy' : 'guard';
    state.speed = 1.5 * stride;
    state.stride = distance * 2 * Math.PI;
    state.display = active ? 1 - 0.52 * stride : 0;
    state.lean = stride * Math.sin(state.stride);
    state.look.set(stage.nestX, 1.5 + 0.3 * stride, 6);
    time = 1.44 + distance / 0.75;
  };

  let approachUntil = -1;
  let leadUntil = -1;
  const decide = () => {
    if (clock < leadUntil) {
      // A tap is enough. Approach the eggs, then lead the watcher past home.
      state.mode = 'decoy';
      state.target = clock < approachUntil ? stage.minX : Math.min(stage.maxX, stage.homeX + 0.65);
      state.lookAt.set(stage.nestX, 1.1, 4);
    } else if (pointer.active && clock - pointer.moved < 1.2) {
      state.mode = 'guard';
      state.target = stage.homeX;
      state.lookAt.set(pointer.x, Math.max(0.6, pointer.y), 3.5);
    } else if (!opts.landscape && !pointer.active && pointer.everActive && clock - pointer.left > 2.5) {
      state.mode = 'sleep';
      state.target = stage.nestX + 0.05;
      state.lookAt.set(stage.nestX - 2, 0.6, 1);
    } else {
      state.mode = opts.pose;
      state.target = opts.pose === 'sleep' ? stage.nestX + 0.05 : stage.homeX;
      state.lookAt.set(state.x - 3, 1.7, 7);
    }
  };

  const ease = (current, target, rate, dt) => current + (target - current) * (1 - Math.exp(-rate * dt));

  const step = (dt) => {
    clock += dt;
    if (!still) decide();
    const goal = state.target ?? state.x;
    const gap = goal - state.x;
    const atNest = state.mode === 'sleep' && Math.abs(gap) < 0.05;
    const maxSpeed = state.mode === 'decoy' ? 5 : 3.5;
    // Damped horizontal spring, with a speed limit and momentum through turns.
    const acceleration = 54 * gap - 12 * state.speed;
    state.speed = Math.max(-maxSpeed, Math.min(maxSpeed, state.speed + acceleration * dt));
    state.x += state.speed * dt;
    state.lean = ease(state.lean, Math.max(-1, Math.min(1, acceleration / 26)), 12, dt);
    // Constant gravity between launch and foot contact. No energy added on landing.
    state.verticalSpeed -= 16 * dt;
    state.lift = Math.max(0, state.lift + state.verticalSpeed * dt);
    if (!state.lift) state.verticalSpeed = 0;
    if (Math.abs(state.speed) > 0.25) state.facing = Math.sign(state.speed);
    else if (state.mode === 'decoy' || atNest) state.facing = 1; // away from the nest, or settled on it
    else if (state.mode === 'guard') state.facing = pointer.active && clock - pointer.moved < 1.2
      ? Math.sign(pointer.x - state.x) || 1 : 1;
    state.turn = ease(state.turn, state.facing > 0 ? 0 : -Math.PI, 10, dt);
    state.stride += Math.abs(state.speed) * dt * 5.2;
    const settled = Math.abs(state.speed) < 0.3;
    const drop = state.mode === 'decoy' && state.facing > 0 ? (settled ? 1 : 0.46) : 0;
    state.wingSpeed += (110 * (drop - state.display) - 16 * state.wingSpeed) * dt;
    state.display = Math.min(1, Math.max(0, state.display + state.wingSpeed * dt));
    state.sleep = ease(state.sleep, atNest ? 1 : 0, 2.2, dt);
    state.look.lerp(state.lookAt, 1 - Math.exp(-dt * 6));
    // Blinks, now and then, while awake.
    if (clock > state.nextBlink) {
      state.blink = 1;
      state.nextBlink = clock + 2 + ((clock * 7.31) % 3.5);
    }
    state.blink = Math.max(0, state.blink - dt * 7);
  };

  const pose = (t) => {
    const d = state.display;
    const z = state.sleep;
    const moving = Math.min(1, Math.abs(state.speed) / 1.5);
    const stride = state.stride;
    bird.position.set(state.x, state.lift, 0);
    bird.rotation.y = state.turn;
    // Body: leans in to the act, sits down to sleep, bobs as it runs.
    const bob = Math.abs(Math.sin(stride)) * 0.06 * moving;
    bodyGroup.position.y = 0.78 - 0.07 * d - 0.36 * z + bob;
    bodyGroup.rotation.z = 0.26 + 0.12 * d - 0.2 * z - 0.08 * moving - 0.12 * state.facing * state.lean;
    bodyGroup.rotation.x = -0.1 * d;
    tailPivot.rotation.z = -0.15 * d + 0.12 * z + 0.05 * Math.sin(t * 2.2);
    tailPivot.scale.set(1, 1 + 0.35 * d, 1);
    // The near wing: folded along the body, or spread on the ground and trembling.
    // The spread wing grows out of the folded one as the act begins.
    const flutter = (Math.sin(t * 9.0) * 0.05 + Math.sin(t * 3.7) * 0.04) * d;
    const flop = Math.max(0, Math.sin(t * 1.15)) ** 8 * 0.22 * d;
    const spread = Math.min(1, Math.max(0, (d - 0.04) / 0.96));
    nearWing.visible = spread > 0.01;
    nearWing.position.y = 1.19 - 0.07 * d - 0.36 * z + bob;
    nearWing.rotation.set(-0.42 * spread + flutter - flop * 0.6, 0, -(1 - spread) * 1.2 + flop);
    nearWing.scale.setScalar(0.3 + 0.7 * spread);
    folded[0].visible = spread < 0.97;
    folded[0].scale.set(0.6 * (1 - spread), 0.27 * (1 - spread), 0.1);
    folded.forEach((w) => (w.rotation.z = 0.1 + 0.08 * Math.sin(stride * 2) * moving));
    // Legs: a run cycle, a shuffle while it performs, folded away in its sleep.
    legs.forEach((leg, i) => {
      const phase = stride + i * Math.PI;
      leg.rotation.z = Math.sin(phase) * 0.75 * moving + Math.sin(t * 2.4 + i * 3) * 0.08 * d;
      leg.position.y = 0.02 + 0.34 * Math.cos(leg.rotation.z) + Math.max(0, -Math.cos(phase)) * 0.1 * moving;
      leg.visible = z < 0.6;
    });
    // Head: follows the watcher, a little behind the body, and tucks in to sleep.
    headGroup.position.set(0.42 - 0.1 * z, 1.44 - 0.1 * d - 0.5 * z + bob * 1.2, 0);
    const local = bird.worldToLocal(hit.copy(state.look));
    local.sub(headGroup.position);
    const yaw = Math.max(-0.55, Math.min(0.55, Math.atan2(-local.z, local.x) * 0.35));
    const pitch = Math.max(-0.35, Math.min(0.4, Math.atan2(local.y, Math.hypot(local.x, local.z)) * 0.6));
    headGroup.rotation.set(0, (1 - z) * yaw + z * 0.5, (1 - z) * pitch - 0.25 * z + Math.sin(t * 1.7) * 0.03 * (1 - z));
    crest.rotation.z = Math.sin(t * 2.1) * 0.05 + Math.sin(stride) * 0.06 * moving - 0.18 * state.lean;
    // Crying: two quick notes, then a pause. Peewit!
    const cycle = (t * 0.75) % 1;
    const note = Math.max(Math.exp(-(((cycle - 0.08) / 0.05) ** 2)), Math.exp(-(((cycle - 0.24) / 0.07) ** 2)));
    const cry = (opts.landscape ? 0.68 + 0.32 * note : note) * d * (1 - z);
    jaw.rotation.z = -0.5 * cry - 0.04;
    // Eyes: sly while it performs, narrowed on guard, shut in sleep.
    const lid = Math.max(state.blink, z, 0.28 * d + 0.38 * (state.mode === 'guard' ? 1 - d : 0));
    headMat.uniforms.uLid.value = Math.min(1, lid);
    headMat.uniforms.uSly.value = 0.35 + 0.3 * d;
    headMat.uniforms.uLook.value.set(-0.3 * (1 - z), 0.06);
    // The cry, drawn in front of the beak, facing the camera.
    beakGroup.updateWorldMatrix(true, false);
    const tip = hit.set(0.44, -0.01, 0).applyMatrix4(beakGroup.matrixWorld);
    const a = scratchA.copy(tip).project(camera);
    const b = scratchB.set(0, 0, 0).applyMatrix4(beakGroup.matrixWorld).project(camera);
    const angle = Math.atan2((a.y - b.y) / camera.aspect, a.x - b.x);
    cries.forEach((c, i) => {
      const spread = (i - 1) * 0.62;
      const dir = angle + spread;
      const dist = 0.06 + 0.08 * cry;
      const ux = Math.cos(dir);
      const uy = Math.sin(dir);
      // Move the dash out along its direction, in the camera's plane.
      c.position.copy(tip).add(scratchA.set(ux, uy, 0).applyQuaternion(camera.quaternion).multiplyScalar(dist + 0.1));
      c.material.uniforms.uAngle.value = dir;
      c.material.uniforms.uOpacity.value = Math.min(1, cry * 1.6);
      c.material.uniforms.uSize.value.set(0.12 + 0.16 * cry, 0.075);
      c.visible = cry > 0.02;
    });
    // Sleep: Zs float up from the head.
    zees.forEach((zz, i) => {
      const k = (t * 0.35 + i / 3) % 1;
      headGroup.updateWorldMatrix(true, false);
      zz.position.set(0.35, 0.55, 0).applyMatrix4(headGroup.matrixWorld);
      zz.position.x += 0.55 * k + 0.06 * Math.sin(k * 6 + i);
      zz.position.y += 0.55 * k;
      const s = 0.55 + 0.45 * k;
      zz.material.uniforms.uSize.value.set(0.22 * s, 0.24 * s);
      zz.material.uniforms.uOpacity.value = z * Math.sin(Math.PI * k);
      zz.visible = z > 0.05;
    });
    birdShadow.position.set(state.x + 0.05, 0.001, 0);
    birdShadow.scale.set(0.95 + 0.25 * d - state.lift * 0.4, 0.45, 1);
    birdShadow.material.uniforms.uOpacity.value = (opts.landscape ? 0.35 : 0.16) / (1 + 2 * state.lift);
    birdShadow.visible = z < 0.5;
    grassMaterial.uniforms.uTime.value = t;
  };

  /* ---- the loop */
  let running = false;
  let disposed = false;
  let awakeUntil = 2.3;
  let lost = false;
  let onScreen = true;
  let last = 0;
  let time = typeof opts.time === 'number' ? opts.time : 0;
  const draw = () => {
    if (!lost && !disposed) renderer.render(scene, camera);
  };
  let frames = 0;
  let late = 0;
  const frame = (now) => {
    const raw = last ? (now - last) / 1000 : 0;
    if (last && raw < 1 / 30 - 0.001) return;
    const dt = Math.min(raw, 0.1);
    last = now;
    time += dt;
    // Substep the springs even on a slow frame.
    const n = Math.max(1, Math.ceil(dt * 90));
    for (let i = 0; i < n; i++) step(dt / n);
    pose(time);
    draw();
    if (clock >= awakeUntil) update();
    // If frames keep coming late, draw at a lower resolution, once.
    if (!degraded && raw > 0) {
      frames++;
      if (raw > 0.052) late++;
      if (frames === 36) {
        if (late > 22) {
          degraded = true;
          resize();
        }
        frames = 0;
        late = 0;
      }
    }
  };
  const update = () => {
    const should = !opts.landscape && !disposed && !still && !lost && onScreen && !document.hidden && clock < awakeUntil;
    if (should === running) return;
    running = should;
    last = 0;
    renderer.setAnimationLoop(should ? frame : null);
  };

  const wake = (seconds) => {
    awakeUntil = Math.max(awakeUntil, clock + seconds);
    update();
  };
  const distract = (approach = false) => {
    if (still || disposed) return;
    if (approach) {
      approachUntil = clock + Math.min(2.6, 0.48 + Math.abs(state.x - stage.minX) / 5);
      leadUntil = approachUntil + 1.65;
    } else if (clock >= leadUntil) {
      leadUntil = clock + 0.7;
    }
    if (!state.lift) state.verticalSpeed = 2.8;
    wake(leadUntil - clock + 1.25);
  };
  const target = opts.pointerTarget ?? canvas.parentElement ?? canvas;
  const onPointer = (event) => {
    const r = canvas.getBoundingClientRect();
    ndc.set(((event.clientX - r.left) / r.width) * 2 - 1, -(((event.clientY - r.top) / r.height) * 2 - 1));
    raycaster.setFromCamera(ndc, camera);
    if (!raycaster.ray.intersectPlane(stagePlane, hit)) return;
    const near = Math.hypot(hit.x - stage.nestX, hit.y - 0.3) < 1.35;
    if (near && clock >= leadUntil) distract(true);
    pointer.active = true;
    pointer.everActive = true;
    pointer.x = hit.x;
    pointer.y = hit.y;
    pointer.moved = clock;
    wake(2.5);
  };
  const onLeave = () => {
    pointer.active = false;
    pointer.left = clock;
    wake(opts.landscape ? 2 : 6 + Math.abs(state.x - stage.nestX) / 3.5);
  };
  if (opts.interactive && !still && !opts.landscape) {
    target.addEventListener('pointermove', onPointer, { passive: true });
    target.addEventListener('pointerdown', onPointer, { passive: true });
    target.addEventListener('pointerleave', onLeave, { passive: true });
  }

  const onVisibility = () => update();
  document.addEventListener('visibilitychange', onVisibility);
  const onLost = (event) => {
    event.preventDefault();
    lost = true;
    update();
  };
  const onRestored = () => {
    lost = false;
    resize();
    pose(time);
    draw();
    update();
  };
  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);

  let resizeQueued = false;
  const resizeObserver = new ResizeObserver(() => {
    if (resizeQueued) return;
    resizeQueued = true;
    requestAnimationFrame(() => {
      resizeQueued = false;
      if (disposed || (viewW === canvas.clientWidth && viewH === canvas.clientHeight)) return;
      resize();
      if (!running) {
        pose(time);
        draw();
      }
    });
  });
  resizeObserver.observe(canvas);
  const intersection = new IntersectionObserver(([entry]) => {
    onScreen = entry.isIntersecting;
    update();
  });
  intersection.observe(canvas);

  resize();
  // Settle into the opening pose before the first frame.
  state.target = state.mode === 'sleep' ? stage.nestX + 0.05 : stage.homeX;
  if (state.mode === 'sleep') state.x = stage.nestX + 0.05;
  state.lookAt.set(state.x - 3, 1.7, 7);
  if (!sessionFrame) state.look.copy(state.lookAt);
  pose(time);
  draw();
  update();

  return {
    ok: true,
    showSession(frame) {
      if (!opts.landscape || disposed) return;
      sessionFrame = frame;
      placeSessionBird(frame);
      pose(time);
      draw();
    },
    renderAt(t) {
      time = t;
      pose(time);
      draw();
    },
    info: () => ({
      running,
      frames: renderer.info.render.frame,
      geometries: renderer.info.memory.geometries,
      textures: renderer.info.memory.textures,
      calls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      pixelRatio: renderer.getPixelRatio(),
      canvas: [canvas.width, canvas.height],
      degraded,
    }),
    dispose() {
      if (disposed) return;
      disposed = true;
      renderer.setAnimationLoop(null);
      running = false;
      resizeObserver.disconnect();
      intersection.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      target.removeEventListener('pointermove', onPointer);
      target.removeEventListener('pointerdown', onPointer);
      target.removeEventListener('pointerleave', onLeave);
      if (grass) grass.geometry.dispose();
      for (const d of disposables) d.dispose();
      renderer.dispose();
      // Preserve a reusable canvas for reduced-motion changes and bfcache restores.
      if (!opts.landscape) renderer.forceContextLoss();
    },
  };
}

// A small seeded generator, so every render shows the same meadow.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
