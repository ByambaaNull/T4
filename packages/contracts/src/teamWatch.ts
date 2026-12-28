import * as Schema from "effect/Schema";

import { NonNegativeInt, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

/** What an AI is busy with; clients put the kind into words. */
export const WatchActivity = Schema.Struct({
  kind: Schema.Literals(["command", "edit", "read", "search", "think", "write", "team", "tool"]),
  /** A command, a file or a search; empty when there is nothing worth showing. */
  detail: Schema.String,
});
export type WatchActivity = typeof WatchActivity.Type;

export const WatchState = Schema.Literals([
  "needsYou",
  "stuck",
  "checking",
  "working",
  "failed",
  "stopped",
  "finished",
]);
export type WatchState = typeof WatchState.Type;

export const WatchHelper = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  instanceId: ProviderInstanceId,
  model: Schema.NullOr(Schema.String),
  state: WatchState,
  doing: Schema.NullOr(WatchActivity),
  startedAt: Schema.NullOr(Schema.String),
  tokens: NonNegativeInt,
});
export type WatchHelper = typeof WatchHelper.Type;

export const WatchChat = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  project: Schema.NullOr(Schema.String),
  title: Schema.String,
  instanceId: ProviderInstanceId,
  model: Schema.String,
  state: WatchState,
  doing: Schema.NullOr(WatchActivity),
  startedAt: Schema.NullOr(Schema.String),
  endedAt: Schema.NullOr(Schema.String),
  /** Of the chat and its helpers, for turns that ended; a running turn reports none. */
  tokens: NonNegativeInt,
  tokenLimit: Schema.NullOr(NonNegativeInt),
  /** The thread that waits for the user, which can be a helper's. */
  needsThreadId: Schema.NullOr(ThreadId),
  /** How the project's own build and tests went after the last turn; null when not asked for. */
  checks: Schema.NullOr(
    Schema.Struct({
      status: Schema.Literals(["running", "passed", "failed", "none"]),
      round: NonNegativeInt,
      rounds: NonNegativeInt,
    }),
  ),
  helpers: Schema.Array(WatchHelper),
  /** The tasks its leader wrote down; null without any. */
  plan: Schema.NullOr(
    Schema.Struct({
      done: NonNegativeInt,
      total: NonNegativeInt,
      /** Titles of the ones that have not started. */
      waiting: Schema.Array(Schema.String),
    }),
  ),
});
export type WatchChat = typeof WatchChat.Type;

export const WatchSnapshot = Schema.Struct({ chats: Schema.Array(WatchChat) });
export type WatchSnapshot = typeof WatchSnapshot.Type;

export const WorkReportInput = Schema.Struct({ since: Schema.String });
export type WorkReportInput = typeof WorkReportInput.Type;

export const WorkReport = Schema.Struct({
  chats: Schema.Array(
    Schema.Struct({
      ...WatchChat.fields,
      filesChanged: NonNegativeInt,
      /** The start of the AI's last message. */
      summary: Schema.String,
    }),
  ),
  agents: Schema.Array(
    Schema.Struct({
      instanceId: ProviderInstanceId,
      model: Schema.String,
      tokens: NonNegativeInt,
      turns: NonNegativeInt,
    }),
  ),
});
export type WorkReport = typeof WorkReport.Type;

export class TeamWatchError extends Schema.TaggedError<TeamWatchError>()("TeamWatchError", {
  detail: TrimmedNonEmptyString,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}
