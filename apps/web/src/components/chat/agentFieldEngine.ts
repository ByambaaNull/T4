import { observeResize } from "~/lib/observeResize";
import { createVoiceFigure, type VoiceFigurePose } from "./voiceFigure";

const SPACING = 26;
const WAVE_SPEED = 860;
const MAX_WAVES = 14;
const POINTER_REACH = 150;
/** Dots shift outward by this many pixels at a wave's crest. */
const MAX_PUSH = 9;
const MIN_FRAME_MS = 14;
/** The figure only sways between words, which needs half the frames. */
const CALM_FRAME_MS = 30;
const MAX_FIGURE_SIZE = 360;

interface Wave {
  readonly x: number;
  readonly y: number;
  readonly start: number;
  readonly strength: number;
  readonly reach: number;
  readonly color: string | null;
}

export interface WaveInput {
  readonly x: number;
  readonly y: number;
  readonly strength: number;
  readonly reach: number;
  /** Null uses the text color, for providers whose logo is black or white. */
  readonly color: string | null;
  readonly delayMs?: number;
}

export interface AgentFieldEngine {
  readonly wave: (input: WaveInput) => void;
  readonly pointer: (x: number, y: number) => void;
  /** Whether the still dots show between waves. */
  readonly setResting: (resting: boolean) => void;
  /** Gathers the dots into the voice figure, or lets them return to the grid. */
  readonly setFigure: (pose: VoiceFigurePose | null) => void;
  /** How loud the figure's voice is now, 0 to 1. */
  readonly hear: (level: number) => void;
  readonly dispose: () => void;
}

export interface AgentFieldEngineOptions {
  readonly full: boolean;
  /** The composer's top edge and middle inside the field, which the figure rises from. */
  readonly figureBase: () => { readonly x: number; readonly y: number };
}

/**
 * A grid of dots that waves travel through. It draws only while something moves: with no wave,
 * pointer energy or fade in progress it requests no frames, so an idle chat costs nothing.
 */
export function createAgentFieldEngine(
  canvas: HTMLCanvasElement,
  view: Window,
  options: AgentFieldEngineOptions,
): AgentFieldEngine | null {
  const context = canvas.getContext("2d");
  if (context === null) return null;
  let waves: Wave[] = [];
  let width = 0;
  let height = 0;
  let restLevel = 0;
  let restTarget = 0;
  let pointerX = 0;
  let pointerY = 0;
  let pointerEnergy = 0;
  let frame = 0;
  let lastFrameAt = 0;
  let foreground = "";
  const figure = createVoiceFigure(options.full);
  let base: { x: number; y: number } | null = null;

  const draw = (now: number) => {
    context.clearRect(0, 0, width, height);
    const centerX = width / 2;
    const centerY = height / 2;
    const offsetX = (width % SPACING) / 2;
    const offsetY = (height % SPACING) / 2;
    for (let y = offsetY; y <= height; y += SPACING) {
      for (let x = offsetX; x <= width; x += SPACING) {
        let energy = 0;
        let strongest = 0;
        let color: string | null = null;
        let pushX = 0;
        let pushY = 0;
        for (const wave of waves) {
          const radius = ((now - wave.start) / 1000) * WAVE_SPEED;
          if (radius <= 0) continue;
          const dx = x - wave.x;
          const dy = y - wave.y;
          const distance = Math.sqrt(dx * dx + dy * dy);
          const band = 42 + radius * 0.1;
          const offset = (distance - radius) / band;
          if (offset > 2.4 || offset < -2.4) continue;
          const fade = Math.max(0, 1 - radius / wave.reach);
          const amount = wave.strength * Math.exp(-offset * offset) * fade;
          energy += amount;
          if (amount > strongest) {
            strongest = amount;
            color = wave.color;
          }
          if (distance > 1) {
            pushX += (dx / distance) * amount;
            pushY += (dy / distance) * amount;
          }
        }
        if (pointerEnergy > 0) {
          const dx = x - pointerX;
          const dy = y - pointerY;
          const distance = Math.sqrt(dx * dx + dy * dy);
          if (distance < POINTER_REACH) {
            const near = 1 - distance / POINTER_REACH;
            energy += near * near * pointerEnergy * 0.7;
          }
        }
        // The still dots fade toward the edges so the grid never reads as a hard rectangle.
        const edgeX = (x - centerX) / (width * 0.56);
        const edgeY = (y - centerY) / (height * 0.62);
        const rest = restLevel * 0.34 * Math.max(0, 1 - edgeX * edgeX - edgeY * edgeY);
        const level = Math.min(1, energy);
        const alpha = Math.min(0.85, rest + level * 0.8);
        if (alpha < 0.012) continue;
        const size = 1.5 + level * 3.6;
        context.globalAlpha = alpha;
        context.fillStyle = color ?? foreground;
        context.beginPath();
        context.arc(
          x + Math.max(-1, Math.min(1, pushX)) * MAX_PUSH,
          y + Math.max(-1, Math.min(1, pushY)) * MAX_PUSH,
          size / 2,
          0,
          Math.PI * 2,
        );
        context.fill();
      }
    }
    context.globalAlpha = 1;
    if (figure.visible && base !== null) {
      figure.draw(context, now, foreground, {
        width,
        height,
        spacing: SPACING,
        centerX: base.x,
        bottom: base.y,
        size: Math.min(MAX_FIGURE_SIZE, base.y - 24, width * 0.9),
      });
    }
  };

  const tick = (now: number) => {
    frame = 0;
    // High-refresh displays would otherwise double the drawing for no visible gain.
    const still = waves.length === 0 && pointerEnergy === 0 && restLevel === restTarget;
    const frameGap = figure.visible && !figure.lively && still ? CALM_FRAME_MS : MIN_FRAME_MS;
    if (now - lastFrameAt < frameGap) {
      schedule();
      return;
    }
    const elapsed = Math.min(64, now - lastFrameAt);
    lastFrameAt = now;
    waves = waves.filter((wave) => ((now - wave.start) / 1000) * WAVE_SPEED < wave.reach);
    pointerEnergy *= Math.exp(-elapsed / 260);
    if (pointerEnergy < 0.01) pointerEnergy = 0;
    const step = elapsed / 420;
    restLevel =
      Math.abs(restTarget - restLevel) <= step
        ? restTarget
        : restLevel + Math.sign(restTarget - restLevel) * step;
    if (figure.visible) {
      figure.advance(now, elapsed);
      const next = options.figureBase();
      const follow = base === null ? 1 : 1 - Math.exp(-elapsed / 70);
      base = {
        x: (base?.x ?? 0) + (next.x - (base?.x ?? 0)) * follow,
        y: (base?.y ?? 0) + (next.y - (base?.y ?? 0)) * follow,
      };
    } else {
      base = null;
    }
    draw(now);
    if (figure.visible || waves.length > 0 || pointerEnergy > 0 || restLevel !== restTarget)
      schedule();
  };
  const schedule = () => {
    if (frame === 0) frame = view.requestAnimationFrame(tick);
  };

  const resize = () => {
    const box = canvas.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return;
    const ratio = Math.min(2, view.devicePixelRatio || 1);
    width = box.width;
    height = box.height;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    foreground = view.getComputedStyle(canvas).color;
    draw(view.performance.now());
  };
  const stopObserving = observeResize(canvas, resize);
  resize();

  return {
    wave: ({ delayMs = 0, ...input }) => {
      if (canvas.ownerDocument.visibilityState !== "visible") return;
      waves = [
        ...waves.slice(1 - MAX_WAVES),
        { ...input, start: view.performance.now() + delayMs },
      ];
      schedule();
    },
    pointer: (x, y) => {
      pointerX = x;
      pointerY = y;
      pointerEnergy = Math.min(1, pointerEnergy + 0.2);
      schedule();
    },
    setResting: (resting) => {
      restTarget = resting ? 1 : 0;
      schedule();
    },
    setFigure: (pose) => {
      figure.setPose(pose);
      schedule();
    },
    hear: figure.hear,
    dispose: () => {
      stopObserving();
      view.cancelAnimationFrame(frame);
    },
  };
}
