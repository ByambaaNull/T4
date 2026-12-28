/**
 * The tasks leaders wrote down for their helpers, kept so a restart loses none. It only remembers;
 * `TeamBoardRunner` moves the work on.
 */
import { ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { StoredTeamTask } from "@t3tools/contracts/teamBoard";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";

const MAX_BOARDS = 50;

const Board = Schema.Struct({ projectId: ProjectId, tasks: Schema.Array(StoredTeamTask) });
export type Board = typeof Board.Type;
const StoredBoards = Schema.fromJsonString(Schema.Record(Schema.String, Board));
const decodeBoards = Schema.decodeUnknownEffect(StoredBoards);
const encodeBoards = Schema.encodeEffect(StoredBoards);

export class TeamBoardError extends Schema.TaggedError<TeamBoardError>()("TeamBoardError", {
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}

export const hasEnded = ({ state }: StoredTeamTask) =>
  state !== "waiting" && state !== "working" && state !== "testing";

/** Whether every task this one needs is done. */
export const isFree = (task: StoredTeamTask, tasks: ReadonlyArray<StoredTeamTask>) =>
  (task.after ?? []).every((id) => tasks.find((other) => other.id === id)?.state === "done");

export class TeamBoards extends Context.Service<
  TeamBoards,
  {
    readonly get: (chat: ThreadId) => Board | undefined;
    readonly chats: () => ReadonlyArray<ThreadId>;
    readonly set: (chat: ThreadId, board: Board | null) => Effect.Effect<void, TeamBoardError>;
    /** Whether T4 still has a step to do here itself, so the chat has not finished yet. */
    readonly isActive: (chat: ThreadId) => boolean;
  }
>()("t3/teamBoard/TeamBoards") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const file = path.join(config.stateDir, "team-boards.json");
  const lock = yield* Semaphore.make(1);

  let boards: typeof StoredBoards.Type = yield* Effect.gen(function* () {
    if (!(yield* fs.exists(file))) return {};
    return yield* fs.readFileString(file).pipe(Effect.flatMap(decodeBoards));
  }).pipe(
    Effect.catch((cause) =>
      Effect.logError("Couldn't read the team boards, so they start empty.", { file, cause }).pipe(
        Effect.andThen(fs.rename(file, `${file}.unreadable`)),
        Effect.catch((error) => Effect.logWarning("Couldn't move the team boards.", error)),
        Effect.as({}),
      ),
    ),
  );
  const isActive = (chat: string) => {
    const tasks = boards[chat]?.tasks ?? [];
    return tasks.some(
      (task) => !task.told && (hasEnded(task) || task.state !== "waiting" || isFree(task, tasks)),
    );
  };

  const set = Effect.fn("TeamBoards.set")(function* (chat: ThreadId, board: Board | null) {
    const { [chat]: _old, ...others } = boards;
    const kept = Object.entries(others);
    // The oldest finished boards go first; one with work left never does.
    let extra = kept.length + 1 - MAX_BOARDS;
    const next = Object.fromEntries([
      ...kept.filter(([id]) => extra <= 0 || isActive(id) || extra-- <= 0),
      ...(board === null ? [] : [[chat, board] as const]),
    ]);
    yield* encodeBoards(next).pipe(
      Effect.flatMap((contents) => writeFileStringAtomically({ filePath: file, contents })),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError(
        (cause) => new TeamBoardError({ detail: "Couldn't save the team's tasks.", cause }),
      ),
    );
    boards = next;
  }, lock.withPermit);

  return TeamBoards.of({
    get: (chat) => boards[chat],
    chats: () => Object.keys(boards) as Array<ThreadId>,
    set,
    isActive,
  });
});

export const layer = Layer.effect(TeamBoards, make);
