import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { McpProviderSessions } from "@t3tools/provider-core/server/McpProviderSessions";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

export const ConnectionToolkit = Toolkit.make(
  Tool.make("t3_connection", {
    description:
      "List your own MCP connections that T4 started off, or switch one: on only when this job needs it, off when that part is done. A connection's tools appear after it is on.",
    parameters: Schema.Struct({
      action: Schema.Literals(["list", "on", "off"]),
      name: Schema.optional(Schema.String),
    }),
    success: Schema.Struct({
      connections: Schema.Array(
        Schema.Struct({
          name: Schema.String,
          on: Schema.Boolean,
          problem: Schema.optional(Schema.String),
        }),
      ),
    }),
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [
      McpInvocationContext.McpInvocationContext,
      McpProviderSessions,
      ThreadManagementService.ThreadManagementService,
    ],
  })
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
);
