import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { McpProviderSessions } from "@t3tools/provider-core/server/McpProviderSessions";
import * as Effect from "effect/Effect";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ConnectionToolkit } from "./tools.ts";

const refused = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

export const layer = McpToolAccess.toLayer(ConnectionToolkit, {
  t3_connection: McpToolAccess.actsAsCaller(
    Effect.fn("ConnectionTools.t3_connection")(function* ({ action, name }) {
      const { thread } = yield* McpInvocationContext.McpInvocationContext;
      const sessions = yield* McpProviderSessions;
      const control =
        thread === undefined ? undefined : yield* sessions.connections(thread.threadId);
      if (control === undefined)
        return yield* refused(
          "T4 started none of your connections off, so there is nothing to switch.",
        );
      const connections = yield* control.list.pipe(Effect.mapError(refused));
      if (action === "list") return { connections };
      if (!connections.some((connection) => connection.name === name))
        return yield* refused(
          `Name one of these connections: ${connections.map((connection) => connection.name).join(", ")}.`,
        );
      yield* control.set(name!, action === "on").pipe(Effect.mapError(refused));
      return { connections: yield* control.list.pipe(Effect.mapError(refused)) };
    }),
  ),
});
