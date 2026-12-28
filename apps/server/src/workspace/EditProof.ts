/**
 * Runs the user's tests against an AI edit before they accept it. The edit is written into the
 * project itself, because a copy would need its own installed dependencies and links. A journal
 * puts the file back if the server dies meanwhile.
 */
import {
  EditProofError,
  type EditProofInput,
  type EditProofResult,
  type SuggestTestCommandInput,
  type SuggestTestCommandResult,
} from "@t3tools/contracts/editProof";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as FileLocks from "./FileLocks.ts";
import * as KnownWorkspaces from "./KnownWorkspaces.ts";
import { packageManager, packageScripts, runProjectCommand } from "./projectCommands.ts";
import * as WorkspacePaths from "./WorkspacePaths.ts";

const Journal = Schema.fromJsonString(
  Schema.Struct({ file: Schema.String, original: Schema.String, edited: Schema.String }),
);
const decodeJournal = Schema.decodeUnknownEffect(Journal);
const encodeJournal = Schema.encodeEffect(Journal);
export class EditProof extends Context.Service<
  EditProof,
  {
    readonly run: (input: EditProofInput) => Effect.Effect<EditProofResult, EditProofError>;
    readonly suggestCommand: (
      input: SuggestTestCommandInput,
    ) => Effect.Effect<SuggestTestCommandResult, EditProofError>;
  }
>()("t3/workspace/EditProof") {}

const normalized = (text: string) => text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");

/** The edit with the byte order mark and line endings the file has on disk. */
export function matchFileFormat(onDisk: string, edited: string): string {
  const body = normalized(edited);
  return (
    (onDisk.startsWith("\uFEFF") ? "\uFEFF" : "") +
    (onDisk.includes("\r\n") ? body.replaceAll("\n", "\r\n") : body)
  );
}

const failed = (detail: string) => (cause: unknown) => new EditProofError({ detail, cause });

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const processes = yield* ProcessRunner.ProcessRunner;
  const locks = yield* FileLocks.FileLocks;
  const workspacePaths = yield* WorkspacePaths.WorkspacePaths;
  const knownWorkspaces = yield* KnownWorkspaces.KnownWorkspaces;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const journalPath = path.join(config.stateDir, "edit-proof.json");
  const busy = yield* Ref.make(false);

  /** False when something else changed the file meanwhile, so it was left alone. */
  const putBack = Effect.fn("EditProof.putBack")(function* (journal: typeof Journal.Type) {
    const isOurs = (yield* fs.readFileString(journal.file)) === journal.edited;
    if (isOurs) yield* fs.writeFileString(journal.file, journal.original);
    yield* fs.remove(journalPath, { force: true });
    return isOurs;
  });

  yield* Effect.gen(function* () {
    if (!(yield* fs.exists(journalPath))) return;
    const journal = yield* fs.readFileString(journalPath).pipe(Effect.flatMap(decodeJournal));
    const restored = yield* putBack(journal);
    yield* Effect.logWarning("Found an unfinished test of an AI edit.", {
      file: journal.file,
      restored,
    });
  }).pipe(
    Effect.catch((cause) =>
      Effect.logError("Couldn't undo an unfinished test of an AI edit.", { journalPath, cause }),
    ),
  );

  const resolveFile = Effect.fn("EditProof.resolveFile")(function* (
    cwd: string,
    relativePath: string,
  ) {
    yield* knownWorkspaces
      .assertContains(cwd)
      .pipe(Effect.mapError(failed("This folder is not one of your projects.")));
    const { absolutePath } = yield* workspacePaths
      .resolveRelativePathWithinRoot({ workspaceRoot: cwd, relativePath })
      .pipe(Effect.mapError(failed("That file is outside the project.")));
    // A link inside the project can point out of it.
    const real = yield* fs
      .realPath(absolutePath)
      .pipe(Effect.mapError(failed("Couldn't find that file.")));
    if (!(yield* knownWorkspaces.contains(real))) {
      return yield* new EditProofError({ detail: "That file is outside the project." });
    }
    return real;
  });

  const runCommand = (cwd: string, command: string) =>
    runProjectCommand(cwd, command).pipe(
      Effect.provideService(ProcessRunner.ProcessRunner, processes),
      Effect.mapError(failed("Couldn't start the test command.")),
    );

  const run = Effect.fn("EditProof.run")(function* (input: EditProofInput) {
    const file = yield* resolveFile(input.cwd, input.relativePath);
    if (locks.isAgentWorking(input.cwd)) {
      return yield* new EditProofError({
        detail: "An AI is working in this project. Wait for it to finish, then test the edit.",
      });
    }
    const startedAt = yield* Clock.currentTimeMillis;
    let leftAlone = false;
    const withEdit = yield* Effect.acquireUseRelease(
      Effect.gen(function* () {
        const bytes = yield* fs.readFile(file);
        const original = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
        if (!Buffer.from(original).equals(bytes)) {
          return yield* new EditProofError({ detail: "This file is not saved as UTF-8 text." });
        }
        if (normalized(original) !== normalized(input.before)) {
          return yield* new EditProofError({
            detail: "This file changed or is still saving. Try again in a moment.",
          });
        }
        const journal = { file, original, edited: matchFileFormat(original, input.after) };
        yield* fs.writeFileString(journalPath, yield* encodeJournal(journal), { mode: 0o600 });
        return journal;
      }),
      (journal) =>
        fs
          .writeFileString(file, journal.edited)
          .pipe(Effect.andThen(runCommand(input.cwd, input.command))),
      (journal) =>
        putBack(journal).pipe(
          Effect.map((restored) => {
            leftAlone = !restored;
          }),
        ),
    ).pipe(
      Effect.mapError((cause) =>
        cause._tag === "EditProofError"
          ? cause
          : failed("Couldn't put the edit in place, or couldn't undo it. Check the file.")(cause),
      ),
    );
    if (leftAlone) {
      return yield* new EditProofError({
        detail: "Something else changed this file during the test, so it was left as it is now.",
      });
    }
    // Only a failure needs the second run, which tells the edit's fault from an older one.
    const without =
      withEdit.status === "failed" ? yield* runCommand(input.cwd, input.command) : null;
    const seconds = Math.round(((yield* Clock.currentTimeMillis) - startedAt) / 1000);
    return {
      ...withEdit,
      failedBefore: without === null ? null : without.status !== "passed",
      seconds: Math.max(0, seconds),
    };
  });

  const suggestCommand = Effect.fn("EditProof.suggestCommand")(function* (
    input: SuggestTestCommandInput,
  ) {
    const file = yield* resolveFile(input.cwd, input.relativePath);
    const root = yield* fs
      .realPath(input.cwd)
      .pipe(Effect.mapError(failed("Couldn't find the project folder.")));
    const has = (directory: string, name: string) =>
      fs.exists(path.join(directory, name)).pipe(Effect.orElseSucceed(() => false));
    const folders: Array<string> = [];
    for (let folder = path.dirname(file); ; folder = path.dirname(folder)) {
      folders.push(folder);
      if (path.relative(root, folder) === "" || path.dirname(folder) === folder) break;
    }
    const manager = yield* packageManager(folders).pipe(Effect.provide(context));
    const inFolder = (folder: string, command: string) => {
      const relative = path.relative(root, folder);
      return relative === "" ? command : `cd "${relative}" && ${command}`;
    };
    for (const folder of folders) {
      const { test } = yield* packageScripts(folder).pipe(Effect.provide(context));
      if (test !== undefined) return { command: inFolder(folder, `${manager} test`) };
      for (const [marker, command] of [
        ["Cargo.toml", "cargo test"],
        ["go.mod", "go test ./..."],
        ["pytest.ini", "python -m pytest"],
        ["pyproject.toml", "python -m pytest"],
      ] as const) {
        if (yield* has(folder, marker)) return { command: inFolder(folder, command) };
      }
    }
    return { command: null };
  });

  return EditProof.of({
    // One at a time: two edits in the same project would test each other.
    run: Effect.fn("EditProof.runOnce")((input) =>
      Effect.acquireUseRelease(
        Ref.getAndSet(busy, true),
        (wasBusy) =>
          wasBusy
            ? Effect.fail(
                new EditProofError({ detail: "Another edit is being tested. Wait for it to end." }),
              )
            : run(input),
        (wasBusy) => (wasBusy ? Effect.void : Ref.set(busy, false)),
      ),
    ),
    suggestCommand,
  });
});

export const layer = Layer.effect(EditProof, make);
