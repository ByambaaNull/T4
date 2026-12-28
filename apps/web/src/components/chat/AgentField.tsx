import { useEffect, useRef, useSyncExternalStore } from "react";
import { isSubagentShellActive } from "@t3tools/client-runtime/state/thread-subagents";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";

import type { ProviderInstanceEntry } from "~/providerInstances";
import { readAloudController } from "~/speech/readAloud";
import { useVoiceTranscriptionDestination } from "~/speech/useEnvironmentSpeechInput";
import {
  useRetainedVoiceInputSession,
  useVoiceInputSessionSnapshot,
} from "~/speech/voiceInputSession";
import { useVisualEffects } from "~/visualEffects";
import { createAgentFieldEngine, type AgentFieldEngine } from "./agentFieldEngine";
import { providerWaveColor } from "./providerWaveColor";
import type { VoiceFigureMode } from "./voiceFigure";

const TYPING_WAVE_GAP_MS = 80;
const VOICE_WAVE_GAP_MS = 320;
const VOICE_WAVE_LEVEL = 0.55;

/** Ordinary speech sits low on the microphone's scale, as in `VoiceLevelLine`. */
const liftMicrophoneLevel = (level: number) => Math.min(1, Math.max(0, level) * 2.5) ** 0.75;

const DICTATION_MODES: Partial<Record<string, VoiceFigureMode>> = {
  recording: "listening",
  transcribing: "thinking",
  "post-processing": "thinking",
};
const READ_ALOUD_MODES: Partial<Record<string, VoiceFigureMode>> = {
  loading: "thinking",
  playing: "speaking",
  paused: "speaking",
};

/** The chat column. The field covers the messages, and the composer floats beside them. */
function chatColumn(canvas: HTMLCanvasElement) {
  return canvas.closest<HTMLElement>("[data-chat-workspace-drop-target]");
}

/** Where the composer sits inside the field, or low in the middle while there is none. */
function composerCenter(canvas: HTMLCanvasElement) {
  const field = canvas.getBoundingClientRect();
  const composer = chatColumn(canvas)
    ?.querySelector('[data-chat-composer-main-surface="true"]')
    ?.getBoundingClientRect();
  return composer
    ? {
        x: composer.left + composer.width / 2 - field.left,
        y: composer.top + composer.height / 2 - field.top,
      }
    : { x: field.width / 2, y: field.height * 0.8 };
}

/** The composer's top edge, which the voice figure rises from behind. */
function figureBase(canvas: HTMLCanvasElement) {
  const field = canvas.getBoundingClientRect();
  const composer = chatColumn(canvas)
    ?.querySelector('[data-chat-composer-main-surface="true"]')
    ?.getBoundingClientRect();
  return composer
    ? { x: composer.left + composer.width / 2 - field.left, y: composer.top - field.top }
    : { x: field.width / 2, y: field.height };
}

/** A fixed spot in the upper field for each helper, so its waves always come from one place. */
function helperOrigin(id: string, canvas: HTMLCanvasElement) {
  let hash = 0;
  for (const letter of id) hash = (hash * 31 + (letter.codePointAt(0) ?? 0)) % 9973;
  const field = canvas.getBoundingClientRect();
  return {
    x: field.width * (0.12 + 0.76 * (hash / 9973)),
    y: field.height * (0.15 + 0.3 * ((hash % 97) / 97)),
  };
}

interface AgentFieldProps {
  readonly resting: boolean;
  readonly working: boolean;
  readonly threadKey: string | null;
  readonly providerEntry: ProviderInstanceEntry | null | undefined;
  readonly providerEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly helpers: ReadonlyArray<OrchestrationV2ThreadShell>;
  /** The draft this chat dictates into, so only the chat that listens shows the figure. */
  readonly voiceOwnerKey: string;
}

/**
 * The dots behind a chat. A wave means something happened: you typed or sent, or an AI started or
 * finished, in that AI's color. A new chat shows the dots at rest; a running chat only its waves.
 */
export function AgentField({
  themeKey,
  ...props
}: AgentFieldProps & { readonly themeKey: string }) {
  const effects = useVisualEffects();
  if (effects === "off") return null;
  // The canvas reads its text color once, so a theme change starts a new one.
  return <Field key={`${effects}:${themeKey}`} full={effects === "full"} {...props} />;
}

function Field({
  full,
  resting,
  working,
  threadKey,
  providerEntry,
  providerEntries,
  helpers,
  voiceOwnerKey,
}: AgentFieldProps & { readonly full: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<AgentFieldEngine | null>(null);
  const previousRef = useRef<{
    threadKey: string | null;
    working: boolean;
    active: ReadonlyMap<string, string | null>;
  } | null>(null);
  const color = providerWaveColor(providerEntry);
  const { session } = useRetainedVoiceInputSession(useVoiceTranscriptionDestination());
  const { state: voice, target } = useVoiceInputSessionSnapshot(session);
  const readAloud = useSyncExternalStore(
    readAloudController.subscribe,
    readAloudController.getSnapshot,
  );
  const dictation = target?.ownerKey === voiceOwnerKey ? DICTATION_MODES[voice.phase] : undefined;
  const figureMode = dictation ?? READ_ALOUD_MODES[readAloud.status] ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the canvas engine and the pointer and typing listeners that feed it
  useEffect(() => {
    const canvas = canvasRef.current;
    const view = canvas?.ownerDocument.defaultView;
    const area = canvas ? chatColumn(canvas) : null;
    if (!canvas || !area || !view) return;
    const engine = createAgentFieldEngine(canvas, view, {
      full,
      figureBase: () => figureBase(canvas),
    });
    engineRef.current = engine;
    if (engine === null || !full) {
      return () => {
        engine?.dispose();
        engineRef.current = null;
      };
    }
    let lastTypingWaveAt = 0;
    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || canvas.dataset.resting !== "true") return;
      const field = canvas.getBoundingClientRect();
      engine.pointer(event.clientX - field.left, event.clientY - field.top);
    };
    const onInput = () => {
      const now = view.performance.now();
      if (canvas.dataset.resting !== "true" || now - lastTypingWaveAt < TYPING_WAVE_GAP_MS) return;
      lastTypingWaveAt = now;
      const field = canvas.getBoundingClientRect();
      const selection = view.getSelection();
      const caret =
        selection && selection.rangeCount > 0
          ? selection.getRangeAt(0).getBoundingClientRect()
          : null;
      const origin =
        caret && caret.height > 0
          ? { x: caret.left - field.left, y: caret.top - field.top }
          : composerCenter(canvas);
      engine.wave({
        ...origin,
        strength: 0.6,
        reach: 640,
        color: canvas.dataset.color || null,
      });
    };
    area.addEventListener("pointermove", onPointerMove, { passive: true });
    area.addEventListener("beforeinput", onInput, true);
    return () => {
      area.removeEventListener("pointermove", onPointerMove);
      area.removeEventListener("beforeinput", onInput, true);
      engine.dispose();
      engineRef.current = null;
    };
  }, [full]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fades the canvas grid and opens a new chat with one wave
  useEffect(() => {
    const canvas = canvasRef.current;
    const engine = engineRef.current;
    if (!canvas || !engine) return;
    engine.setResting(resting);
    if (resting) {
      engine.wave({ ...composerCenter(canvas), strength: 0.5, reach: 1100, color: null });
    }
  }, [resting]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- shapes the canvas dots into the voice figure and feeds it the live level without a render
  useEffect(() => {
    const canvas = canvasRef.current;
    const engine = engineRef.current;
    if (!canvas || !engine) return;
    if (figureMode === null) {
      engine.setFigure(null);
      return;
    }
    const figureColor = dictation ? null : color;
    engine.setFigure({
      mode: figureMode,
      color: figureColor,
      behindMessages: !resting,
    });
    engine.setResting(false);
    let lastWaveAt = 0;
    const hear = (level: number) => {
      engine.hear(level);
      const now = performance.now();
      if (!full || level < VOICE_WAVE_LEVEL || now - lastWaveAt < VOICE_WAVE_GAP_MS) return;
      lastWaveAt = now;
      const base = figureBase(canvas);
      engine.wave({
        x: base.x,
        y: base.y - 200,
        strength: level * 0.4,
        reach: 760,
        color: figureColor,
      });
    };
    const unsubscribe =
      dictation === undefined
        ? readAloudController.subscribeLevel(hear)
        : dictation === "listening"
          ? session?.subscribeLevel(() =>
              hear(liftMicrophoneLevel(session.getLevelHistory().at(-1) ?? 0)),
            )
          : undefined;
    return () => {
      unsubscribe?.();
      engine.hear(0);
      engine.setResting(resting);
    };
  }, [color, dictation, figureMode, full, resting, session]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- turns finished state changes into canvas waves; opening another chat only records its state
  useEffect(() => {
    const canvas = canvasRef.current;
    const engine = engineRef.current;
    const previous = previousRef.current;
    const active = new Map<string, string | null>();
    for (const helper of helpers) {
      if (!isSubagentShellActive(helper)) continue;
      const entry = providerEntries.find(
        (candidate) => candidate.instanceId === helper.modelSelection.instanceId,
      );
      active.set(helper.id, providerWaveColor(entry));
    }
    previousRef.current = { threadKey, working, active };
    if (!canvas || !engine || previous === null || previous.threadKey !== threadKey) return;
    if (working !== previous.working) {
      const center = composerCenter(canvas);
      engine.wave({ ...center, strength: working ? 1 : 0.85, reach: 1500, color });
      if (!working) {
        engine.wave({ ...center, strength: 0.7, reach: 1500, color, delayMs: 200 });
      }
    }
    for (const [id, helperColor] of active) {
      if (previous.active.has(id)) continue;
      engine.wave({ ...composerCenter(canvas), strength: 0.5, reach: 900, color: helperColor });
    }
    for (const [id, helperColor] of previous.active) {
      if (active.has(id)) continue;
      engine.wave({ ...helperOrigin(id, canvas), strength: 0.6, reach: 800, color: helperColor });
    }
  }, [color, helpers, providerEntries, threadKey, working]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      data-agent-field=""
      data-resting={resting}
      data-color={color ?? ""}
      className="pointer-events-none absolute inset-0 -z-10 size-full text-foreground"
    />
  );
}
