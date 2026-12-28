import * as Schema from "effect/Schema";

import { NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { CODE_CHECK_CONTENTS_MAX_LENGTH } from "./codeCheck.ts";

const Contents = Schema.String.check(Schema.isMaxLength(CODE_CHECK_CONTENTS_MAX_LENGTH));
const RelativePath = Schema.NonEmptyString.check(Schema.isMaxLength(4096));

/** Runs the project's tests with an edit in place, then puts the file back. */
export const EditProofInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  relativePath: RelativePath,
  /** What the file holds now; the run is refused when the disk says otherwise. */
  before: Contents,
  after: Contents,
  command: TrimmedNonEmptyString.check(Schema.isMaxLength(2000)),
});
export type EditProofInput = typeof EditProofInput.Type;

export const EditProofResult = Schema.Struct({
  status: Schema.Literals(["passed", "failed", "timed-out"]),
  /** The same command failed without the edit too. Null when that was not tried. */
  failedBefore: Schema.NullOr(Schema.Boolean),
  /** The end of what the command printed. */
  output: Schema.String,
  seconds: NonNegativeInt,
});
export type EditProofResult = typeof EditProofResult.Type;

export const SuggestTestCommandInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  relativePath: RelativePath,
});
export type SuggestTestCommandInput = typeof SuggestTestCommandInput.Type;

export const SuggestTestCommandResult = Schema.Struct({ command: Schema.NullOr(Schema.String) });
export type SuggestTestCommandResult = typeof SuggestTestCommandResult.Type;

export class EditProofError extends Schema.TaggedError<EditProofError>()("EditProofError", {
  detail: TrimmedNonEmptyString,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}
