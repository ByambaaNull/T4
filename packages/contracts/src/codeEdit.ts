import * as Schema from "effect/Schema";

import { NonNegativeInt, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";

export const CODE_EDIT_CONTEXT_MAX_LENGTH = 48_000;
export const CODE_EDIT_SELECTION_MAX_LENGTH = 64_000;
export const CODE_EDIT_INSTRUCTION_MAX_LENGTH = 8_000;

/** Asks a model for the text that replaces `selection`; nothing is written to disk. */
export const CodeEditInput = Schema.Struct({
  /** `complete` predicts what belongs at the cursor, so it takes no instruction. */
  kind: Schema.Literals(["edit", "complete"]),
  projectId: Schema.optional(Schema.NullOr(ProjectId)),
  path: Schema.NonEmptyString.check(Schema.isMaxLength(4096)),
  before: Schema.String.check(Schema.isMaxLength(CODE_EDIT_CONTEXT_MAX_LENGTH)),
  selection: Schema.String.check(Schema.isMaxLength(CODE_EDIT_SELECTION_MAX_LENGTH)),
  after: Schema.String.check(Schema.isMaxLength(CODE_EDIT_CONTEXT_MAX_LENGTH)),
  instruction: Schema.String.check(Schema.isMaxLength(CODE_EDIT_INSTRUCTION_MAX_LENGTH)),
  modelSelection: ModelSelection,
});
export type CodeEditInput = typeof CodeEditInput.Type;

export const CodeEditUsage = Schema.Struct({
  inputTokens: NonNegativeInt,
  outputTokens: NonNegativeInt,
  /** At API prices, which a subscription does not charge; null when the price is unknown. */
  costUsd: Schema.NullOr(Schema.Number),
  /** The provider does not report its usage, so this is counted from the text. */
  estimated: Schema.Boolean,
});
export type CodeEditUsage = typeof CodeEditUsage.Type;

export const CodeEditResult = Schema.Struct({
  replacement: Schema.String,
  /** One line from the model on what it changed and why. */
  reason: Schema.optional(Schema.String),
  usage: Schema.optional(CodeEditUsage),
});
export type CodeEditResult = typeof CodeEditResult.Type;

export class CodeEditError extends Schema.TaggedError<CodeEditError>()("CodeEditError", {
  detail: TrimmedNonEmptyString,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}
