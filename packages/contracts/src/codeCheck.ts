import * as Schema from "effect/Schema";

import { NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const CODE_CHECK_CONTENTS_MAX_LENGTH = 1_000_000;

const CodePosition = Schema.Struct({ line: NonNegativeInt, character: NonNegativeInt });

const CodeFile = {
  cwd: TrimmedNonEmptyString,
  relativePath: Schema.NonEmptyString.check(Schema.isMaxLength(4096)),
  /** What the editor shows, which may not be on disk yet. */
  contents: Schema.String.check(Schema.isMaxLength(CODE_CHECK_CONTENTS_MAX_LENGTH)),
};

export const CodeCheckInput = Schema.Struct(CodeFile);
export type CodeCheckInput = typeof CodeCheckInput.Type;

export const CodeProblem = Schema.Struct({
  severity: Schema.Literals(["error", "warning", "info"]),
  message: Schema.String,
  code: Schema.optional(Schema.Int),
  /** Zero-based, as in the editor. */
  start: CodePosition,
  end: CodePosition,
});
export type CodeProblem = typeof CodeProblem.Type;

export const CodeCheckResult = Schema.Struct({ problems: Schema.Array(CodeProblem) });
export type CodeCheckResult = typeof CodeCheckResult.Type;

export const CodeDefinitionInput = Schema.Struct({ ...CodeFile, position: CodePosition });
export type CodeDefinitionInput = typeof CodeDefinitionInput.Type;

export const CodeDefinitionResult = Schema.Struct({
  definition: Schema.NullOr(
    Schema.Struct({
      /** Relative inside the workspace, absolute outside it. */
      path: Schema.String,
      start: CodePosition,
    }),
  ),
});
export type CodeDefinitionResult = typeof CodeDefinitionResult.Type;

export class CodeCheckError extends Schema.TaggedError<CodeCheckError>()("CodeCheckError", {
  /** `unsupported` stays true until the project changes, so asking again soon is no use. */
  reason: Schema.Literals(["unsupported", "failed"]),
  detail: TrimmedNonEmptyString,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}
