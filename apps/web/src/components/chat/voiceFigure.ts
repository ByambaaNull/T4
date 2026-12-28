/** Half-width and half-depth of the body at each height, from the chest (0) to the crown (1). */
const PROFILE: ReadonlyArray<readonly [y: number, width: number, depth: number]> = [
  [0, 0.45, 0.15],
  [0.12, 0.44, 0.16],
  [0.2, 0.42, 0.158],
  [0.265, 0.375, 0.15],
  [0.31, 0.295, 0.135],
  [0.35, 0.195, 0.118],
  [0.385, 0.128, 0.104],
  [0.43, 0.096, 0.094],
  [0.495, 0.091, 0.094],
  [0.525, 0.104, 0.12],
  [0.56, 0.129, 0.148],
  [0.63, 0.149, 0.168],
  [0.73, 0.163, 0.182],
  [0.82, 0.162, 0.184],
  [0.9, 0.136, 0.156],
  [0.96, 0.082, 0.098],
  [1, 0.014, 0.016],
];
const RING_GAP = 0.021;
const DOT_GAP = 0.03;
const MOUTH_Y = 0.6;
const HEAD_Y = 0.52;
/** A head sits forward of its neck, which shows once it turns. */
const HEAD_FORWARD = 0.035;
/** Below this height the chest breaks up into loose dots instead of ending in a line. */
const LOOSE_Y = 0.24;
const LEVELS = 64;
const LEVEL_MS = 33;
const GATHER_MS = 1150;
const SCATTER_MS = 700;
const BEHIND_STRENGTH = 0.55;
const BEHIND_SCALE = 0.56;

export type VoiceFigureMode = "listening" | "thinking" | "speaking";

export interface VoiceFigurePose {
  readonly mode: VoiceFigureMode;
  /** Null uses the text color. */
  readonly color: string | null;
  /** Fainter and smaller where it stands behind messages, which stay readable. */
  readonly behindMessages: boolean;
}

interface FigureDot {
  readonly angle: number;
  readonly y: number;
  readonly width: number;
  readonly depth: number;
  /** Where in the field the dot comes from, 0 to 1 on each axis. */
  readonly homeX: number;
  readonly homeY: number;
  readonly delay: number;
}

const smooth = (value: number) => value * value * (3 - 2 * value);
const clamp = (value: number) => Math.max(0, Math.min(1, value));

function bodyAt(y: number) {
  const upper = Math.max(
    1,
    PROFILE.findIndex((entry) => entry[0] >= y),
  );
  const from = PROFILE[upper - 1]!;
  const to = PROFILE[upper]!;
  const mix = smooth(clamp((y - from[0]) / (to[0] - from[0])));
  return { width: from[1] + (to[1] - from[1]) * mix, depth: from[2] + (to[2] - from[2]) * mix };
}

function createDots(): ReadonlyArray<FigureDot> {
  const dots: FigureDot[] = [];
  // A fixed sequence, so the same dot always flies to the same place.
  let seed = 7;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let y = 0; y <= 1; y += RING_GAP) {
    const { width, depth } = bodyAt(y);
    const around = Math.PI * Math.sqrt(2 * (width * width + depth * depth));
    const count = Math.max(4, Math.round(around / DOT_GAP));
    for (let index = 0; index < count; index++) {
      dots.push({
        angle: (index / count) * Math.PI * 2,
        y,
        width,
        depth,
        homeX: random(),
        homeY: random(),
        delay: 0.39 * (1 - y) + random() * 0.26,
      });
    }
  }
  return dots;
}

export interface FigureFrame {
  readonly width: number;
  readonly height: number;
  readonly centerX: number;
  readonly bottom: number;
  readonly size: number;
  readonly spacing: number;
}

/**
 * A head and shoulders made of the field's own dots. The voice leaves the mouth and travels down
 * the body as a ripple; `thinking` instead sweeps one band of light up through it.
 */
export function createVoiceFigure(sway: boolean) {
  const dots = createDots();
  const levels = new Float32Array(LEVELS);
  let pose: VoiceFigurePose = { mode: "listening", color: null, behindMessages: false };
  let open = false;
  let presence = 0;
  let strength = 1;
  let scale = 1;
  let heard = 0;
  let level = 0;
  let levelAge = 0;
  let turn = 0;
  let thinking = 0;

  return {
    setPose: (next: VoiceFigurePose | null) => {
      open = next !== null;
      if (next === null) {
        heard = 0;
        return;
      }
      if (presence === 0) {
        strength = next.behindMessages ? BEHIND_STRENGTH : 1;
        scale = next.behindMessages ? BEHIND_SCALE : 1;
      }
      if (next.mode !== pose.mode) heard = 0;
      pose = next;
    },
    hear: (next: number) => {
      heard = clamp(next);
    },
    get visible() {
      return open || presence > 0;
    },
    /** Whether something besides the slow sway moves, which deserves the full frame rate. */
    get lively() {
      return level > 0.02 || presence !== (open ? 1 : 0) || thinking > 0;
    },
    advance: (now: number, elapsed: number) => {
      presence = open
        ? Math.min(1, presence + elapsed / GATHER_MS)
        : Math.max(0, presence - elapsed / SCATTER_MS);
      const ease = 1 - Math.exp(-elapsed / 90);
      level += (heard - level) * (heard > level ? 1 - Math.exp(-elapsed / 35) : ease);
      if (level < 0.005) level = 0;
      strength += ((pose.behindMessages ? BEHIND_STRENGTH : 1) - strength) * ease;
      scale += ((pose.behindMessages ? BEHIND_SCALE : 1) - scale) * ease;
      thinking += ((pose.mode === "thinking" ? 1 : 0) - thinking) * ease;
      if (thinking < 0.01) thinking = 0;
      levelAge += elapsed;
      while (levelAge >= LEVEL_MS) {
        levelAge -= LEVEL_MS;
        levels.copyWithin(1, 0);
        levels[0] = level;
      }
      turn = sway ? Math.sin(now / 2600) * 0.42 + Math.sin(now / 4300) * 0.16 : 0.3;
    },
    draw: (
      context: CanvasRenderingContext2D,
      now: number,
      foreground: string,
      frame: FigureFrame,
    ) => {
      const { centerX, bottom, spacing, width, height } = frame;
      const size = frame.size * scale;
      const breath = sway ? Math.sin(now / 1500) * 0.004 : 0;
      const sweep = ((now / 1500) % 1) * 1.3 - 0.15;
      context.fillStyle = pose.color ?? foreground;
      for (const dot of dots) {
        const isHead = dot.y > HEAD_Y;
        // The head turns further than the shoulders, as a listening person's does.
        const yaw = turn * (isHead ? 1 : dot.y > 0.38 ? 0.6 : 0.3);
        const alongX = Math.cos(dot.angle) * dot.width;
        const alongZ = Math.sin(dot.angle) * dot.depth;
        const x = alongX * Math.cos(yaw) - (alongZ + (isHead ? HEAD_FORWARD : 0)) * Math.sin(yaw);
        const outline = Math.hypot(dot.width * Math.cos(yaw), dot.depth * Math.sin(yaw));
        const front =
          (alongX * Math.sin(yaw) + alongZ * Math.cos(yaw)) /
          Math.hypot(dot.width * Math.sin(yaw), dot.depth * Math.cos(yaw));
        const facing = front * 0.5 + 0.5;
        if (!isHead && front < -0.35) continue;

        const away = Math.abs(dot.y - MOUTH_Y);
        const at = away * 46 + levelAge / LEVEL_MS;
        const index = Math.min(LEVELS - 2, Math.floor(at));
        const mix = at - index;
        const voice =
          (levels[index]! * (1 - mix) + levels[index + 1]! * mix) * Math.max(0, 1 - away * 1.1);
        const band = thinking * Math.exp(-(((dot.y - sweep) / 0.055) ** 2));

        const swell = 1 + voice * (isHead ? 0.16 : 0.13) + (isHead ? 0 : breath * 4);
        const loose = smooth(clamp(1 - dot.y / LOOSE_Y));
        const drift = sway ? Math.sin(now / 1700 + dot.homeX * 40) : 0;
        const targetX =
          centerX + (x * swell + loose * ((dot.homeX - 0.5) * 0.16 + drift * 0.012)) * size;
        const targetY =
          bottom - (dot.y + breath - front * 0.018 + loose * (dot.homeY - 0.65) * 0.13) * size;

        const travel = smooth(clamp(presence * 1.65 - dot.delay));
        const homeX = (Math.floor(dot.homeX * (width / spacing)) + 0.5) * spacing;
        const homeY = (Math.floor(dot.homeY * (height / spacing)) + 0.5) * spacing;
        const dx = targetX - homeX;
        const dy = targetY - homeY;
        // Dots curve in rather than fly straight, and arrive along the arc.
        const curl = Math.sin(travel * Math.PI) * 0.22;
        const drawX = homeX + dx * travel - dy * curl;
        const drawY = homeY + dy * travel + dx * curl;

        // Light gathers on the outline and thins toward the middle, so the body reads as glass.
        const rim = Math.abs(x / outline) ** 2.4;
        const floor = clamp(1.15 - loose * (0.75 + dot.homeX * 0.75));
        const glow = (0.24 + rim * 0.62) * (0.35 + facing * 0.65) * floor;
        const alpha = clamp(glow + (voice * 0.75 + band * 0.7) * (0.3 + facing * 0.7) * floor);
        const seen = travel * alpha + Math.sin(travel * Math.PI) * 0.3;
        context.globalAlpha = Math.min(0.95, seen * strength);
        if (context.globalAlpha < 0.015) continue;
        const radius = (0.75 + rim * 0.35 + voice * 1.3 + band * 0.7) * (size / 320) ** 0.5;
        context.beginPath();
        context.arc(drawX, drawY, radius, 0, Math.PI * 2);
        context.fill();
      }
      context.globalAlpha = 1;
    },
  };
}
