/** Finds and runs a project's own build and test commands. */
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../processRunner.ts";

const RUN_TIMEOUT = "5 minutes";
const OUTPUT_LENGTH = 6000;
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const HIDDEN_ENVIRONMENT = /^(?:T3CODE_|VITE_|ELECTRON_|NODE_OPTIONS$|PORT$)/i;
const SKIPPED_FOLDER = /^(?:\.|node_modules$|dist$|build$|out$|target$|vendor$)/u;
const MAX_FOLDERS = 4;

const PackageJson = Schema.fromJsonString(
  Schema.Struct({ scripts: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)) }),
);
const decodePackageJson = Schema.decodeUnknownEffect(PackageJson);

/** Runs one command through the shell; only a command that can't start at all is an error. */
export const runProjectCommand = Effect.fn("projectCommands.run")(function* (
  cwd: string,
  command: string,
) {
  const processes = yield* ProcessRunner.ProcessRunner;
  const environment = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  let output = "";
  const decoder = new TextDecoder();
  const result = yield* processes.run({
    command: platform === "win32" ? (environment.ComSpec ?? "cmd.exe") : "/bin/sh",
    args: [`${command} 2>&1`],
    shell: true,
    cwd,
    env: {
      ...Object.fromEntries(
        Object.entries(environment).filter(([name]) => !HIDDEN_ENVIRONMENT.test(name)),
      ),
      // Test runners watch for changes and never end without it.
      CI: "1",
      NO_COLOR: "1",
    },
    stdin: "",
    timeout: RUN_TIMEOUT,
    timeoutBehavior: "timedOutResult",
    outputMode: "truncate",
    onStdoutChunk: (chunk) => {
      output = (output + decoder.decode(chunk, { stream: true })).slice(-OUTPUT_LENGTH * 2);
    },
  });
  return {
    status: result.timedOut
      ? ("timed-out" as const)
      : result.code === 0
        ? ("passed" as const)
        : ("failed" as const),
    output: `${output}${result.stderr}`
      .replace(/\r\n?/g, "\n")
      .replace(ANSI, "")
      .trim()
      .slice(-OUTPUT_LENGTH),
  };
});

const exists = Effect.fnUntraced(function* (folder: string, name: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fs.exists(path.join(folder, name)).pipe(Effect.orElseSucceed(() => false));
});

export const packageScripts = Effect.fnUntraced(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const manifest = yield* fs
    .readFileString(path.join(folder, "package.json"))
    .pipe(Effect.flatMap(decodePackageJson), Effect.option);
  const scripts = manifest._tag === "Some" ? (manifest.value.scripts ?? {}) : {};
  return Object.fromEntries(
    Object.entries(scripts).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === "string" && !entry[1].includes("no test specified"),
    ),
  );
});

/** The package manager of the first folder with a lock file. */
export const packageManager = Effect.fnUntraced(function* (folders: ReadonlyArray<string>) {
  for (const folder of folders) {
    if (yield* exists(folder, "pnpm-lock.yaml")) return "pnpm";
    if (yield* exists(folder, "yarn.lock")) return "yarn";
    if ((yield* exists(folder, "bun.lock")) || (yield* exists(folder, "bun.lockb")))
      return "bun run";
    if (yield* exists(folder, "package-lock.json")) return "npm";
  }
  return "npm";
});

const OTHER_PROJECTS = [
  ["Cargo.toml", ["cargo build", "cargo test"]],
  ["go.mod", ["go build ./...", "go test ./..."]],
  ["pytest.ini", ["python -m pytest"]],
  ["pyproject.toml", ["python -m pytest"]],
] as const;

const folderChecks = Effect.fnUntraced(function* (root: string, folder: string) {
  const scripts = yield* packageScripts(folder);
  const manager = yield* packageManager([folder, root]);
  const own = ["typecheck", "build", "test"]
    .filter((name) => scripts[name] !== undefined)
    .map((name) => (manager === "npm" ? `npm run ${name}` : `${manager} ${name}`));
  if (own.length > 0) return own;
  for (const [marker, commands] of OTHER_PROJECTS)
    if (yield* exists(folder, marker)) return commands;
  return [];
});

/** The build and test commands of a project, or of the folders right inside it when it has none. */
export const findProjectChecks = Effect.fn("projectCommands.findProjectChecks")(function* (
  root: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const inside = (folder: string) =>
    folderChecks(root, folder).pipe(
      Effect.map((commands) => commands.map((command) => ({ folder, command }))),
    );
  const own = yield* inside(root);
  if (own.length > 0) return own;
  const names = yield* fs.readDirectory(root).pipe(Effect.orElseSucceed(() => []));
  const parts: Array<(typeof own)[number]> = [];
  let found = 0;
  for (const name of names.toSorted()) {
    if (SKIPPED_FOLDER.test(name) || found >= MAX_FOLDERS) continue;
    const checks = yield* inside(path.join(root, name));
    if (checks.length > 0) found += 1;
    parts.push(...checks);
  }
  return parts;
});
