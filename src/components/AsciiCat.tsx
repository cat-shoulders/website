import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";

/*
 * A procedural cat walking around a laptop on a desk, drawn as ASCII.
 * Same idea as ASCII Lab (sapozhkov/ascii-lab-public, 01-clownfish): a 3D scene
 * is projected onto a grid of 12x18 px character cells. Every cell belongs to one
 * object (class + id), and each class picks glyphs its own way:
 *   cat      dense letters by brightness, | - / \ along its outline
 *   room     sparse fill glyphs, line glyphs along every object's outline
 *   glow     dense letters (laptop screen, window, lamp bulb)
 *   empty    dust motes floating in the lamp light
 *
 * Passes: scene (class and id packed in alpha) -> one pixel per cell -> glyph shader.
 */

const CW = 12; // cell width in px
const CH = 18; // cell height in px
const SS = 4; // scene samples per cell side

const RAMP = "$QB%8&0#@oauenjzt[]{}<>rcvx+=1il!;:,"; // heaviest first, same as ASCII Lab
const FILL = ".::;;ioo08"; // light fill for the room, same as ASCII Lab
const EXTRA = "*+|-/\\~";
const GLYPHS = RAMP + FILL + EXTRA;
const FILL_BASE = RAMP.length;
const EXTRA_BASE = RAMP.length + FILL.length;
const idx = (ch: string) => EXTRA_BASE + EXTRA.indexOf(ch);

const SPEED = 0.44; // world units per second along the path (matches the stride, so feet do not slide)
const TURN_RATE = 10; // largest heading change in radians per second, so the cat turns smoothly at the ends of the path
const CAT_LENGTH = 0.7; // longest side of the cat, in world units
const CAM_DISTANCE = 5.2; // camera distance from the scene centre; smaller is closer

const CLASS = { empty: 0, room: 1, cat: 2, glow: 3 };
// Object ids inside the room class. Neighbouring objects with different ids get an outline.
const ID = {
  floor: 0, wall: 1, frame: 2, shelf: 3, bookA: 4, bookB: 5, picture: 6, deskTop: 7,
  deskBody: 8, laptopBase: 9, laptopLid: 10, propA: 11, propB: 12, leaves: 13, propC: 14,
};

// ---------------------------------------------------------------- scene shaders

const LIGHTING = /* glsl */ `
  uniform vec3 camPos;
  uniform vec3 keyDir;
  uniform vec3 keyCol;
  uniform vec3 fillDir;
  uniform vec3 fillCol;
  uniform vec3 ambient;
  uniform vec3 lampPos;
  uniform vec3 lampCol;
  uniform vec3 screenPos;
  uniform vec3 screenCol;
  uniform vec3 fogColor;
  uniform float time;
`;

const MESH_VERT = /* glsl */ `
  #include <skinning_pars_vertex>
  varying vec3 vN;
  varying vec3 vW;
  varying vec2 vUv;
  void main() {
    #include <beginnormal_vertex>
    #include <skinbase_vertex>
    #include <skinnormal_vertex>
    #include <begin_vertex>
    #include <skinning_vertex>
    vec4 w = modelMatrix * vec4(transformed, 1.);
    vW = w.xyz;
    vUv = uv;
    vN = normalize(transpose(inverse(mat3(modelMatrix))) * objectNormal);
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;

const MESH_FRAG = /* glsl */ `
  ${LIGHTING}
  uniform vec3 color;
  uniform vec3 color2;
  uniform float pattern;
  uniform float cls;
  uniform float oid;
  uniform float unlit;
  uniform float rimK;
  uniform float fogK;
  uniform sampler2D map;
  uniform float hasMap;
  varying vec3 vN;
  varying vec3 vW;
  varying vec2 vUv;

  float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

  vec3 surface() {
    if (pattern < .5) return hasMap > .5 ? texture2D(map, vUv).rgb : color;
    if (pattern < 1.5) {
      // wood planks running along x
      float w = .42;
      float row = floor(vW.z / w);
      float f = fract(vW.z / w);
      float cutX = vW.x + h21(vec2(row, 1.)) * 3.;
      float seg = floor(cutX / 1.3);
      vec3 c = mix(color, color2, h21(vec2(row, seg)));
      float seam = step(f, .05);
      float joint = step(fract(cutX / 1.3), .015);
      return c * (1. - .45 * seam) * (1. - .3 * joint);
    }
    if (pattern < 2.5) {
      // wallpaper stripes
      return mix(color, color2, step(.5, fract(vW.x * 1.2)));
    }
    if (pattern < 3.5) {
      // keyboard keys
      vec2 k = fract(vUv * vec2(15., 6.));
      float key = step(.1, k.x) * step(k.x, .92) * step(.12, k.y) * step(k.y, .9);
      return mix(color2, color, key);
    }
    if (pattern < 4.5) {
      // screen: scrolling lines of code
      float y = (1. - vUv.y) * 22. + time * .9;
      float r = floor(y);
      float fy = fract(y);
      float len = .15 + .8 * h21(vec2(r, 3.));
      float indent = floor(h21(vec2(r, 5.)) * 3.) * .06 + .05;
      float x = vUv.x;
      float line = step(indent, x) * step(x, indent + len * .85) * step(.2, fy) * step(fy, .8);
      float word = step(.28, fract(x * 16. + h21(vec2(r, 7.)) * 4.));
      float hue = h21(vec2(r, 9.));
      vec3 txt = mix(vec3(.55, .85, 1.), vec3(.95, .8, .45), step(.7, hue));
      txt = mix(txt, vec3(.6, 1., .7), step(.88, hue));
      return color + txt * line * word;
    }
    // window: night sky, stars, moon, dark cross bars
    vec2 p = vUv;
    vec3 c = mix(vec3(.02, .03, .1), vec3(.07, .11, .27), p.y);
    float star = step(.985, h21(floor(p * vec2(26., 22.)))) * (.5 + .5 * sin(time * 2. + h21(floor(p * vec2(26., 22.))) * 20.));
    float moon = smoothstep(.12, .1, length((p - vec2(.68, .68)) * vec2(1., 1.1)));
    c += star * .7 + moon * vec3(.9, .9, .75);
    float bar = max(step(abs(p.x - .5), .02), step(abs(p.y - .5), .02));
    return mix(c, vec3(.2, .12, .07), bar);
  }

  vec3 pointLight(vec3 pos, vec3 col, vec3 n) {
    vec3 d = pos - vW;
    float dist = length(d);
    return col * max(dot(n, d / dist), 0.) / (1. + .28 * dist * dist);
  }

  void main() {
    vec3 n = normalize(vN);
    if (!gl_FrontFacing) n = -n;
    vec3 v = normalize(camPos - vW);
    vec3 base = surface();
    vec3 light = ambient + keyCol * max(dot(n, keyDir), 0.) + fillCol * max(dot(n, fillDir), 0.)
               + pointLight(lampPos, lampCol * (1. + .03 * sin(time * 7.)), n) + pointLight(screenPos, screenCol, n);
    vec3 lit = base * light + rimK * pow(1. - max(dot(n, v), 0.), 3.) * vec3(.9, .8, .6);
    vec3 col = mix(lit, base, unlit);
    col = mix(col, fogColor, 1. - exp(-length(camPos - vW) * fogK));
    gl_FragColor = vec4(col, (cls * 16. + oid) / 64.);
  }
`;

// ---------------------------------------------------------------- screen shaders

const QUAD_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0., 1.);
  }
`;

// One pixel per cell: the class that covers most of the cell, then its most common id,
// and the mean colour of that id. Alpha keeps (class * 16 + id) / 64.
const CELL_FRAG = /* glsl */ `
  uniform sampler2D tScene;
  uniform vec2 cells;
  varying vec2 vUv;
  void main() {
    vec2 cell = floor(vUv * cells);
    float cnt[4] = float[4](0., 0., 0., 0.);
    for (int j = 0; j < SS; j++) {
      for (int i = 0; i < SS; i++) {
        vec2 o = (vec2(float(i), float(j)) + .5) / float(SS);
        float code = floor(texture2D(tScene, (cell + o) / cells).a * 64. + .5);
        cnt[int(clamp(floor(code / 16.), 0., 3.))] += 1.;
      }
    }
    float pick = 1.;
    if (cnt[2] >= 3.) pick = 2.;        // the cat wins a cell from a few samples, so thin legs survive
    else if (cnt[3] >= 6.) pick = 3.;
    else if (cnt[1] + cnt[3] + cnt[2] < .5) pick = 0.;

    float ic[16] = float[16](0., 0., 0., 0., 0., 0., 0., 0., 0., 0., 0., 0., 0., 0., 0., 0.);
    vec3 isum[16] = vec3[16](vec3(0.), vec3(0.), vec3(0.), vec3(0.), vec3(0.), vec3(0.), vec3(0.), vec3(0.),
                             vec3(0.), vec3(0.), vec3(0.), vec3(0.), vec3(0.), vec3(0.), vec3(0.), vec3(0.));
    for (int j = 0; j < SS; j++) {
      for (int i = 0; i < SS; i++) {
        vec2 o = (vec2(float(i), float(j)) + .5) / float(SS);
        vec4 s = texture2D(tScene, (cell + o) / cells);
        float code = floor(s.a * 64. + .5);
        float cl = floor(code / 16.);
        if (cl == pick) {
          int id = int(clamp(code - cl * 16., 0., 15.));
          ic[id] += 1.;
          isum[id] += s.rgb;
        }
      }
    }
    int best = 0;
    float bestN = 0.;
    for (int k = 0; k < 16; k++) {
      if (ic[k] > bestN) { bestN = ic[k]; best = k; }
    }
    vec3 rgb = bestN > 0. ? isum[best] / bestN : vec3(0.);
    float code = pick == 0. ? 0. : pick * 16. + float(best);
    gl_FragColor = vec4(rgb, code / 64.);
  }
`;


const ASCII_FRAG = /* glsl */ `
  uniform sampler2D tCell;
  uniform sampler2D tAtlas;
  uniform vec2 cells;
  uniform vec2 cellPx;
  uniform float time;
  varying vec2 vUv;

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float lum(vec3 c) { return dot(c, vec3(.299, .587, .114)); }
  vec4 cellAt(vec2 c) { return texture2D(tCell, (clamp(c, vec2(0.), cells - 1.) + .5) / cells); }
  float codeAt(vec2 c) { return floor(cellAt(c).a * 64. + .5); }
  float clsOf(float k) { return floor(k / 16.); }
  float isCat(vec2 c) { return clsOf(codeAt(c)) == 2. ? 1. : 0.; }
  // same object, or the cat (the cat draws its own outline)
  float same(vec2 c, float k) { float o = codeAt(c); return (o == k || clsOf(o) == 2.) ? 1. : 0.; }
  float eqCode(vec2 c, float k) { return codeAt(c) == k ? 1. : 0.; }

  // Which of | - / \\ lies closest to the outline direction on screen, judged in pixels.
  float lineGlyph(vec2 gradient) {
    vec2 t = vec2(-gradient.y, gradient.x);
    vec2 tp = vec2(t.x * cellPx.x, -t.y * cellPx.y);
    float ax = abs(tp.x), ay = abs(tp.y);
    if (ay > 2. * ax) return IDX_LINE;
    if (ax > 2. * ay) return IDX_LINE + 1.;
    return tp.x * tp.y < 0. ? IDX_LINE + 2. : IDX_LINE + 3.;
  }

  vec3 inkOf(vec3 c) {
    float peak = max(max(c.r, c.g), max(c.b, .1));
    vec3 chroma = clamp(c / peak, 0., 1.);
    return clamp(mix(vec3(lum(chroma)), chroma, 1.35), 0., 1.);
  }

  void main() {
    vec2 p = vUv * cells;
    vec2 cell = floor(p);
    vec2 f = fract(p);
    vec4 c = cellAt(cell);
    float k = floor(c.a * 64. + .5);
    float o = clsOf(k);
    float L = lum(c.rgb);
    vec2 l = cell + vec2(-1., 0.), r = cell + vec2(1., 0.), d = cell + vec2(0., -1.), u = cell + vec2(0., 1.);
    float glyph = -1.;
    vec3 ink = vec3(0.);

    if (o == 2.) {
      // cat: letters inside, outline glyphs on the rim
      float inside = isCat(l) * isCat(r) * isCat(d) * isCat(u);
      if (inside < .5) {
        glyph = lineGlyph(vec2(isCat(r) - isCat(l), isCat(u) - isCat(d)));
        ink = clamp(inkOf(c.rgb) * 1.05, 0., 1.);
      } else {
        float v = clamp((L - .1) / .75, 0., 1.);
        glyph = floor(pow(1. - v, 1.3) * (RAMP_LEN - 1.));
        ink = inkOf(c.rgb) * (.62 + .38 * v);
      }
    } else if (o == 3.) {
      // glowing things: screen, window, lamp bulb
      float v = clamp(L * 1.1, 0., 1.);
      glyph = floor(pow(1. - v, 1.4) * (RAMP_LEN - 1.));
      ink = clamp(inkOf(c.rgb) * (.6 + .4 * v), 0., 1.);
    } else if (o == 1.) {
      float v = clamp(L * ENV_GAIN, 0., 1.);
      float s = same(l, k) * same(r, k) * same(d, k) * same(u, k);
      float flat4 = eqCode(l, k) * eqCode(r, k) * eqCode(d, k) * eqCode(u, k);
      vec2 gl = vec2(lum(cellAt(r).rgb) - lum(cellAt(l).rgb), lum(cellAt(u).rgb) - lum(cellAt(d).rgb)) * ENV_GAIN * flat4;
      if (s < .5) {
        // outline of this object
        glyph = lineGlyph(vec2(same(r, k) - same(l, k), same(u, k) - same(d, k)));
        ink = clamp(c.rgb * ENV_GAIN * 1.4 + .06, 0., 1.);
        // soft, broken line: drop about 12% of outline cells, as ASCII Lab does
        if (hash(cell * 2.3 + 11.) < .12) glyph = -1.;
      } else if (length(gl) > ENV_EDGE) {
        glyph = lineGlyph(gl);
        ink = clamp(c.rgb * ENV_GAIN * 1.3 + .05, 0., 1.);
      } else if (v > .07 && hash(cell * 1.37 + 5.) < clamp((v - .06) * 2.2, 0., 1.)) {
        glyph = FILL_BASE + floor(v * (FILL_LEN - 1.) + .5);
        ink = clamp(c.rgb * ENV_GAIN * 1.3 + .05, 0., 1.);
      }
    }

    if (glyph < 0. && o != 2.) {
      // dust motes drifting up through the lamp light
      float mote = hash(vec2(cell.x, floor(cell.y + time * .6 * (.5 + hash(vec2(cell.x, 3.))))));
      float tw = .5 + .5 * sin(time * 2.3 + cell.x * 3.1 + cell.y * 1.7);
      if (mote > .996) { glyph = IDX_STAR; ink = vec3(1., .85, .5) * (.5 + .5 * tw); }
      else if (mote > .992) { glyph = IDX_PLUS; ink = vec3(.9, .75, .45) * (.35 + .5 * tw); }
    }

    float cov = 0.;
    if (glyph >= 0.) {
      cov = texture2D(tAtlas, vec2((glyph + f.x) / GLYPH_COUNT, f.y)).a;
    }
    // bloom: bright cells (lamp, screen, window) spill a soft halo onto the cells around them
    vec3 glow = vec3(0.);
    for (int j = -2; j <= 2; j++) {
      for (int i = -2; i <= 2; i++) {
        vec3 s = cellAt(cell + vec2(float(i), float(j))).rgb;
        glow += s * smoothstep(.35, .9, lum(s));
      }
    }
    glow *= .35 / 25.;
    // premultiplied output: rgb <= alpha holds because glow <= its max channel
    float gmax = max(glow.r, max(glow.g, glow.b));
    gl_FragColor = vec4(ink * cov + glow, clamp(cov + gmax, 0., 1.));
  }
`;

// ---------------------------------------------------------------- helpers

function makeAtlas() {
  const aw = CW * 2;
  const ah = CH * 2;
  const canvas = document.createElement("canvas");
  canvas.width = aw * GLYPHS.length;
  canvas.height = ah;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.font = `bold ${Math.round(ah * 0.9)}px Menlo, "DejaVu Sans Mono", Consolas, monospace`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (let i = 0; i < GLYPHS.length; i++) {
    ctx.fillText(GLYPHS[i], i * aw + aw / 2, ah / 2 + 1);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  return tex;
}

const pulse = (t: number, period: number, width: number) => {
  const f = (t % period) / width;
  return f < 1 ? Math.sin(Math.PI * f) : 0;
};

type RGB = [number, number, number];

// Every 6 s the camera eases in on a random spot in the scene for 3.2 s, then pulls back out.
const ZOOM_PERIOD = 6;
const ZOOM_IN = 3.2;
const zoomAmount = (t: number) => pulse(t, ZOOM_PERIOD, ZOOM_IN); // 0 = normal view, 1 = fully zoomed
const zoomFocus = (cycle: number) => {
  const rnd = (n: number) => {
    const s = Math.sin(cycle * 12.9898 + n * 78.233) * 43758.5453;
    return s - Math.floor(s);
  };
  return new THREE.Vector3(-1.2 + 2.4 * rnd(1), 0.4 + 1.0 * rnd(2), -0.6 + 1.2 * rnd(3));
};
const ZOOM_STRENGTH = 0.65; // how much closer the camera gets at full zoom
const PAN_SPEED = 0.6; // world units per second the zoomed view pans when the pointer is at a screen edge
const DOUBLE_CLICK_MS = 160; // a single click waits this long, so a double click zooms instead of resetting

// ---------------------------------------------------------------- component

const AsciiCat = ({ onReady }: { onReady?: () => void }) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLDivElement>(null);
  const [vp, setVp] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));

  // The character grid depends on the window size, so rebuild the scene when it changes.
  useEffect(() => {
    let timer = 0;
    const onResize = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        setVp((cur) => {
          const w = window.innerWidth;
          const h = window.innerHeight;
          return w === cur.w && Math.abs(h - cur.h) / cur.h < 0.12 ? cur : { w, h };
        });
      }, 250);
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const width = vp.w;
    const height = vp.h;
    const aspect = width / height;
    // Small glyphs keep detail: 240 columns on a desktop, 110 on a phone. Cells keep a 2:3 shape.
    const cellW = width / (width < 700 ? 110 : 240);
    const COLS = Math.round(width / cellW);
    const ROWS = Math.round(height / (cellW * 1.5));
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height, false);
    renderer.setClearColor(0x000000, 0);
    const canvas = renderer.domElement;
    canvas.className = "block w-full h-full";
    // let touch drags reach the scene instead of scrolling the page
    canvas.style.touchAction = "none";
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", "ASCII art of a cat walking around a laptop on a desk");
    host.appendChild(canvas);

    const sceneTarget = new THREE.WebGLRenderTarget(COLS * SS, ROWS * SS, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
    });
    const cellTarget = new THREE.WebGLRenderTarget(COLS, ROWS, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: false,
    });

    // ---- shared lights and clock
    const shared = {
      camPos: { value: new THREE.Vector3() },
      keyDir: { value: new THREE.Vector3(0.35, 0.6, -0.5).normalize() },
      keyCol: { value: new THREE.Color(0.35, 0.45, 0.75) },
      fillDir: { value: new THREE.Vector3(-0.3, 0.5, 0.8).normalize() },
      fillCol: { value: new THREE.Color(0.5, 0.38, 0.3) },
      ambient: { value: new THREE.Color(0.3, 0.3, 0.42) },
      lampPos: { value: new THREE.Vector3(-1.65, 1.15, -0.9) },
      lampCol: { value: new THREE.Color(1.5, 0.95, 0.5) },
      screenPos: { value: new THREE.Vector3(0, 0.45, 0.25) },
      screenCol: { value: new THREE.Color(0.35, 0.6, 1.0) },
      fogColor: { value: new THREE.Color(0.03, 0.04, 0.08) },
      time: { value: 0 },
    };
    const disposables: { dispose(): void }[] = [];
    type MatOpts = { unlit?: number; rim?: number; fog?: number; pattern?: number; color2?: RGB; map?: THREE.Texture | null };
    const meshMat = (rgb: RGB, cls: number, oid: number, o: MatOpts = {}) => {
      const m = new THREE.ShaderMaterial({
        vertexShader: MESH_VERT,
        fragmentShader: MESH_FRAG,
        side: THREE.DoubleSide,
        uniforms: {
          ...shared,
          color: { value: new THREE.Color(...rgb) },
          color2: { value: new THREE.Color(...(o.color2 ?? rgb)) },
          pattern: { value: o.pattern ?? 0 },
          cls: { value: cls },
          oid: { value: oid },
          unlit: { value: o.unlit ?? 0 },
          rimK: { value: o.rim ?? 0 },
          fogK: { value: o.fog ?? 0.012 },
          map: { value: o.map ?? null },
          hasMap: { value: o.map ? 1 : 0 },
        },
      });
      disposables.push(m);
      return m;
    };
    const geo = <T extends THREE.BufferGeometry>(g: T) => {
      disposables.push(g);
      return g;
    };

    const scene = new THREE.Scene();
    // Keep the desk in view on narrow screens by widening the vertical field of view.
    const fov = aspect >= 1.4 ? 31 : THREE.MathUtils.radToDeg(2 * Math.atan((Math.tan(THREE.MathUtils.degToRad(31 / 2)) * 1.4) / aspect));
    const camera = new THREE.PerspectiveCamera(fov, aspect, 0.1, 80);
    const LOOK = new THREE.Vector3(0, 0.75, 0.3);
    const unitBox = geo(new THREE.BoxGeometry(1, 1, 1));
    const sphere = geo(new THREE.SphereGeometry(1, 22, 16));
    const cone = geo(new THREE.ConeGeometry(1, 1, 4));

    const put = (g: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D, pos: number[], scale: number[] = [1, 1, 1]) => {
      const mesh = new THREE.Mesh(g, m);
      mesh.position.set(pos[0], pos[1], pos[2]);
      mesh.scale.set(scale[0], scale[1], scale[2]);
      parent.add(mesh);
      return mesh;
    };
    const box = (m: THREE.Material, parent: THREE.Object3D, pos: number[], size: number[]) => put(unitBox, m, parent, pos, size);

    // ---- cat: glTF model with a walk clip. It is placed on the office desk once both models load.
    const cat = new THREE.Group();
    cat.visible = false;
    scene.add(cat);
    type Desk = { center: THREE.Vector3; top: number; halfX: number; halfZ: number };
    let desk: Desk | null = null;
    let catGltf: GLTF | null = null;
    let mixer: THREE.AnimationMixer | null = null;
    let pathA = 0; // walk half width on the desk
    let pathB = 0; // walk half depth on the desk
    let walkX = 0; // walk centre x: right of the desk centre, away from the lamp side
    let walkZ = 0; // walk centre depth: toward the front edge, so the monitors do not hide the cat
    const tryStart = () => {
      if (!desk || !catGltf || disposed) return;
      // The fit (scale, facing, and floor offset) is baked into public/cat/scene.gltf.
      const model = catGltf.scene;
      cat.add(model);
      walkX = desk.center.x + desk.halfX * 0.12;
      walkZ = desk.center.z + desk.halfZ * 0.76;
      cat.position.set(walkX, desk.top, walkZ);
      pathA = desk.halfX * 0.82;
      pathB = desk.halfZ * 0.15;
      model.traverse((child) => {
        const mesh = child as THREE.SkinnedMesh;
        if (!mesh.isMesh) return;
        const src = mesh.material as THREE.MeshStandardMaterial;
        mesh.material = meshMat([src.color.r, src.color.g, src.color.b], CLASS.cat, 0, { rim: 0.45, fog: 0.004, map: src.map });
        mesh.frustumCulled = false;
      });
      mixer = new THREE.AnimationMixer(model);
      const walk = catGltf.animations.find((clip) => clip.name === "A_walk");
      if (walk) mixer.clipAction(walk).play();
      cat.visible = true;
    };
    const catLoader = new GLTFLoader();
    catLoader.load("/cat/scene.gltf", (gltf) => {
      if (disposed) return;
      catGltf = gltf;
      tryStart();
    });

    // ---- room
    const FLOOR_Y = -1.5;
    const floor = put(geo(new THREE.PlaneGeometry(40, 30)), meshMat([0.15, 0.1, 0.07], CLASS.room, ID.floor), scene, [0, FLOOR_Y, 0]);
    floor.rotation.x = -Math.PI / 2;
    put(geo(new THREE.PlaneGeometry(40, 9)), meshMat([0.09, 0.11, 0.2], CLASS.room, ID.wall), scene, [0, FLOOR_Y + 4.5, -2.6]);

    // ---- office model (public/3d-code.glb): scaled to fit the walking area and set on the floor
    const OFFICE_FOOTPRINT = 4.8; // longest horizontal side, in world units
    const office = new THREE.Group();
    scene.add(office);
    let disposed = false;
    let officeLoaded = false;
    let readySent = false;
    const officeLoader = new GLTFLoader();
    const draco = new DRACOLoader();
    draco.setDecoderPath("https://www.gstatic.com/draco/v1/decoders/");
    officeLoader.setDRACOLoader(draco);
    officeLoader.load("/3d-code.glb", (gltf) => {
      draco.dispose();
      if (disposed) return;
      const model = gltf.scene;
      const size = new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3());
      model.scale.setScalar(OFFICE_FOOTPRINT / Math.max(size.x, size.z));
      const bounds = new THREE.Box3().setFromObject(model);
      const center = bounds.getCenter(new THREE.Vector3());
      model.position.set(-center.x, FLOOR_Y - bounds.min.y, -center.z);
      let oid = 0;
      model.traverse((child) => {
        const mesh = child as THREE.Mesh;
        if (!mesh.isMesh) return;
        const src = mesh.material as THREE.MeshStandardMaterial;
        mesh.material = meshMat([src.color.r, src.color.g, src.color.b], CLASS.room, oid++ % 16, { rim: 0.2 });
        geo(mesh.geometry);
      });
      office.add(model);
      officeLoaded = true;
      const table = model.getObjectByName("Table");
      if (table) {
        const b = new THREE.Box3().setFromObject(table);
        const size = b.getSize(new THREE.Vector3());
        // The visible desk surface matches the table bounds' lower edge in this model (checked in a render).
        desk = { center: b.getCenter(new THREE.Vector3()), top: b.min.y, halfX: size.x / 2, halfZ: size.z / 2 };
      }
      tryStart();
    });

    // ---- screen passes
    const atlas = makeAtlas();
    const defines = {
      SS,
      RAMP_LEN: `${RAMP.length}.`,
      FILL_LEN: `${FILL.length}.`,
      FILL_BASE: `${FILL_BASE}.`,
      GLYPH_COUNT: `${GLYPHS.length}.`,
      IDX_STAR: `${idx("*")}.`,
      IDX_PLUS: `${idx("+")}.`,
      IDX_LINE: `${idx("|")}.`,
      ENV_GAIN: "1.8",
      ENV_EDGE: "0.34",
    };
    const cells = new THREE.Vector2(COLS, ROWS);
    const cellMat = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: CELL_FRAG,
      defines,
      uniforms: { tScene: { value: sceneTarget.texture }, cells: { value: cells } },
    });
    const asciiMat = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: ASCII_FRAG,
      defines,
      transparent: true,
      blending: THREE.NoBlending,
      uniforms: {
        tCell: { value: cellTarget.texture },
        tAtlas: { value: atlas },
        cells: { value: cells },
        cellPx: { value: new THREE.Vector2(width / COLS, height / ROWS) },
        time: shared.time,
      },
    });
    disposables.push(cellMat, asciiMat);
    const quad = new THREE.Mesh(geo(new THREE.PlaneGeometry(2, 2)), cellMat);
    const quadScene = new THREE.Scene();
    quadScene.add(quad);
    const quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    // ---- pointer parallax
    const pointer = { x: 0, y: 0, sx: 0, sy: 0 };
    // a fast move zooms to the point under the pointer, on the scene's middle height
    const mouseZoom = { on: false, focus: new THREE.Vector3() };
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    // keeps the zoom aim over the desk, from its back edge to its front edge
    const clampFocus = (v: THREE.Vector3) => {
      const m = desk ? { cx: desk.center.x, cz: desk.center.z, hx: desk.halfX * 1.1, hz: desk.halfZ * 1.1 } : { cx: 0, cz: 0, hx: 1.4, hz: 1 };
      v.x = THREE.MathUtils.clamp(v.x, m.cx - m.hx, m.cx + m.hx);
      v.y = THREE.MathUtils.clamp(v.y, 0.3, 1.4);
      v.z = THREE.MathUtils.clamp(v.z, m.cz - m.hz, m.cz + m.hz);
    };
    // zoom in on the point under the pointer; it stays until a single click resets it
    const zoomAtPointer = (clientX: number, clientY: number) => {
      ndc.set((clientX / width) * 2 - 1, -((clientY / height) * 2 - 1));
      raycaster.setFromCamera(ndc, camera);
      // a point along the ray at the scene's distance: works for every part of the screen, top and bottom included
      raycaster.ray.at(CAM_DISTANCE, mouseZoom.focus);
      clampFocus(mouseZoom.focus);
      mouseZoom.on = true;
    };
    const onMove = (e: PointerEvent) => {
      if (labelRef.current) labelRef.current.style.transform = `translate(${e.clientX + 12}px, ${e.clientY + 12}px)`;
      pointer.x = (e.clientX / width) * 2 - 1;
      pointer.y = (e.clientY / height) * 2 - 1;
    };
    // a touch drag pans like a hovering mouse; when the finger lifts, the pan stops
    const onTouchEnd = (e: PointerEvent) => {
      if (e.pointerType !== "touch") return;
      pointer.x = 0;
      pointer.y = 0;
    };
    if (!reduceMotion) {
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerdown", onMove);
      window.addEventListener("pointerup", onTouchEnd);
      window.addEventListener("pointercancel", onTouchEnd);
    }


    // ---- one frame
    const zoomState = { zoom: 0, focus: new THREE.Vector3() }; // eased camera zoom and aim point
    let resetAt = -1e9; // when the user last clicked to reset the zoom
    let clickTimer = 0;
    // a single click on the scene while zoomed goes back to the normal view (links above the scene are not affected)
    const onClick = (e: MouseEvent) => {
      if (e.target !== canvas || e.detail > 1) return;
      clearTimeout(clickTimer);
      clickTimer = window.setTimeout(() => {
        if (zoomState.zoom < 0.3) return;
        resetAt = (performance.now() - t0) / 1000;
        mouseZoom.on = false;
      }, DOUBLE_CLICK_MS);
    };
    // a double click zooms in on the point under the pointer
    const onDblClick = (e: MouseEvent) => {
      if (e.target !== canvas) return;
      clearTimeout(clickTimer);
      zoomAtPointer(e.clientX, e.clientY);
    };
    window.addEventListener("click", onClick);
    window.addEventListener("dblclick", onDblClick);
    let u = 0; // angle along the walking ellipse
    let heading = NaN; // facing direction, eased toward the direction of travel
    let last = 0;
    function draw(t: number) {
      const dt = Math.min(0.05, Math.max(0, t - last));
      last = t;
      shared.time.value = t;
      pointer.sx += (pointer.x - pointer.sx) * 0.04;
      pointer.sy += (pointer.y - pointer.sy) * 0.04;

      // walk the ellipse on the desk at a steady speed and face the direction of travel
      if (cat.visible) {
        const tx = -pathA * Math.sin(u);
        const tz = pathB * Math.cos(u);
        u += (SPEED * dt) / Math.hypot(tx, tz);
        cat.position.set(walkX + pathA * Math.cos(u), desk!.top, walkZ + pathB * Math.sin(u));
        const travel = Math.atan2(-pathB * Math.cos(u), -pathA * Math.sin(u));
        if (Number.isNaN(heading)) {
          heading = travel;
        } else {
          // turn the shortest way, but never faster than TURN_RATE
          const diff = Math.atan2(Math.sin(travel - heading), Math.cos(travel - heading));
          const step = THREE.MathUtils.clamp(diff, -TURN_RATE * dt, TURN_RATE * dt);
          heading += step;
        }
        cat.rotation.y = heading;
      }
      mixer?.update(dt);

      // camera swings left and right, rises and sinks, and rolls a little; the pointer pushes it too
      const orbit = THREE.MathUtils.clamp(0.26 * Math.sin(t * 0.16) + pointer.sx * 0.18, -0.4, 0.4);
      const camY = THREE.MathUtils.clamp(1.3 + 0.3 * Math.sin(t * 0.11 + 1.3) - pointer.sy * 0.2, 0.9, 1.8);
      // zoom: move the camera closer and aim it at a random spot in the scene
      // the zoom amount and focus point ease toward their targets, so repeated fast moves glide instead of jumping
      const mouseOn = mouseZoom.on;
      if (mouseOn) {
        // holding the pointer near a screen edge keeps the zoomed view moving toward that side
        const edge = (p: number) => THREE.MathUtils.clamp((Math.abs(p) - 0.4) / 0.6, 0, 1) * Math.sign(p);
        mouseZoom.focus.x += edge(pointer.x) * PAN_SPEED * dt;
        mouseZoom.focus.z += edge(pointer.y) * PAN_SPEED * dt;
        clampFocus(mouseZoom.focus);
      }
      const targetZoom = mouseOn ? 1 : t - resetAt < ZOOM_PERIOD ? 0 : zoomAmount(t);
      const targetFocus = mouseOn ? mouseZoom.focus : zoomFocus(Math.floor(t / ZOOM_PERIOD));
      const ease = 1 - Math.exp(-dt * 4);
      zoomState.zoom += (targetZoom - zoomState.zoom) * ease;
      zoomState.focus.lerp(targetFocus, ease);
      const zoom = zoomState.zoom;
      const focus = zoomState.focus;
      if (labelRef.current) labelRef.current.style.opacity = String(THREE.MathUtils.clamp((zoom - 0.3) / 0.4, 0, 1));
      const dist = CAM_DISTANCE * (1 - ZOOM_STRENGTH * zoom);
      camera.position.set(dist * Math.sin(orbit), camY, dist * Math.cos(orbit));
      camera.up.set(0, 1, 0);
      const aim = LOOK.set(0.15 * Math.sin(t * 0.13 + 0.5) + cat.position.x * 0.3, 0.75 + 0.08 * Math.sin(t * 0.1), 0.3 + cat.position.z * 0.3);
      camera.lookAt(aim.lerp(focus, zoom));
      camera.rotateZ(0.015 * Math.sin(t * 0.12));

      camera.updateMatrixWorld();
      shared.camPos.value.copy(camera.position);

      renderer.setRenderTarget(sceneTarget);
      renderer.clear();
      renderer.render(scene, camera);
      quad.material = cellMat;
      renderer.setRenderTarget(cellTarget);
      renderer.render(quadScene, quadCamera);
      quad.material = asciiMat;
      renderer.setRenderTarget(null);
      renderer.render(quadScene, quadCamera);
      // the first frame with the office and the cat on the desk: the intro may fade out now
      if (!readySent && officeLoaded && cat.visible) {
        readySent = true;
        onReady?.();
      }
    }


    let raf = 0;
    const t0 = performance.now();
    const loop = () => {
      draw((performance.now() - t0) / 1000);
      raf = requestAnimationFrame(loop);
    };
    if (reduceMotion) {
      u = 0.6;
      draw(0.01);
    } else {
      loop();
    }

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerdown", onMove);
      window.removeEventListener("pointerup", onTouchEnd);
      window.removeEventListener("pointercancel", onTouchEnd);
      window.removeEventListener("click", onClick);
      window.removeEventListener("dblclick", onDblClick);
      clearTimeout(clickTimer);
      disposables.forEach((d) => d.dispose());
      atlas.dispose();
      sceneTarget.dispose();
      cellTarget.dispose();
      renderer.dispose();
      host.removeChild(canvas);
    };
  }, [vp, onReady]);

  return (
    <>
      <div ref={hostRef} className="fixed inset-0" />
      <div
        ref={labelRef}
        aria-hidden
        className="pointer-events-none fixed left-0 top-0 z-30 select-none font-mono text-[10px] text-gray-300 opacity-0"
      >
        Click to reset
      </div>
      <div className="fixed left-3 top-3 z-20 flex items-center gap-3 rounded bg-black/50 px-2 py-0.5 font-mono text-xs text-gray-400">
        <span aria-hidden className="select-none">
          speed {SPEED.toFixed(2)} &nbsp; cat: "cat animation" by hino, CC-BY-4.0 &nbsp; @catshoulder.dev
        </span>
      </div>
    </>
  );
};

export default AsciiCat;
