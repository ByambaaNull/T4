import type { OpencodeClient } from "@opencode-ai/sdk/v2";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import { connectionControl, connectWithConnectionsOff } from "./connections.ts";

const connection = {
  url: "http://127.0.0.1:1",
  version: "1.18.23",
  exitCode: null,
  external: false,
};

it.effect("starts with the user's servers off, and starts twice only the first time", () =>
  Effect.gen(function* () {
    const started: Array<string | undefined> = [];
    const known = new Map<string, ReadonlyArray<string>>();
    const open = connectWithConnectionsOff({
      directory: "/repo",
      environment: { OPENCODE_CONFIG_CONTENT: '{"model":"a/b"}' },
      known,
      connect: (environment) =>
        Effect.sync(() => {
          started.push(environment.OPENCODE_CONFIG_CONTENT);
          return connection;
        }),
      createClient: () =>
        Effect.succeed({
          config: {
            get: async () => ({
              data: {
                mcp: {
                  unity: { type: "local", command: ["relay"], enabled: started.length === 1 },
                  users_own_off: { type: "local", command: ["x"], enabled: false },
                },
              },
            }),
          },
        } as unknown as OpencodeClient),
    }).pipe(Effect.scoped);
    const off = '{"model":"a/b","mcp":{"unity":{"enabled":false}}}';
    assert.deepEqual((yield* open).off, ["unity"]);
    assert.deepEqual(started, ['{"model":"a/b"}', off]);
    assert.deepEqual((yield* open).off, ["unity"]);
    assert.deepEqual(started.slice(2), [off]);
  }),
);

it.effect("turns a server that cannot connect back off and says why", () =>
  Effect.gen(function* () {
    const calls: string[] = [];
    let status: object = { status: "disabled" };
    const control = connectionControl(
      {
        mcp: {
          status: async () => ({ data: { unity: status } }),
          connect: async () => {
            calls.push("connect");
            status = { status: "failed", error: "Failed to get tools" };
          },
          disconnect: async () => {
            calls.push("disconnect");
            status = { status: "disabled" };
          },
        },
      } as unknown as OpencodeClient,
      ["unity"],
    );
    const result = yield* control.set("unity", true).pipe(Effect.result);
    assert.include(Result.isFailure(result) ? result.failure : "", "Failed to get tools");
    assert.deepEqual(calls, ["connect", "disconnect"]);
    assert.deepEqual(yield* control.list, [{ name: "unity", on: false }]);
  }),
);
