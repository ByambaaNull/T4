import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export interface GenerationUsage {
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  /** Includes reasoning. */
  readonly outputTokens: number;
  /** What the provider says it charged; null when it does not say. */
  readonly costUsd: number | null;
}

/** Set by a caller that wants to know what its text generation used; runners report into it. */
export const GenerationUsageSink = Context.Reference<((usage: GenerationUsage) => void) | null>(
  "@t3tools/provider-core/GenerationUsageSink",
  { defaultValue: () => null },
);

export const reportGenerationUsage = (usage: GenerationUsage): Effect.Effect<void> =>
  Effect.map(GenerationUsageSink, (report) => report?.(usage));
