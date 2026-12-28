// oxlint-disable effecttsgo/node-builtin-import -- tsserver is a long-lived stdio process with its own framing.
import * as NodeChildProcess from "node:child_process";

import {
  CodeCheckError,
  type CodeCheckInput,
  type CodeCheckResult,
  type CodeDefinitionInput,
  type CodeDefinitionResult,
  type CodeProblem,
} from "@t3tools/contracts/codeCheck";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as RcMap from "effect/RcMap";

import * as KnownWorkspaces from "./KnownWorkspaces.ts";
import * as WorkspacePaths from "./WorkspacePaths.ts";

const CHECKED_EXTENSIONS = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
/** A TypeScript server keeps the whole project in memory. */
const IDLE_TTL = "3 minutes";
const MAX_SERVERS = 2;
const MAX_PROBLEMS = 200;

export class CodeCheck extends Context.Service<
  CodeCheck,
  {
    readonly check: (input: CodeCheckInput) => Effect.Effect<CodeCheckResult, CodeCheckError>;
    readonly definition: (
      input: CodeDefinitionInput,
    ) => Effect.Effect<CodeDefinitionResult, CodeCheckError>;
  }
>()("t3/workspace/CodeCheck") {}

interface TsLocation {
  readonly line: number;
  readonly offset: number;
}
interface TsDiagnostic {
  readonly start: TsLocation;
  readonly end: TsLocation;
  readonly text: string;
  readonly code?: number;
  readonly category: string;
}
interface TsReply {
  readonly type: string;
  readonly request_seq?: number;
  readonly success?: boolean;
  readonly message?: string;
  readonly body?: unknown;
}

/** Splits tsserver's `Content-Length` framed output; the length counts bytes. */
export function makeReplyReader(onReply: (reply: TsReply) => void) {
  let buffered: Buffer = Buffer.alloc(0);
  return (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk]);
    for (;;) {
      const headerEnd = buffered.indexOf("\r\n\r\n");
      if (headerEnd < 0) return;
      const length = Number(
        /Content-Length: (\d+)/i.exec(buffered.toString("utf8", 0, headerEnd))?.[1],
      );
      const bodyStart = headerEnd + 4;
      if (!Number.isFinite(length)) {
        buffered = buffered.subarray(bodyStart);
        continue;
      }
      if (buffered.length < bodyStart + length) return;
      const body = buffered.toString("utf8", bodyStart, bodyStart + length);
      buffered = buffered.subarray(bodyStart + length);
      onReply(JSON.parse(body) as TsReply);
    }
  };
}

function startServer(
  command: string,
  args: ReadonlyArray<string>,
  options: {
    readonly cwd: string;
    readonly env: NodeJS.ProcessEnv;
  },
) {
  const child = NodeChildProcess.spawn(command, args, {
    ...options,
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
  });
  const pending = new Map<
    number,
    { readonly resolve: (body: unknown) => void; readonly reject: (error: Error) => void }
  >();
  let nextSeq = 0;
  let openFile: string | null = null;
  let stopped = false;
  const stop = (error: Error) => {
    stopped = true;
    for (const request of pending.values()) request.reject(error);
    pending.clear();
    child.kill();
  };
  child.once("error", stop);
  child.stdin.once("error", stop);
  child.once("exit", () => stop(new Error("The code checker stopped.")));
  const read = makeReplyReader((reply) => {
    if (reply.type !== "response" || reply.request_seq === undefined) return;
    const request = pending.get(reply.request_seq);
    pending.delete(reply.request_seq);
    if (reply.success === true) request?.resolve(reply.body);
    else request?.reject(new Error(reply.message ?? "The code checker refused the request."));
  });
  child.stdout.on("data", (chunk: Buffer) => {
    try {
      read(chunk);
    } catch (cause) {
      stop(new Error("The code checker sent a reply T4 cannot read.", { cause }));
    }
  });
  const request = (name: string, body: object) =>
    new Promise<unknown>((resolve, reject) => {
      if (stopped) {
        reject(new Error("The code checker stopped."));
        return;
      }
      const seq = ++nextSeq;
      pending.set(seq, { resolve, reject });
      child.stdin.write(
        `${JSON.stringify({ seq, type: "request", command: name, arguments: body })}\n`,
      );
    });
  return {
    request,
    stop: () => stop(new Error("The code checker stopped.")),
    /** Holds one open file, so every other file is read from disk as it is now. */
    open: (file: string, fileContent: string) => {
      const closedFiles = openFile === null || openFile === file ? [] : [openFile];
      openFile = file;
      return request("updateOpen", { openFiles: [{ file, fileContent }], closedFiles });
    },
  };
}

const position = ({ line, offset }: TsLocation) => ({
  line: Math.max(0, line - 1),
  character: Math.max(0, offset - 1),
});

const toProblem = (diagnostic: TsDiagnostic): CodeProblem => ({
  severity:
    diagnostic.category === "error"
      ? "error"
      : diagnostic.category === "warning"
        ? "warning"
        : "info",
  message: diagnostic.text,
  ...(diagnostic.code === undefined ? {} : { code: diagnostic.code }),
  start: position(diagnostic.start),
  end: position(diagnostic.end),
});

const failed = (cause: unknown) =>
  new CodeCheckError({
    reason: "failed",
    detail: (cause instanceof Error && cause.message.trim()) || "The code check failed.",
    cause,
  });

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspacePaths = yield* WorkspacePaths.WorkspacePaths;
  const knownWorkspaces = yield* KnownWorkspaces.KnownWorkspaces;
  const environment = yield* HostProcess.Environment;
  // A single-file build cannot run another script, so it needs the computer's own Node.
  const command = (yield* HostProcess.IsExecutable) ? "node" : yield* HostProcess.ExecutablePath;

  const servers = yield* RcMap.make({
    lookup: (key: string) =>
      Effect.acquireRelease(
        Effect.try({
          try: () => {
            const [cwd = "", tsserver = ""] = key.split("\0");
            return startServer(
              command,
              [
                "--max-old-space-size=3072",
                tsserver,
                "--disableAutomaticTypingAcquisition",
                "--suppressDiagnosticEvents",
                "--noGetErrOnBackgroundUpdate",
                "--useInferredProjectPerProjectRoot",
              ],
              { cwd, env: { ...environment, ELECTRON_RUN_AS_NODE: "1" } },
            );
          },
          catch: failed,
        }),
        (server) => Effect.sync(server.stop),
      ),
    idleTimeToLive: IDLE_TTL,
  });

  const findTypeScript = Effect.fn("CodeCheck.findTypeScript")(function* (
    root: string,
    file: string,
  ) {
    let directory = path.dirname(file);
    for (;;) {
      const candidate = path.join(directory, "node_modules", "typescript", "lib", "tsserver.js");
      if (yield* fileSystem.exists(candidate).pipe(Effect.orElseSucceed(() => false))) {
        return candidate;
      }
      if (path.relative(root, directory) === "" || path.dirname(directory) === directory) break;
      directory = path.dirname(directory);
    }
    return yield* new CodeCheckError({
      reason: "unsupported",
      detail: "This project has no TypeScript installed.",
    });
  });

  const withFile = Effect.fn("CodeCheck.withFile")(function* <A>(
    input: CodeCheckInput,
    use: (server: ReturnType<typeof startServer>, file: string) => Promise<A>,
  ) {
    if (!CHECKED_EXTENSIONS.test(input.relativePath)) {
      return yield* new CodeCheckError({
        reason: "unsupported",
        detail: "Only JavaScript and TypeScript files can be checked.",
      });
    }
    yield* knownWorkspaces.assertContains(input.cwd).pipe(Effect.mapError(failed));
    const root = path.resolve(input.cwd);
    const { absolutePath } = yield* workspacePaths
      .resolveRelativePathWithinRoot({ workspaceRoot: root, relativePath: input.relativePath })
      .pipe(Effect.mapError(failed));
    const key = `${root}\0${yield* findTypeScript(root, absolutePath)}`;
    const others = Array.from(yield* RcMap.keys(servers)).filter((other) => other !== key);
    yield* Effect.forEach(
      others.slice(0, Math.max(0, others.length - (MAX_SERVERS - 1))),
      (other) => RcMap.invalidate(servers, other),
      { discard: true },
    );
    const file = absolutePath.replaceAll("\\", "/");
    return yield* RcMap.get(servers, key).pipe(
      Effect.flatMap((server) =>
        Effect.tryPromise({
          try: async () => {
            // Requests go out in one turn, so another file cannot be opened between them.
            const opened = server.open(file, input.contents);
            const [, result] = await Promise.all([opened, use(server, file)]);
            return result;
          },
          catch: failed,
        }),
      ),
      Effect.scoped,
      Effect.timeoutOrElse({
        duration: "45 seconds",
        orElse: () =>
          Effect.fail(
            new CodeCheckError({ reason: "failed", detail: "The code check took too long." }),
          ),
      }),
      // A server that crashed or hangs would fail every later check too.
      Effect.tapError(() => RcMap.invalidate(servers, key)),
    );
  });

  return CodeCheck.of({
    check: Effect.fn("CodeCheck.check")(function* (input) {
      const diagnostics = yield* withFile(input, (server, file) =>
        Promise.all([
          server.request("syntacticDiagnosticsSync", { file }),
          server.request("semanticDiagnosticsSync", { file }),
        ]),
      );
      return {
        problems: (diagnostics.flat() as ReadonlyArray<TsDiagnostic>)
          .slice(0, MAX_PROBLEMS)
          .map(toProblem),
      };
    }),
    definition: Effect.fn("CodeCheck.definition")(function* (input) {
      const found = (yield* withFile(input, (server, file) =>
        server.request("definition", {
          file,
          line: input.position.line + 1,
          offset: input.position.character + 1,
        }),
      )) as ReadonlyArray<{ readonly file: string; readonly start: TsLocation }> | undefined;
      const first = found?.[0];
      if (!first) return { definition: null };
      const root = path.resolve(input.cwd);
      const target = path.resolve(first.file);
      const relative = path.relative(root, target);
      const isInside = !relative.startsWith("..") && !path.isAbsolute(relative);
      return {
        definition: {
          path: isInside ? relative.replaceAll(path.sep, "/") : target,
          start: position(first.start),
        },
      };
    }),
  });
});

export const layer = Layer.effect(CodeCheck, make);
