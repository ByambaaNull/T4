import {
  TEAM_BLOCK_END,
  TEAM_BLOCK_PATTERN,
  TEAM_BLOCK_START,
  TEAM_PLAN_LINE,
  teamJobLines,
  teamMember,
} from "@t3tools/shared/aiTeam";
import * as DateTime from "effect/DateTime";

import { formatComposerModelMention } from "./composerModelMentions.ts";

export const TEAM_ROLES = ["leader", "builder", "researcher", "tester"] as const;
export type TeamRole = (typeof TEAM_ROLES)[number];

interface TeamModel {
  readonly slug: string;
  readonly name: string;
  readonly subProvider?: string | undefined;
  readonly isCustom?: boolean | undefined;
  readonly isDefault?: boolean | undefined;
  readonly isLegacy?: boolean | undefined;
  readonly aliases?: ReadonlyArray<string> | undefined;
}

export interface TeamAgent<InstanceId extends string = string> {
  readonly instanceId: InstanceId;
  readonly driverKind: string;
  readonly displayName: string;
  readonly models: ReadonlyArray<TeamModel>;
  /** The user's choices in Settings. */
  readonly hiddenModels?: ReadonlyArray<string> | undefined;
  readonly modelOrder?: ReadonlyArray<string> | undefined;
}

export interface TeamChoice<InstanceId extends string = string> {
  /** The `model:<instance>/<slug>` text agents delegate with; also what a saved team stores. */
  readonly mention: string;
  readonly instanceId: InstanceId;
  readonly driverKind: string;
  readonly model: string;
  readonly agentName: string;
  readonly modelName: string;
}

export const EXTRA_JOBS = [
  "builder",
  "researcher",
  "tester",
  "designer",
  "artist",
  "gameTester",
  "writer",
  "security",
  "custom",
] as const;
export type ExtraJobKind = (typeof EXTRA_JOBS)[number];

/** A job the user added beside the fixed ones. */
export interface ExtraJob {
  readonly id: number;
  readonly kind: ExtraJobKind;
  /** The user's own words, for a custom job. */
  readonly name?: string | undefined;
  readonly work?: string | undefined;
  readonly mention: string | null;
}
export const MAX_EXTRA_JOBS = 8;

/** A role's chosen mention, or null for a job nobody does. */
export type SavedTeam = { readonly [Role in TeamRole]?: string | null | undefined } & {
  readonly extra?: ReadonlyArray<ExtraJob> | undefined;
  readonly backup?: string | null | undefined;
  /** Who gets the easy jobs and who the hard ones; missing when the leader decides. */
  readonly smart?:
    | { readonly easy: string | null; readonly hard: string | null }
    | null
    | undefined;
  readonly tokenLimit?: number | null | undefined;
  readonly fixRounds?: number | null | undefined;
};
export type Team<InstanceId extends string = string> = {
  readonly [Role in TeamRole]: TeamChoice<InstanceId> | null;
} & {
  readonly extra: ReadonlyArray<ExtraJob & { readonly choice: TeamChoice<InstanceId> | null }>;
  readonly backup: TeamChoice<InstanceId> | null;
  readonly easy: TeamChoice<InstanceId> | null;
  readonly hard: TeamChoice<InstanceId> | null;
  readonly tokenLimit: number | null;
  readonly fixRounds: number | null;
};

export const addExtraJob = (saved: SavedTeam, kind: ExtraJobKind): SavedTeam => {
  const extra = saved.extra ?? [];
  if (extra.length >= MAX_EXTRA_JOBS) return saved;
  const id = Math.max(0, ...extra.map((job) => job.id)) + 1;
  return { ...saved, extra: [...extra, { id, kind, mention: null }] };
};

/** The number shown after a repeated job's name; the fixed job is the first. */
export const extraJobNumber = (extra: ReadonlyArray<ExtraJob>, job: ExtraJob): number => {
  const same = extra.filter((other) => other.kind === job.kind);
  const fixed = job.kind === "builder" || job.kind === "researcher" || job.kind === "tester";
  return same.indexOf(job) + (fixed ? 2 : 1);
};

/** Frees every helper job of a member the user kicked. */
export function withoutMember(saved: SavedTeam, member: string): SavedTeam {
  const mention = `model:${member}`;
  const free = (current: string | null | undefined) => (current === mention ? null : current);
  return {
    ...saved,
    builder: free(saved.builder),
    researcher: free(saved.researcher),
    tester: free(saved.tester),
    backup: free(saved.backup),
    ...(saved.smart
      ? { smart: { easy: free(saved.smart.easy) ?? null, hard: free(saved.smart.hard) ?? null } }
      : {}),
    ...(saved.extra === undefined
      ? {}
      : { extra: saved.extra.map((job) => ({ ...job, mention: free(job.mention) ?? null })) }),
  };
}

const MODELS_PER_AGENT = 6;

const isZen = (model: TeamModel) => model.slug.startsWith("opencode/");

/**
 * The models worth offering. What the user turned on and off in Settings decides; until they do,
 * leave out what they likely can't run: Claude Code names every Claude model whatever service it is
 * pointed at, and OpenCode names its whole paid catalog.
 */
export function offeredModels<Model extends TeamModel>(
  agent: Pick<TeamAgent, "instanceId" | "driverKind" | "hiddenModels" | "modelOrder"> & {
    readonly models: ReadonlyArray<Model>;
  },
): ReadonlyArray<Model> {
  const order = new Map((agent.modelOrder ?? []).map((slug, index) => [slug, index]));
  const rankOf = (model: Model) => order.get(model.slug) ?? order.size + (model.isDefault ? 0 : 1);
  const models = [...agent.models].sort((a, b) => rankOf(a) - rankOf(b));
  const hidden = new Set(agent.hiddenModels ?? []);
  if (hidden.size > 0) return models.filter((model) => model.isCustom || !hidden.has(model.slug));
  const current = models.filter((model) => !model.isLegacy);
  if (agent.driverKind === "opencode")
    return [
      ...current.filter((model) => !isZen(model)),
      ...current.filter((model) => isZen(model) && model.slug.endsWith("-free")),
    ].slice(0, MODELS_PER_AGENT);
  // Claude Code reports a model set through its environment like any other, not as custom.
  const own = current.filter(
    (model) =>
      model.isCustom || (agent.driverKind === "claudeAgent" && !model.slug.startsWith("claude")),
  );
  // A second account with its own models is a router, and serves only those.
  const usable = agent.instanceId !== agent.driverKind && own.length > 0 ? own : current;
  return usable.slice(0, MODELS_PER_AGENT);
}

/** OpenCode reaches several services, and the user knows them by their own names. */
const serviceName = (agent: TeamAgent, model: TeamModel) =>
  agent.driverKind === "opencode" && !isZen(model)
    ? (model.subProvider ?? agent.displayName)
    : agent.displayName;

/** The team member a task belongs to. Agents may name a model by its alias; team blocks never do. */
export function teamMemberOf(
  agents: ReadonlyArray<TeamAgent>,
  instanceId: string,
  name: string,
): string {
  const models = agents.find((entry) => entry.instanceId === instanceId)?.models ?? [];
  const model =
    models.find((entry) => entry.slug === name) ??
    models.find((entry) =>
      entry.aliases?.some((alias) => alias.toLowerCase() === name.toLowerCase()),
    );
  return teamMember(instanceId, model?.slug ?? name);
}

/** What to call an agent with one of its models, also when either is gone. */
export function teamMemberName(
  agents: ReadonlyArray<TeamAgent>,
  instanceId: string,
  slug: string | null,
): string {
  const agent = agents.find((entry) => entry.instanceId === instanceId);
  const model = agent?.models.find((entry) => entry.slug === slug);
  if (agent === undefined || model === undefined)
    return [agent?.displayName ?? instanceId, slug].filter(Boolean).join(" · ");
  return `${serviceName(agent, model)} · ${model.name}`;
}

/** Every agent's offered models, its best pick first. */
export function listTeamChoices<InstanceId extends string>(
  agents: ReadonlyArray<TeamAgent<InstanceId>>,
): ReadonlyArray<TeamChoice<InstanceId>> {
  return agents.flatMap((agent) =>
    offeredModels(agent).map((model) => ({
      mention: formatComposerModelMention(agent.instanceId, model.slug),
      instanceId: agent.instanceId,
      driverKind: agent.driverKind,
      model: model.slug,
      agentName: serviceName(agent, model),
      modelName: model.name,
    })),
  );
}

/** The saved team. Only the leader has a default: every helper joins by invitation. */
export function resolveTeam<InstanceId extends string>(
  choices: ReadonlyArray<TeamChoice<InstanceId>>,
  saved: SavedTeam,
): Team<InstanceId> {
  const find = (mention: string | null | undefined) =>
    choices.find((choice) => choice.mention === mention) ?? null;
  const pick = (role: TeamRole) => find(saved[role]);
  return {
    leader:
      pick("leader") ??
      choices.find((choice) => choice.instanceId === "claudeAgent") ??
      choices[0] ??
      null,
    builder: pick("builder"),
    researcher: pick("researcher"),
    tester: pick("tester"),
    extra: (saved.extra ?? []).map((job) => ({ ...job, choice: find(job.mention) })),
    backup: find(saved.backup),
    easy: find(saved.smart?.easy),
    hard: find(saved.smart?.hard),
    tokenLimit: saved.tokenLimit ?? null,
    fixRounds: saved.fixRounds ?? null,
  };
}

/** Easy jobs go to an agent with a daily allowance or on a cheaper service, hard ones to the main one. */
export function suggestSmartPicker(
  choices: ReadonlyArray<TeamChoice>,
  budgets: ReadonlyArray<{ readonly instanceId: string; readonly modelPrefix: string }>,
): { readonly easy: string | null; readonly hard: string | null } {
  const hard = choices.find((choice) => choice.instanceId === "claudeAgent") ?? choices[0];
  const easy =
    choices.find((choice) =>
      budgets.some(
        (budget) =>
          budget.instanceId === choice.instanceId && choice.model.startsWith(budget.modelPrefix),
      ),
    ) ??
    choices.find((choice) => choice.instanceId !== hard?.instanceId) ??
    hard;
  return { easy: easy?.mention ?? null, hard: hard?.mention ?? null };
}

/**
 * Ready-made teams to start from. T4 has no prices, so "cheap" means the agents that are neither the
 * main Claude nor Codex, such as routers and OpenCode.
 */
export function starterTeams(choices: ReadonlyArray<TeamChoice>): {
  readonly cheap: SavedTeam;
  readonly best: SavedTeam;
  readonly bugHunt: SavedTeam;
} {
  const main = choices.find((choice) => choice.instanceId === "claudeAgent") ?? choices[0];
  const codex = choices.find((choice) => choice.driverKind === "codex");
  const others = choices.filter(
    (choice, index) =>
      choice.instanceId !== "claudeAgent" &&
      choice.driverKind !== "codex" &&
      choices.findIndex((other) => other.agentName === choice.agentName) === index,
  );
  const first = others[0] ?? codex ?? main;
  const second = others[1] ?? first;
  const save = (
    builder?: TeamChoice | null,
    researcher?: TeamChoice | null,
    tester?: TeamChoice | null,
  ): SavedTeam => ({
    leader: main?.mention ?? null,
    builder: builder?.mention ?? null,
    researcher: researcher?.mention ?? null,
    tester: tester?.mention ?? null,
  });
  return {
    cheap: save(first, second, second),
    best: save(codex ?? main, first, main),
    bugHunt: save(null, first, codex ?? second),
  };
}

const HELPER_JOBS: Readonly<Record<Exclude<TeamRole, "leader">, string>> = {
  builder: "Builder: writes the code.",
  researcher: "Researcher: looks things up and reports facts with links. Changes no files.",
  tester: "Tester: runs the app and its checks and reports bugs with steps. Fixes nothing.",
};

const EXTRA_HELPER_JOBS: Readonly<Record<Exclude<ExtraJobKind, "custom">, string>> = {
  ...HELPER_JOBS,
  designer: "Designer: designs screens, layout, colours and text sizes, and writes their styles.",
  artist:
    "Artist: makes game art, icons and images. If it cannot make images, it says so instead of pretending.",
  gameTester:
    "Game tester: plays the game and reports what breaks or feels wrong, with steps. Fixes nothing.",
  writer: "Writer: writes in-app text, guides and store pages. Changes no code logic.",
  security:
    "Security checker: looks for leaked keys, unsafe code and risky packages, and reports them. Never repeats a key it finds. Fixes nothing.",
};

/**
 * The server reads who is invited from the team block, so the user's words must stay one line and
 * hold nothing that reads as a block or a model.
 */
const plainWords = (text: string | undefined, longest: number) =>
  (text ?? "")
    .replace(/[[\]]/g, "")
    .replace(/model:/gi, "model ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, longest);

function extraJobText(extra: Team["extra"], job: Team["extra"][number]): string {
  if (job.kind === "custom")
    return `${plainWords(job.name, 40) || "Helper"}: ${plainWords(job.work, 300) || "does what you ask it."}`;
  const number = extraJobNumber(extra, job);
  const text = EXTRA_HELPER_JOBS[job.kind];
  return number === 1 ? text : text.replace(":", ` ${number}:`);
}

const EASY_JOBS =
  "Easy jobs: small and clear work, such as one or two files, looking things up, tests or text.";
const HARD_JOBS =
  "Hard jobs: many files at once, security, data that could be lost, tricky bugs, or an easy job that failed.";
const SMART_RULE =
  "Smart picker is on: before each task, judge how hard it is. A helper with a fixed job above does that job; everything else goes to the agent for easy or for hard jobs. When unsure, start with the easy one. If its result is wrong twice, give the task to the hard one instead of asking a third time.";
const BACKUP_RULE =
  "If a helper stops with an error or runs out of usage, T4 gives its task to the backup itself. Give the backup nothing else.";

export const hasHelper = (team: Team) =>
  [
    team.builder,
    team.researcher,
    team.tester,
    team.easy,
    team.hard,
    ...team.extra.map((job) => job.choice),
  ].some((choice) => choice !== null);

/** A chat with one agent can still have a backup, a token limit or the test loop. */
export const hasJobRules = (team: Team) =>
  team.backup !== null || team.tokenLimit !== null || team.fixRounds !== null;

export const hasTeamBrief = (prompt: string) => prompt.search(TEAM_BLOCK_PATTERN) !== -1;
export const withoutTeamBrief = (prompt: string) => prompt.replace(TEAM_BLOCK_PATTERN, "");

/** Most sub-agents of each agent working at once; the server enforces it. */
export type SubagentLimits = { readonly [instanceId: string]: number | undefined };

/** Ends the prompt with the team's rules, replacing earlier ones. */
export function withTeamBrief(
  prompt: string,
  team: Team,
  limits: SubagentLimits = {},
  planFirst = false,
  startedAt = DateTime.formatIso(DateTime.nowUnsafe()),
): string {
  const rules = teamJobLines(
    {
      backup: team.backup?.mention ?? null,
      tokenLimit: team.tokenLimit,
      fixRounds: team.fixRounds,
    },
    startedAt,
  );
  if (!hasHelper(team))
    return `${withoutTeamBrief(prompt)}\n\n${[
      TEAM_BLOCK_START,
      "You work alone: start no helpers.",
      ...rules,
      TEAM_BLOCK_END,
    ].join("\n")}`;
  const jobs = [
    ...(["builder", "researcher", "tester"] as const).map((role) => ({
      choice: team[role],
      text: HELPER_JOBS[role],
    })),
    ...team.extra.map((job) => ({ choice: job.choice, text: extraJobText(team.extra, job) })),
    { choice: team.easy, text: EASY_JOBS },
    { choice: team.hard, text: HARD_JOBS },
  ];
  const helpers = jobs.flatMap(({ choice, text }) => {
    if (choice === null) return [];
    const limit = limits[choice.instanceId];
    const most = limit === undefined ? "" : ` (at most ${limit} working at once)`;
    return [`- ${text} ${choice.mention}${most}`];
  });
  return `${withoutTeamBrief(prompt)}\n\n${[
    TEAM_BLOCK_START,
    "You lead this team: plan the work, guide the helpers, review all their code, and fix the bugs yourself.",
    ...helpers,
    ...rules,
    ...(team.easy !== null && team.hard !== null ? [SMART_RULE] : []),
    ...(team.backup === null ? [] : [BACKUP_RULE]),
    ...(planFirst ? [TEAM_PLAN_LINE] : []),
    "Only these helpers are invited; T4 refuses every other agent. The user can change the team while you work: a newer team block replaces this one, so give new helpers work and stop using those who left. If you need another agent, ask the user to invite it.",
    "Plan first, then write down all helper tasks in one `team_tasks` call. T4 starts each one when its helper and its files are free, passes results on, runs the tests, sends bugs back to be fixed, and wakes you when it all ended or something needs you. So do not start tasks one by one, wait or poll.",
    "Make tasks that can run at the same time: separate files, and `after` only where one really needs another's result. A few whole parts beat many small ones, because every helper first has to read its way in. Give work on the same files to the same helper.",
    "List in `files` everything a task may change; T4 never lets two tasks with the same files run at once. Leave files you change yourself out of every running task.",
    "Give work that changes the app a `test` by the tester, if there is one. Set `easy` for small and clear work.",
    "Only you give out tasks, and only with `team_tasks`: no other sub-agents, workflows or extra threads. A helper sees only its `task` text. T4 adds the task's files, its rules and the reply form, so write only what to do and what the helper must know, in few words.",
    "Name in `task` the skills and connections it really needs; most need none. If a helper ends as `blocked` and asks for one in `needs`, give the task again under the same id with your decision. If a helper does not have a skill, write the instructions it needs into `task`.",
    "T4 gives what helpers learned to every later helper, so do not repeat it. Answer the user in normal words, not JSON.",
    "Read every changed line before you accept it. Do small jobs yourself. If a helper fails or runs out of usage, take over its part and say so.",
    "Never send passwords, keys or private data to a helper.",
    "At the end, say who did what, which bugs you found and fixed, and what was not checked.",
    TEAM_BLOCK_END,
  ].join("\n")}`;
}

/** Ends the prompt with a notice that nobody but the chat's own agent may work any more. */
export const withTeamClosed = (prompt: string): string =>
  `${withoutTeamBrief(prompt)}\n\n${TEAM_BLOCK_START}\nThe team is closed. Start no more helpers, stop the ones still working, and carry on alone.\n${TEAM_BLOCK_END}`;
