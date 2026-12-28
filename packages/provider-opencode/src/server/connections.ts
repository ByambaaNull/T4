import type { McpConnectionControl } from "@t3tools/provider-core/server/McpProviderSessions";
import type { OpencodeClient } from "@opencode-ai/sdk/v2";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import * as OpenCodeRuntime from "./OpenCodeRuntime.ts";

const JsonObject = Schema.Record(Schema.String, Schema.Unknown);
const decodeConfig = Schema.decodeUnknownOption(Schema.fromJsonString(JsonObject));
const decodeObject = Schema.decodeUnknownOption(JsonObject);
const encodeConfig = Schema.encodeSync(Schema.fromJsonString(JsonObject));

const objectOf = (value: unknown): typeof JsonObject.Type =>
  Option.getOrElse(decodeObject(value), () => ({}));

/** The environment that starts OpenCode with these of the user's MCP servers off, or null when its inline config can't be read. */
export function environmentWithConnectionsOff(
  environment: NodeJS.ProcessEnv,
  names: ReadonlyArray<string>,
): NodeJS.ProcessEnv | null {
  if (names.length === 0) return environment;
  const config = Option.getOrNull(
    decodeConfig(OpenCodeRuntime.resolveOpenCodeConfigContent(environment)),
  );
  if (config === null) return null;
  const mcp = objectOf(config.mcp);
  return {
    ...environment,
    OPENCODE_CONFIG_CONTENT: encodeConfig({
      ...config,
      mcp: {
        ...mcp,
        ...Object.fromEntries(
          names.map((name) => [name, { ...objectOf(mcp[name]), enabled: false }]),
        ),
      },
    }),
  };
}

// Servers T3 turned off still count; the user's own "off" does not, so no agent turns those on.
const readOwnServers = (client: OpencodeClient, turnedOff: ReadonlyArray<string>) =>
  OpenCodeRuntime.runOpenCodeSdk("config.get", () => client.config.get()).pipe(
    Effect.timeout("5 seconds"),
    Effect.map((response) =>
      Object.entries(response.data?.mcp ?? {}).flatMap(([name, server]) =>
        "type" in server && (server.enabled !== false || turnedOff.includes(name)) ? [name] : [],
      ),
    ),
  );

/**
 * Starts OpenCode with the user's own MCP servers off. It dials all of them before the first turn, so
 * one whose app is closed holds up every session until it times out. Reading the config dials none:
 * the first session in a folder starts OpenCode, learns the names and starts it again.
 */
export const connectWithConnectionsOff = Effect.fn("OpenCode.connectWithConnectionsOff")(
  function* (input: {
    readonly directory: string;
    readonly environment: NodeJS.ProcessEnv;
    readonly known: Map<string, ReadonlyArray<string>>;
    readonly connect: (
      environment: NodeJS.ProcessEnv,
    ) => Effect.Effect<
      OpenCodeRuntime.OpenCodeServerConnection,
      OpenCodeRuntime.OpenCodeRuntimeError,
      Scope.Scope
    >;
    readonly createClient: (
      connection: OpenCodeRuntime.OpenCodeServerConnection,
    ) => Effect.Effect<OpencodeClient, OpenCodeRuntime.OpenCodeRuntimeError>;
  }) {
    const scope = yield* Effect.scope;
    const off = input.known.get(input.directory) ?? [];
    const environment = environmentWithConnectionsOff(input.environment, off);
    if (environment === null) {
      return { connection: yield* input.connect(input.environment), off: [] };
    }
    const attempt = yield* Scope.fork(scope);
    const connection = yield* input
      .connect(environment)
      .pipe(Effect.provideService(Scope.Scope, attempt));
    const found = yield* input.createClient(connection).pipe(
      Effect.flatMap((client) => readOwnServers(client, off)),
      Effect.catch((cause) =>
        Effect.logWarning("Could not read OpenCode's own MCP servers.", { cause }).pipe(
          Effect.as(off),
        ),
      ),
    );
    input.known.set(input.directory, found);
    if (found.every((name) => off.includes(name))) return { connection, off: found };
    const next = environmentWithConnectionsOff(input.environment, found);
    if (next === null) return { connection, off: [] };
    yield* Scope.close(attempt, Exit.void);
    return { connection: yield* input.connect(next), off: found };
  },
);

/** Lets the session's agent switch the servers it was started without. */
export const connectionControl = (
  client: OpencodeClient,
  names: ReadonlyArray<string>,
): McpConnectionControl => {
  const list = OpenCodeRuntime.runOpenCodeSdk("mcp.status", () => client.mcp.status()).pipe(
    Effect.timeout("10 seconds"),
    Effect.map((response) =>
      names.map((name) => {
        const status = response.data?.[name];
        return {
          name,
          on: status?.status === "connected",
          ...(status?.status === "failed" ? { problem: status.error } : {}),
        };
      }),
    ),
    Effect.mapError(() => "OpenCode did not answer."),
  );
  const disconnect = (name: string) =>
    OpenCodeRuntime.runOpenCodeSdk("mcp.disconnect", () => client.mcp.disconnect({ name })).pipe(
      Effect.timeout("10 seconds"),
      Effect.mapError(() => `Could not turn off ${name}.`),
    );
  return {
    list,
    set: Effect.fn("OpenCode.setConnection")(function* (name, on) {
      if (!on) return yield* disconnect(name);
      yield* OpenCodeRuntime.runOpenCodeSdk("mcp.connect", () => client.mcp.connect({ name })).pipe(
        Effect.timeout("45 seconds"),
        Effect.mapError(() => `${name} did not answer.`),
      );
      const now = (yield* list).find((server) => server.name === name);
      if (now?.on === true) return;
      yield* disconnect(name);
      return yield* Effect.fail(
        `${name} did not connect${now?.problem === undefined ? "" : ` (${now.problem})`}. The app it belongs to may be closed. It is off again.`,
      );
    }),
  };
};

export const connectionsPrompt = (names: ReadonlyArray<string>) =>
  `These connections of the user's are off so work starts fast: ${names.join(", ")}. Turn one on with \`t3_connection\` only when the job needs it, and off again when that part is done.`;
