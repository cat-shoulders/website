import { useEffect, useRef } from "react";

/*
 * Intro shown before the scene. Timeline in seconds:
 *   0.40 - 1.80  "~/root: hello world!" types, with a blinking cursor
 *   2.20         Enter: the cursor moves to the next line
 *   2.50 - 3.97  a character ball falls from the top, bounces twice, and grows to fill the screen
 *   3.72 - 4.61  the fade to the scene starts while the ball grows
 */

const COLS = 150; // character columns on a desktop (more columns make a smaller font)
const COLS_NARROW = 76; // character columns on a phone
const NARROW = 700; // window width below which the phone grid is used
const ROW_RATIO = 1.8; // row height as a multiple of the column width
// shading from lit (left) to shadow (right), with many glyph shapes
const RAMP = "@$B%8&WM#*oahkbdpqwmZO0QLCJUYXzcvunxrjft/\\|()1{}[]?-_+~<>i!lI;:,\"^`'.";
const RIM = "o"; // outline of the ball
const LIGHT = [-0.5, -0.6, 0.62]; // light from the top left, in front of the ball
const LIGHT_LEN = Math.hypot(LIGHT[0], LIGHT[1], LIGHT[2]);

// the prompt, split into colored parts like a shell prompt
const SEGMENTS: [string, string][] = [
  ["~/root", "text-sky-300"],
  [":", "text-gray-500"],
  [" hello world!", "text-green-300"],
];
const LINE = SEGMENTS.map(([text]) => text).join("");
const TYPE_AT = 0.4;
const CHAR_TIME = 0.07;
const ENTER_AT = TYPE_AT + LINE.length * CHAR_TIME + 0.4;
const DROP_START = ENTER_AT + 0.3; // the ball starts falling after the cursor reaches the next line

// ball timings, relative to DROP_START
const DROP_END = 0.3;
const BOUNCES = [
  { at: 0.3, dur: 0.14, height: 0.1 }, // height is a fraction of the screen height
  { at: 0.44, dur: 0.1, height: 0.035 },
];
const LANDINGS: [number, number][] = [
  // [time, squash strength]
  [0.3, 0.22],
  [0.44, 0.14],
  [0.54, 0.08],
];
const GROW_AT = 0.62;
const GROW_DUR = 0.85;
const TERM_FADE_AT = DROP_START + GROW_AT; // the typed text fades as the ball starts to grow
const TERM_FADE_DUR = 0.3;
const FILL_AT = DROP_START + GROW_AT + GROW_DUR; // the ball fills the screen; the clock waits here until the scene is ready
const FADE_OUT_AT = DROP_START + GROW_AT + GROW_DUR * 0.7; // the fade starts while the ball is still growing
const FADE_OUT_DUR = 0.9;
const END = FADE_OUT_AT + FADE_OUT_DUR;
const READY_TIMEOUT = 8; // seconds to wait for the scene before the fade starts anyway

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (x: number) => {
  const k = clamp01(x);
  return k * k * (3 - 2 * k);
};
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;

// Vertical centre of the ball in px, for b seconds after the drop starts.
// It starts above the top edge and falls with gravity.
const ballY = (b: number, H: number, r0: number) => {
  if (b < DROP_END) return lerp(-2 * r0, H / 2, (b / DROP_END) ** 2);
  for (const bounce of BOUNCES) {
    if (b >= bounce.at && b < bounce.at + bounce.dur) {
      const s = (b - bounce.at) / bounce.dur;
      return H / 2 - bounce.height * H * 4 * s * (1 - s);
    }
  }
  return H / 2;
};

// Squash after each landing. It decays quickly, so the ball snaps back.
const squash = (b: number) => {
  let sq = 0;
  for (const [at, k] of LANDINGS) {
    if (b >= at) sq += k * Math.exp(-(b - at) * 14);
  }
  return sq;
};

// the first n characters of the prompt, each segment in its own color
const typedHtml = (n: number) => {
  let html = "";
  let offset = 0;
  for (const [text, cls] of SEGMENTS) {
    const part = text.slice(0, Math.max(0, n - offset));
    if (part) html += `<span class="${cls}">${part}</span>`;
    offset += text.length;
  }
  return html;
};

type Layers = { root: HTMLDivElement; field: HTMLPreElement; term: HTMLPreElement };

const draw = (t: number, { root, field, term }: Layers) => {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const cols = W < NARROW ? COLS_NARROW : COLS;
  const cw = W / cols; // column width in px
  const ch = cw * ROW_RATIO; // row height in px
  const rows = Math.ceil(H / ch);
  const fontSize = `${cw / 0.6}px`; // monospace glyphs are about 0.6 em wide

  // ball: grows from r0 to a radius that covers the screen corners
  const b = Math.max(0, t - DROP_START); // seconds since the ball started to fall
  const r0 = Math.min(W, H) * 0.06;
  const rFull = (Math.hypot(W, H) / 2) * 1.02;
  const growK = clamp01((b - GROW_AT) / GROW_DUR);
  const r = b < GROW_AT ? r0 : lerp(r0, rFull, growK ** 3);
  const sq = squash(b);
  const rx = r * (1 + sq);
  const ry = r * (1 - sq);
  const cy = ballY(b, H, r0);

  const lines: string[] = [];
  for (let row = 0; row < rows; row++) {
    const py = (row + 0.5) * ch - cy;
    let line = "";
    for (let col = 0; col < cols; col++) {
      const nx = ((col + 0.5) * cw - W / 2) / rx;
      const ny = py / ry;
      const d = Math.hypot(nx, ny);
      if (d > 1) {
        line += " ";
      } else if (d > 0.9) {
        line += RIM;
      } else {
        // sphere normal, lit from the top left
        const nz = Math.sqrt(1 - nx * nx - ny * ny);
        const lit = (nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]) / LIGHT_LEN;
        const shade = 0.08 + 0.92 * Math.max(0, lit);
        line += RAMP[Math.round((1 - shade) * (RAMP.length - 1))];
      }
    }
    lines.push(line);
  }
  field.textContent = lines.join("\n");

  // terminal: typed prompt line, then the cursor moves to the next line on Enter.
  // The prompt has its own size, so it stays readable on small screens.
  const typed = Math.min(LINE.length, Math.max(0, Math.floor((t - TYPE_AT) / CHAR_TIME)));
  const entered = t >= ENTER_AT;
  const blinkOn = t >= TYPE_AT && Math.floor((t - TYPE_AT) * 2) % 2 === 0;
  // the content is fixed strings from SEGMENTS, so innerHTML is safe here
  // both lines always exist (a space when the cursor is hidden), so the text does not jump when the cursor blinks
  const cursor = (show: boolean) => (show && blinkOn ? "|" : " ");
  term.innerHTML = [typedHtml(typed) + cursor(!entered), cursor(entered)].join("\n");
  term.style.opacity = String(1 - smooth((t - TERM_FADE_AT) / TERM_FADE_DUR));
  const termSize = Math.min(22, Math.max(16, W / 60)); // 16 px on a phone, 22 px on a desktop
  term.style.fontSize = `${termSize}px`;
  term.style.lineHeight = `${termSize * 1.5}px`;
  term.style.paddingLeft = `${W * 0.08}px`;

  field.style.fontSize = fontSize;
  field.style.lineHeight = `${ch}px`;
  // the whole overlay fades, so the scene shows through the filled characters
  root.style.opacity = String(1 - smooth((t - FADE_OUT_AT) / FADE_OUT_DUR));
};

const AsciiIntro = ({ ready, onDone }: { ready: boolean; onDone: () => void }) => {
  const rootRef = useRef<HTMLDivElement>(null);
  const fieldRef = useRef<HTMLPreElement>(null);
  const termRef = useRef<HTMLPreElement>(null);
  const readyRef = useRef(ready);
  useEffect(() => {
    readyRef.current = ready;
  }, [ready]);

  useEffect(() => {
    const root = rootRef.current;
    const field = fieldRef.current;
    const term = termRef.current;
    if (!root || !field || !term) return;
    const layers = { root, field, term };
    let clock = 0; // intro time in seconds; it stops on the full screen until the scene is ready
    let waited = 0;
    let last = performance.now();
    let raf = 0;
    const tick = () => {
      const now = performance.now();
      const dt = (now - last) / 1000;
      last = now;
      const holding = clock >= FILL_AT && !readyRef.current && waited < READY_TIMEOUT;
      if (holding) waited += dt;
      else clock += dt;
      if (clock >= END) {
        onDone();
        return;
      }
      draw(clock, layers);
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [onDone]);

  const layer = "absolute inset-0 m-0 overflow-hidden font-mono";
  return (
    <div ref={rootRef} aria-hidden className="fixed inset-0 z-50 overflow-hidden bg-[#05070a]">
      <pre ref={fieldRef} className={`${layer} text-gray-200`} />
      <pre
        ref={termRef}
        className="absolute left-0 right-0 top-1/2 m-0 -translate-y-1/2 overflow-hidden font-mono text-green-300"
        style={{ textShadow: "0 0 8px rgba(134, 239, 172, 0.55)" }}
      />
    </div>
  );
};

export default AsciiIntro;
