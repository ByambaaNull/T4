import * as Schema from "effect/Schema";

import { ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";

export const NightJobStatus = Schema.Literals([
  "waiting",
  "working",
  "done",
  /** The agent asked something only the user can answer; its chat stays open. */
  "needsYou",
  "failed",
  "stopped",
]);
export type NightJobStatus = typeof NightJobStatus.Type;

export const NightJob = Schema.Struct({
  id: ThreadId,
  projectId: ProjectId,
  text: TrimmedNonEmptyString,
  /** Who may do it. With several, the one with the most tokens left goes first. */
  agents: Schema.NonEmptyArray(ModelSelection),
  /** The text ends with a team block. The first agent leads; the others take over in order. */
  team: Schema.Boolean,
  status: NightJobStatus,
  current: Schema.NullOr(ModelSelection),
  /** The chat exists. Its id is the job's id, so a restart cannot start the job twice. */
  launched: Schema.Boolean,
  /** The job stopped early and waits for an agent to carry on in the same chat. */
  resume: Schema.Boolean,
  /** The run already judged, so its failure is not counted again. */
  judgedRunId: Schema.NullOr(Schema.String),
  tries: Schema.Number,
  /** Agents to leave alone until a time, keyed `<instance>/<model>`. */
  restingUntil: Schema.Record(Schema.String, Schema.Number),
  startedAt: Schema.NullOr(Schema.Number),
  /** When the current agent began, for the time limit. */
  agentStartedAt: Schema.NullOr(Schema.Number),
  endedAt: Schema.NullOr(Schema.Number),
  /** Why it ended, or the start of the agent's report. */
  note: Schema.NullOr(Schema.String),
  /** Works in its own copy of the project, which stays untouched until the user keeps the work. */
  separateCopy: Schema.Boolean,
  kept: Schema.Boolean,
});
export type NightJob = typeof NightJob.Type;

export const NightQueueMode = Schema.Literals(["off", "untilEmpty", "always"]);
export type NightQueueMode = typeof NightQueueMode.Type;

export const NightQueue = Schema.Struct({
  mode: NightQueueMode,
  hoursPerJob: Schema.Number,
  /** No allowed agent is free: signed out, turned off, or out of tokens. */
  waitingForAgent: Schema.Boolean,
  jobs: Schema.Array(NightJob),
});
export type NightQueue = typeof NightQueue.Type;

export const AddNightJobInput = Schema.Struct({
  /** Null gives the job a new folder of its own, outside every project. */
  projectId: Schema.NullOr(ProjectId),
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(40_000)),
  agents: Schema.NonEmptyArray(ModelSelection),
  team: Schema.optionalKey(Schema.Boolean),
});
export type AddNightJobInput = typeof AddNightJobInput.Type;

export const SetNightQueueInput = Schema.Struct({
  mode: Schema.optionalKey(NightQueueMode),
  hoursPerJob: Schema.optionalKey(
    Schema.Number.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(24)),
  ),
});
export type SetNightQueueInput = typeof SetNightQueueInput.Type;

export const NightJobInput = Schema.Struct({ id: ThreadId });
export type NightJobInput = typeof NightJobInput.Type;

export class NightQueueError extends Schema.TaggedError<NightQueueError>()("NightQueueError", {
  message: TrimmedNonEmptyString,
  cause: Schema.optional(Schema.Defect()),
}) {}
