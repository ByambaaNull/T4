import * as Schema from "effect/Schema";

import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const FILE_LOCKS_MAX_PER_PROJECT = 200;

const RelativePath = Schema.NonEmptyString.check(Schema.isMaxLength(4096));

/** Files no agent may change. Paths are relative to the workspace, so a worktree shares them. */
export const FileLocks = Schema.Struct({
  projects: Schema.Record(Schema.String, Schema.Array(RelativePath)),
  /** Changes an agent made anyway and that were undone, newest last. */
  restored: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      projectId: ProjectId,
      relativePath: RelativePath,
      /** False when the file could not be put back. */
      succeeded: Schema.Boolean,
    }),
  ),
});
export type FileLocks = typeof FileLocks.Type;

export const SetFileLockInput = Schema.Struct({
  projectId: ProjectId,
  cwd: TrimmedNonEmptyString,
  relativePath: RelativePath,
  locked: Schema.Boolean,
});
export type SetFileLockInput = typeof SetFileLockInput.Type;

export class FileLocksError extends Schema.TaggedError<FileLocksError>()("FileLocksError", {
  detail: TrimmedNonEmptyString,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}
