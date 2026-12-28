import * as Schema from "effect/Schema";

import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const TEAM_NOTE_MAX_LENGTH = 400;

/** A lasting fact about a project that every new chat and helper is told. */
export const TeamNote = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  /** What the note is about, relative to the project. */
  files: Schema.Array(Schema.String),
  /** Who learned it, as `<instance>/<model>`; null for the user. */
  by: Schema.NullOr(Schema.String),
  at: Schema.String,
  /** True once one of its files changed after the note was written. */
  outdated: Schema.Boolean,
});
export type TeamNote = typeof TeamNote.Type;

export const TeamMemoryInput = Schema.Struct({ projectId: ProjectId });

export const ChangeTeamMemoryInput = Schema.Struct({
  projectId: ProjectId,
  change: Schema.Union([
    Schema.Struct({
      type: Schema.Literal("add"),
      text: TrimmedNonEmptyString.check(Schema.isMaxLength(TEAM_NOTE_MAX_LENGTH)),
    }),
    Schema.Struct({ type: Schema.Literal("remove"), id: Schema.String }),
  ]),
});
export type ChangeTeamMemoryInput = typeof ChangeTeamMemoryInput.Type;

export class TeamMemoryError extends Schema.TaggedError<TeamMemoryError>()("TeamMemoryError", {
  detail: TrimmedNonEmptyString,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}
