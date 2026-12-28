/**
 * Keeps agents off the files a user locked. While an agent works in a workspace its locked files
 * are read-only on disk, which stops ordinary edits in every provider. An agent can lift that, so
 * the files are also compared with how they were when it started, and put back.
 */
// oxlint-disable effecttsgo/node-builtin-import -- needs the write bit alone, which FileSystem has no call for.
import * as NodeFSP from "node:fs/promises";

import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  FILE_LOCKS_MAX_PER_PROJECT,
  FileLocks as FileLocksState,
  FileLocksError,
  type SetFileLockInput,
} from "@t3tools/contracts/fileLocks";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../config.ts";

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_RESTORED = 20;
const WRITE_BITS = 0o222;

const StoredLocks = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Array(Schema.String)),
);
const decodeLocks = Schema.decodeUnknownEffect(StoredLocks);
const encodeLocks = Schema.encodeEffect(StoredLocks);

interface GuardedFile {
  readonly contents: Buffer;
  readonly mode: number;
}
interface Guard {
  readonly projectId: ProjectId;
  readonly cwd: string;
  agents: number;
  readonly files: Map<string, GuardedFile>;
}

export class FileLocks extends Context.Service<
  FileLocks,
  {
    readonly changes: Stream.Stream<FileLocksState>;
    readonly list: (projectId: ProjectId) => Effect.Effect<ReadonlyArray<string>>;
    readonly set: (input: SetFileLockInput) => Effect.Effect<void, FileLocksError>;
    /** Guards the workspace until the returned effect runs. */
    readonly guard: (input: {
      readonly projectId: ProjectId;
      readonly cwd: string;
    }) => Effect.Effect<Effect.Effect<void>>;
    /** Puts changed locked files back while the guard stays on. */
    readonly enforce: (cwd: string) => Effect.Effect<void>;
    readonly isAgentWorking: (cwd: string) => boolean;
  }
>()("t3/workspace/FileLocks") {}

const isMissing = (cause: unknown) => (cause as NodeJS.ErrnoException).code === "ENOENT";

const diskError = (cause: unknown) =>
  new FileLocksError({ detail: "Couldn't change a locked file on disk.", cause });

async function readGuarded(absolutePath: string): Promise<GuardedFile | null> {
  const info = await NodeFSP.lstat(absolutePath);
  if (!info.isFile() || info.size > MAX_FILE_BYTES) return null;
  return { contents: await NodeFSP.readFile(absolutePath), mode: info.mode & 0o777 };
}

/** @public */
export const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const file = path.join(config.stateDir, "file-locks.json");
  const lock = yield* Semaphore.make(1);
  const guards = new Map<string, Guard>();
  let restoredCount = 0;

  const load = Effect.gen(function* () {
    if (!(yield* fs.exists(file))) return {};
    return yield* fs.readFileString(file).pipe(Effect.flatMap(decodeLocks));
  }).pipe(
    Effect.catch((cause) =>
      // Moved aside, or the next change would overwrite a list the user may want back.
      Effect.logError("Couldn't read the locked files, so none are locked.", { file, cause }).pipe(
        Effect.andThen(fs.rename(file, `${file}.unreadable`)),
        Effect.catch((error) => Effect.logWarning("Couldn't move the locked files list.", error)),
        Effect.as({}),
      ),
    ),
  );
  const ref = yield* SubscriptionRef.make<FileLocksState>({
    projects: yield* load,
    restored: [],
  });
  const list = (projectId: ProjectId) =>
    Effect.map(SubscriptionRef.get(ref), (state) => state.projects[projectId] ?? []);

  const absoluteOf = (cwd: string, relativePath: string) => path.resolve(cwd, relativePath);
  const keyOf = (cwd: string) => path.resolve(cwd);

  const addFile = Effect.fnUntraced(function* (guard: Guard, relativePath: string) {
    const target = absoluteOf(guard.cwd, relativePath);
    yield* Effect.tryPromise({
      try: async () => {
        const guarded = await readGuarded(target);
        if (guarded === null) return;
        guard.files.set(relativePath, guarded);
        await NodeFSP.chmod(target, guarded.mode & ~WRITE_BITS);
      },
      catch: diskError,
    }).pipe(
      Effect.catchIf(
        (error) => isMissing(error.cause),
        () => Effect.void,
      ),
      Effect.catch((cause) =>
        Effect.logWarning("Couldn't make a locked file read-only.", { target, cause }),
      ),
    );
  });
  const removeFile = Effect.fnUntraced(function* (guard: Guard, relativePath: string) {
    const guarded = guard.files.get(relativePath);
    guard.files.delete(relativePath);
    if (!guarded) return;
    const target = absoluteOf(guard.cwd, relativePath);
    // A crash can leave a file read-only, and the next guard then reads that as its own mode.
    yield* Effect.tryPromise({
      try: () => NodeFSP.chmod(target, guarded.mode | 0o200),
      catch: diskError,
    }).pipe(
      Effect.catchIf(
        (error) => isMissing(error.cause),
        () => Effect.void,
      ),
      Effect.catch((cause) =>
        Effect.logWarning("Couldn't make a locked file writable again.", { target, cause }),
      ),
    );
  });

  const enforceGuard = Effect.fnUntraced(function* (guard: Guard) {
    for (const [relativePath, guarded] of guard.files) {
      const target = absoluteOf(guard.cwd, relativePath);
      const succeeded = yield* Effect.tryPromise({
        try: async () => {
          const current = await NodeFSP.readFile(target).catch((cause: unknown) => {
            if (isMissing(cause)) return null;
            throw cause;
          });
          if (current?.equals(guarded.contents)) return null;
          await NodeFSP.mkdir(path.dirname(target), { recursive: true });
          if (current !== null) await NodeFSP.chmod(target, guarded.mode | 0o200);
          await NodeFSP.writeFile(target, guarded.contents);
          await NodeFSP.chmod(target, guarded.mode & ~WRITE_BITS);
          return true;
        },
        catch: diskError,
      }).pipe(
        Effect.catch((cause) =>
          Effect.logError("Couldn't put a locked file back.", { target, cause }).pipe(
            Effect.as(false),
          ),
        ),
      );
      if (succeeded === null) continue;
      const id = `${yield* Clock.currentTimeMillis}-${++restoredCount}`;
      yield* SubscriptionRef.update(ref, (state) => ({
        ...state,
        restored: [
          ...state.restored,
          { id, projectId: guard.projectId, relativePath, succeeded },
        ].slice(-MAX_RESTORED),
      }));
    }
  });

  const set = Effect.fn("FileLocks.set")(function* (input: SetFileLockInput) {
    const relativePath = path.normalize(input.relativePath).replaceAll(path.sep, "/");
    if (path.isAbsolute(input.relativePath) || relativePath.split("/")[0] === "..") {
      return yield* new FileLocksError({ detail: "Only files inside the project can be locked." });
    }
    const target = absoluteOf(input.cwd, relativePath);
    if (input.locked) {
      const info = yield* Effect.tryPromise({
        try: () => NodeFSP.lstat(target),
        catch: (cause) => new FileLocksError({ detail: "Couldn't find that file.", cause }),
      });
      if (!info.isFile()) {
        return yield* new FileLocksError({
          detail: "Only files can be locked, not folders or links.",
        });
      }
      if (info.size > MAX_FILE_BYTES) {
        return yield* new FileLocksError({ detail: "Files over 10 MB can't be locked." });
      }
    }
    const state = yield* SubscriptionRef.get(ref);
    const current = state.projects[input.projectId] ?? [];
    const without = current.filter((entry) => entry !== relativePath);
    if (input.locked && without.length >= FILE_LOCKS_MAX_PER_PROJECT) {
      return yield* new FileLocksError({
        detail: `A project can have ${FILE_LOCKS_MAX_PER_PROJECT} locked files.`,
      });
    }
    const projects = {
      ...state.projects,
      [input.projectId]: input.locked ? [...without, relativePath] : without,
    };
    yield* encodeLocks(projects).pipe(
      Effect.flatMap((contents) => writeFileStringAtomically({ filePath: file, contents })),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError(
        (cause) => new FileLocksError({ detail: "Couldn't save the locked files.", cause }),
      ),
    );
    yield* SubscriptionRef.update(ref, (latest) => ({ ...latest, projects }));
    for (const guard of guards.values()) {
      if (guard.projectId !== input.projectId) continue;
      if (!input.locked) yield* removeFile(guard, relativePath);
      else if (!guard.files.has(relativePath)) yield* addFile(guard, relativePath);
    }
  }, lock.withPermit);

  const guard = Effect.fn("FileLocks.guard")(function* (input: {
    readonly projectId: ProjectId;
    readonly cwd: string;
  }) {
    const key = keyOf(input.cwd);
    const active =
      guards.get(key) ??
      ({ projectId: input.projectId, cwd: key, agents: 0, files: new Map() } satisfies Guard);
    guards.set(key, active);
    active.agents += 1;
    if (active.agents === 1) {
      for (const relativePath of yield* list(active.projectId)) {
        yield* addFile(active, relativePath);
      }
    }
    let released = false;
    return Effect.suspend(() => {
      if (released) return Effect.void;
      released = true;
      return Effect.gen(function* () {
        yield* enforceGuard(active);
        active.agents -= 1;
        if (active.agents > 0) return;
        guards.delete(key);
        for (const relativePath of Array.from(active.files.keys())) {
          yield* removeFile(active, relativePath);
        }
      }).pipe(lock.withPermit, Effect.uninterruptible);
    });
  }, lock.withPermit);

  return FileLocks.of({
    changes: SubscriptionRef.changes(ref),
    list,
    set,
    guard,
    enforce: Effect.fn("FileLocks.enforce")(function* (cwd) {
      const active = guards.get(keyOf(cwd));
      if (active !== undefined) yield* enforceGuard(active);
    }, lock.withPermit),
    isAgentWorking: (cwd) => guards.has(keyOf(cwd)),
  });
});

export const layer = Layer.effect(FileLocks, make);

/** Told to the agent with the user's message, so it plans around the files instead of hitting them. */
export const lockedFilesNote = (paths: ReadonlyArray<string>) =>
  [
    "[Locked files]",
    "The user locked the files below. Do not change, move or delete them, and do not lift their read-only flag: any change is undone. If the task needs one changed, say so and leave it to the user.",
    ...paths.map((entry) => `- ${entry}`),
  ].join("\n");
