import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  ForwardCompatibleArray,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";

/**
 * MCP servers and skill switches that T3 applies to every provider session.
 *
 * A server here is injected into each session next to the built-in `t3-code`
 * server; T3 never writes a provider's own config files. Servers a provider
 * already loads from its own config keep working untouched.
 */

/**
 * Lowercase letters, digits, `-` and `_`, starting with a letter: the subset
 * every provider accepts as a server key and tool prefix (Claude names tools
 * `mcp__<server>__<tool>`, OpenCode `<server>_<tool>`).
 */
const MCP_SERVER_NAME_PATTERN = /^[a-z][a-z0-9_-]*$/;
const MCP_SERVER_NAME_MAX_CHARS = 48;
/** T3's own server, which every session already gets. */
const T3_MCP_SERVER_NAME = "t3-code";
/** Reserved for T3's own servers: Codex also gets a direct-only `t3-code-direct`. */
const RESERVED_MCP_SERVER_NAMES: ReadonlySet<string> = new Set([
  T3_MCP_SERVER_NAME,
  "t3-code-direct",
]);

export const McpServerName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(MCP_SERVER_NAME_MAX_CHARS),
  Schema.isPattern(MCP_SERVER_NAME_PATTERN),
  Schema.makeFilter((name: string) =>
    RESERVED_MCP_SERVER_NAMES.has(name) ? `"${name}" is reserved for T4.` : true,
  ),
);
export type McpServerName = typeof McpServerName.Type;

/**
 * An environment variable or HTTP header. A `sensitive` value moves to the secret store;
 * clients see it empty with `valueRedacted`, and sending that back keeps it. After a rename
 * the client sends `storedAs`, the names it was saved under, so the save moves the secret.
 */
export const McpServerVariable = Schema.Struct({
  name: TrimmedNonEmptyString,
  value: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  sensitive: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  valueRedacted: Schema.optionalKey(Schema.Boolean),
  storedAs: Schema.optionalKey(
    Schema.Struct({ server: TrimmedNonEmptyString, variable: TrimmedNonEmptyString }),
  ),
});
export type McpServerVariable = typeof McpServerVariable.Type;

export const McpStdioTransport = Schema.Struct({
  type: Schema.Literal("stdio"),
  command: TrimmedNonEmptyString,
  args: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  env: Schema.Array(McpServerVariable).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
});
export type McpStdioTransport = typeof McpStdioTransport.Type;

/**
 * A client the user registered with the server's OAuth provider, for servers such as Google's
 * that don't let a client register itself. Its secret is kept like a variable's value.
 */
export const McpServerOAuth = Schema.Struct({
  clientId: TrimmedNonEmptyString,
  /**
   * The authorization server this client belongs to. Without it, a client with a secret signs in
   * only at the MCP server's own origin, so a discovery document can't send the secret elsewhere.
   */
  issuer: Schema.optionalKey(TrimmedNonEmptyString),
  /**
   * The token endpoint, when it isn't on the issuer's origin. A client secret set here goes only
   * to the issuer's origin or to this exact address.
   */
  tokenEndpoint: Schema.optionalKey(TrimmedNonEmptyString),
  clientSecret: Schema.optionalKey(
    Schema.Struct({
      value: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
      sensitive: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
      valueRedacted: Schema.optionalKey(Schema.Boolean),
      /** The server it was saved under, after a rename. */
      storedAs: Schema.optionalKey(Schema.Struct({ server: TrimmedNonEmptyString })),
    }),
  ),
});
export type McpServerOAuth = typeof McpServerOAuth.Type;

export const McpHttpTransport = Schema.Struct({
  type: Schema.Literal("http"),
  url: TrimmedNonEmptyString,
  headers: Schema.Array(McpServerVariable).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  oauth: Schema.optionalKey(McpServerOAuth),
});
export type McpHttpTransport = typeof McpHttpTransport.Type;

export const McpServerTransport = Schema.Union([McpStdioTransport, McpHttpTransport]);
export type McpServerTransport = typeof McpServerTransport.Type;

export const McpServerConfig = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  transport: McpServerTransport,
});
export type McpServerConfig = typeof McpServerConfig.Type;

/**
 * One server in a project's overrides. With a transport it adds a server to
 * the project, or replaces the environment's server of the same name. Without
 * one it only switches the inherited server on or off for the project.
 */
export const McpServerProjectOverride = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  transport: Schema.optionalKey(McpServerTransport),
  /** Whether the project's own command server starts with every session. Unset follows `eagerMcpServers`. */
  eager: Schema.optionalKey(Schema.Boolean),
});
export type McpServerProjectOverride = typeof McpServerProjectOverride.Type;

export const McpServers = Schema.Record(McpServerName, McpServerConfig);
export type McpServers = typeof McpServers.Type;

export const McpServerProjectOverrides = Schema.Record(McpServerName, McpServerProjectOverride);
export type McpServerProjectOverrides = typeof McpServerProjectOverrides.Type;

/**
 * Skills switched off on the environment, by the name agents invoke them
 * with. A name rather than a path: the same skill is reached through several
 * folders (symlinked into each provider's directory, or a worktree's copy of
 * the repo), and a provider only ever sees one of them.
 */
export const DisabledSkills = ForwardCompatibleArray(TrimmedNonEmptyString);
export type DisabledSkills = typeof DisabledSkills.Type;

/**
 * A project's per-skill switches, keyed by skill name. `true` turns a skill
 * off for the project; `false` turns one the environment disabled back on.
 * An absent name inherits.
 */
export const DisabledSkillsProjectOverride = Schema.Record(TrimmedNonEmptyString, Schema.Boolean);
export type DisabledSkillsProjectOverride = typeof DisabledSkillsProjectOverride.Type;

/**
 * A thread's own switches, by name. `true` turns a server or skill on for the
 * thread even where settings have it off; `false` turns it off. An absent
 * name follows settings, and a name this environment doesn't define is
 * skipped: a thread switches servers, it never defines one.
 */
export const ThreadToolOverrides = Schema.Struct({
  mcpServers: Schema.optionalKey(Schema.Record(TrimmedNonEmptyString, Schema.Boolean)),
  skills: Schema.optionalKey(Schema.Record(TrimmedNonEmptyString, Schema.Boolean)),
});
export type ThreadToolOverrides = typeof ThreadToolOverrides.Type;

/** An MCP server as a provider session receives it: secrets materialized, enabled only. */
export interface ResolvedMcpServer {
  readonly name: McpServerName;
  readonly transport: McpServerTransport;
  /** A command server that starts with every session, not on first use. */
  readonly eager?: boolean;
}

/** Variables as a provider needs them; a redacted value that never materialized is dropped. */
export function mcpServerVariableRecord(
  variables: ReadonlyArray<McpServerVariable>,
): Record<string, string> {
  const record: Record<string, string> = {};
  for (const variable of variables) {
    if (variable.valueRedacted === true && variable.value.length === 0) continue;
    record[variable.name] = variable.value;
  }
  return record;
}

/** What a row shows for a server: its command line or URL, never a secret. */
export function mcpServerTransportSummary(transport: McpServerTransport): string {
  return transport.type === "stdio"
    ? [transport.command, ...transport.args].join(" ")
    : transport.url;
}

// ── Listing ──────────────────────────────────────────────────────────

export const AgentToolsListInput = Schema.Struct({
  /** Report what this thread's sessions get, its overrides included. */
  threadId: Schema.optional(ThreadId),
  /** Without a thread: what a new thread in this project gets. */
  projectId: Schema.optional(ProjectId),
});
export type AgentToolsListInput = typeof AgentToolsListInput.Type;

export const AgentToolsMcpServer = Schema.Struct({
  name: McpServerName,
  /** Its command line or URL, never a secret. */
  summary: Schema.String,
  definedBy: Schema.Literals(["settings", "project"]),
  /** On before the thread's overrides apply. */
  settingsEnabled: Schema.Boolean,
  /** On for the thread's sessions. */
  enabled: Schema.Boolean,
});
export type AgentToolsMcpServer = typeof AgentToolsMcpServer.Type;

export const AgentToolsSkill = Schema.Struct({
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
  /** The provider instances whose agents can load it. */
  providers: Schema.Array(ProviderInstanceId),
  settingsEnabled: Schema.Boolean,
  enabled: Schema.Boolean,
});
export type AgentToolsSkill = typeof AgentToolsSkill.Type;

export const AgentToolsList = Schema.Struct({
  mcpServers: Schema.Array(AgentToolsMcpServer),
  skills: Schema.Array(AgentToolsSkill),
});
export type AgentToolsList = typeof AgentToolsList.Type;

export class AgentToolsListError extends Schema.TaggedError<AgentToolsListError>()(
  "AgentToolsListError",
  {
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

// ── Skills in each agent's own folder ───────────────────────────────

/** One agent's skills, read from disk so a signed-out or outdated agent still lists its own. */
export const InstalledSkills = Schema.Struct({
  instanceId: ProviderInstanceId,
  skills: Schema.Array(
    Schema.Struct({
      name: TrimmedNonEmptyString,
      description: Schema.optional(Schema.String),
      path: TrimmedNonEmptyString,
      /** Its folder name, when it came from the skill market and T4 may delete it. */
      marketFolder: Schema.optional(Schema.String),
    }),
  ),
});
export type InstalledSkills = typeof InstalledSkills.Type;

/** How one agent did on the tasks other agents gave it. */
export const TeamScore = Schema.Struct({
  instanceId: ProviderInstanceId,
  model: Schema.NullOr(Schema.String),
  finished: Schema.Number,
  unfinished: Schema.Number,
  /** Ended by the user or the leader, so it says nothing about the agent. */
  stopped: Schema.Number,
  bugs: Schema.Number,
  /** Null until it finished a task. */
  usualMinutes: Schema.NullOr(Schema.Number),
});
export type TeamScore = typeof TeamScore.Type;

export class TeamScoresError extends Schema.TaggedError<TeamScoresError>()("TeamScoresError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "Couldn't read the scoreboard.";
  }
}

export class TokenBudgetsError extends Schema.TaggedError<TokenBudgetsError>()(
  "TokenBudgetsError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Couldn't count the tokens used today.";
  }
}

// ── Copying a skill between agents ───────────────────────────────────

export const CopySkillInput = Schema.Struct({
  /** The provider instance whose agent has the skill. */
  from: ProviderInstanceId,
  /** The provider instance whose agent should get a copy. */
  to: ProviderInstanceId,
  name: TrimmedNonEmptyString,
});
export type CopySkillInput = typeof CopySkillInput.Type;

export const CopySkillResult = Schema.Struct({ path: Schema.String });
export type CopySkillResult = typeof CopySkillResult.Type;

export class CopySkillError extends Schema.TaggedError<CopySkillError>()("CopySkillError", {
  message: TrimmedNonEmptyString,
  cause: Schema.optional(Schema.Defect()),
}) {}

// ── The skill market ─────────────────────────────────────────────────

/** One safety scanner's verdict: safe, low, medium, high, critical or unknown. */
export const MarketAudit = Schema.Struct({ scanner: Schema.String, risk: Schema.String });
export type MarketAudit = typeof MarketAudit.Type;

const MarketSkillRefFields = {
  /** The GitHub repository, as `owner/name`. */
  source: TrimmedNonEmptyString,
  slug: TrimmedNonEmptyString,
};
export const MarketSkillRef = Schema.Struct(MarketSkillRefFields);
export type MarketSkillRef = typeof MarketSkillRef.Type;

export const MarketSkill = Schema.Struct({
  ...MarketSkillRefFields,
  name: Schema.String,
  installs: Schema.Number,
  audits: Schema.Array(MarketAudit),
});
export type MarketSkill = typeof MarketSkill.Type;

export const SearchSkillMarketInput = Schema.Struct({
  query: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
});

export const MarketSkillPreview = Schema.Struct({
  /** Names exactly these files; an install of anything else is refused. */
  digest: Schema.String,
  /** SKILL.md, the instructions the agent will follow. */
  text: Schema.String,
  files: Schema.Array(Schema.Struct({ path: Schema.String, bytes: Schema.Number })),
  audits: Schema.Array(MarketAudit),
  /** A file holds characters a person cannot see but an agent reads. */
  hiddenText: Schema.Boolean,
});
export type MarketSkillPreview = typeof MarketSkillPreview.Type;

export const InstallMarketSkillInput = Schema.Struct({
  ...MarketSkillRefFields,
  digest: TrimmedNonEmptyString,
  to: Schema.NonEmptyArray(ProviderInstanceId),
  /** The user read the warning and wants the skill anyway. */
  acceptRisk: Schema.Boolean,
});
export type InstallMarketSkillInput = typeof InstallMarketSkillInput.Type;

export const InstallMarketSkillResult = Schema.Struct({ name: Schema.String });

export const RemoveMarketSkillInput = Schema.Struct({
  instanceId: ProviderInstanceId,
  folder: TrimmedNonEmptyString,
});
export type RemoveMarketSkillInput = typeof RemoveMarketSkillInput.Type;

export class SkillMarketError extends Schema.TaggedError<SkillMarketError>()("SkillMarketError", {
  message: TrimmedNonEmptyString,
  cause: Schema.optional(Schema.Defect()),
}) {}

/** Safe needs at least one scan and no bad one; anything else is the user's call. */
export function marketSkillRisk(
  audits: ReadonlyArray<MarketAudit>,
  hiddenText = false,
): "safe" | "unknown" | "risky" | "blocked" {
  const risks = audits.map((audit) => audit.risk);
  if (risks.includes("critical")) return "blocked";
  if (hiddenText || risks.includes("high") || risks.includes("medium")) return "risky";
  return risks.length > 0 && risks.every((risk) => risk === "safe" || risk === "low")
    ? "safe"
    : "unknown";
}

// ── Servers agents configure themselves ─────────────────────────────

/** Where an agent's own config names a server. */
export const AgentMcpServerSource = Schema.Struct({
  /** The agent, as the user knows it: "Claude", "Codex", "Grok Build". */
  agent: Schema.String,
  /** The provider driver that runs that agent, for its icon. */
  driver: ProviderDriverKind,
  /** The config file, with the home folder written as `~`. */
  file: Schema.String,
  /** The folder of the one project the agent loads it in. */
  project: Schema.optionalKey(Schema.String),
  /** Switched off in that agent's config. */
  disabled: Schema.optionalKey(Schema.Boolean),
});
export type AgentMcpServerSource = typeof AgentMcpServerSource.Type;

/**
 * A server an agent loads from its own config, as T3 would save it. Written environment and
 * header values stay behind: they are left empty and sensitive for the user to enter, while
 * `${NAME}` references come along as they are.
 */
export const AgentMcpServer = Schema.Struct({
  /** The agent's name for it, which T3 may not accept as is. */
  name: Schema.String,
  /** Absent when T3 can't run it: `sse` servers predate the HTTP transport T3 speaks. */
  transport: Schema.optionalKey(McpServerTransport),
  unsupported: Schema.optionalKey(Schema.Literal("sse")),
  /** Variables and headers whose written values the user enters again. */
  valuesToEnter: Schema.Array(Schema.String),
  /** Settings T3 keeps no place for, such as a working folder or timeouts. */
  dropped: Schema.Array(Schema.String),
  sources: Schema.Array(AgentMcpServerSource),
  /** Its icon as a small data URL: the one it advertises, else its site's favicon. */
  icon: Schema.optionalKey(Schema.String),
});
export type AgentMcpServer = typeof AgentMcpServer.Type;

export const AgentMcpServers = Schema.Struct({ servers: Schema.Array(AgentMcpServer) });
export type AgentMcpServers = typeof AgentMcpServers.Type;

const mcpServerNameBase = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .replace(/-+$/, "")
    .slice(0, MCP_SERVER_NAME_MAX_CHARS) || "server";

const numberedMcpServerName = (base: string, suffix: number) =>
  `${base.slice(0, MCP_SERVER_NAME_MAX_CHARS - String(suffix).length - 1)}-${suffix}`;

/** A name T3 accepts for a server an agent named `name`, unused among `taken`. */
export function suggestMcpServerName(name: string, taken: ReadonlySet<string>): string {
  const base = mcpServerNameBase(name);
  const free = (candidate: string) =>
    !taken.has(candidate) && !RESERVED_MCP_SERVER_NAMES.has(candidate);
  if (free(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = numberedMcpServerName(base, suffix);
    if (free(candidate)) return candidate;
  }
}

/** Whether `suggestMcpServerName` can pick `candidate` for a server an agent named `name`. */
export function isSuggestedMcpServerName(name: string, candidate: string): boolean {
  if (RESERVED_MCP_SERVER_NAMES.has(candidate)) return false;
  const base = mcpServerNameBase(name);
  const suffix = Number(/-(\d+)$/.exec(candidate)?.[1]);
  return candidate === base || (suffix >= 2 && candidate === numberedMcpServerName(base, suffix));
}
