import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * The team block a user's message carries. The newest one a user sent in a chat is that chat's
 * team: the server lets agents start only the agents it names.
 */
export const TEAM_BLOCK_START = "[Team]";
export const TEAM_BLOCK_END = "[/Team]";
export const TEAM_BLOCK_PATTERN = /\s*\[Team\][\s\S]*?\[\/Team\]/gu;

/**
 * Who is on the team: an agent with one model, as `<instance>/<model>`. The agent alone is not
 * enough, since OpenCode reaches several services the user pays for separately.
 */
export const teamMember = (instanceId: string, model: string) => `${instanceId}/${model}`;

/** The members a message invites; null when it says nothing about the team. */
export function invitedMembers(message: string): ReadonlyArray<string> | null {
  const block = message.match(TEAM_BLOCK_PATTERN)?.at(-1);
  if (block === undefined) return null;
  return [
    ...new Set(Array.from(block.matchAll(/^- .*?model:([^/\s]+\/\S+)/gmu), (match) => match[1]!)),
  ];
}

const PLAN_FIRST = "Plan first:";
const KICKED = "Kicked by the user:";
export const TEAM_PLAN_LINE = `${PLAN_FIRST} read what you need, then show the user a short table of each task, who does it and which files it may change. Then stop and wait. Change nothing yet: T4 refuses every helper until the user presses Go.`;

/** The last team block of a message, or null. */
export const teamBlock = (message: string): string | null =>
  message.match(TEAM_BLOCK_PATTERN)?.at(-1)?.trim() ?? null;

const linesOf = (block: string) => block.split("\n");

const BACKUP = "- Backup:";
const JOB_STARTED = "Job started:";
const TOKEN_LIMIT = "Token limit:";
const KEEP_FIXING = "Keep fixing:";

export interface TeamJobRules {
  readonly backup: string | null;
  readonly tokenLimit: number | null;
  readonly fixRounds: number | null;
}

/** The lines T4 itself acts on. `startedAt` keeps counting when a later block changes the team. */
export const teamJobLines = (rules: TeamJobRules, startedAt: string): ReadonlyArray<string> => [
  ...(rules.backup === null
    ? []
    : [
        `${BACKUP} waits until an agent runs out of usage or fails, then takes over its work. ${rules.backup}`,
      ]),
  ...(rules.tokenLimit === null && rules.fixRounds === null ? [] : [`${JOB_STARTED} ${startedAt}`]),
  ...(rules.tokenLimit === null
    ? []
    : [
        `${TOKEN_LIMIT} ${rules.tokenLimit} for the whole job. When it is reached, T4 stops the helpers and asks you to finish.`,
      ]),
  ...(rules.fixRounds === null
    ? []
    : [
        `${KEEP_FIXING} ${rules.fixRounds} rounds. After you finish, T4 runs the project's build and tests itself and sends you what failed. Fix the cause; never weaken or skip a test to make it pass.`,
      ]),
];

const numberAfter = (block: string, start: string) => {
  const line = linesOf(block).find((entry) => entry.startsWith(`${start} `));
  const value = line === undefined ? Number.NaN : Number.parseInt(line.slice(start.length + 1), 10);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
};

export function teamJob(block: string) {
  const started = linesOf(block).find((line) => line.startsWith(`${JOB_STARTED} `));
  const startedAt = started?.slice(JOB_STARTED.length + 1).trim() ?? null;
  return {
    backup:
      linesOf(block)
        .find((line) => line.startsWith(BACKUP))
        ?.match(/model:(\S+\/\S+)/u)?.[1] ?? null,
    startedAt: startedAt !== null && Number.isNaN(Date.parse(startedAt)) ? null : startedAt,
    tokenLimit: numberAfter(block, TOKEN_LIMIT),
    fixRounds: numberAfter(block, KEEP_FIXING),
  };
}

/** Whether the team may only plan until the user presses Go. */
export const isTeamWaiting = (block: string) =>
  linesOf(block).some((line) => line.startsWith(PLAN_FIRST));

export const approveTeamPlan = (block: string) =>
  linesOf(block)
    .filter((line) => !line.startsWith(PLAN_FIRST))
    .join("\n");

export const kickedMembers = (block: string): ReadonlyArray<string> =>
  linesOf(block).flatMap((line) =>
    line.startsWith(`${KICKED} `) ? [line.slice(KICKED.length + 1)] : [],
  );

/** The same team without one member, which stays out even when it is the chat's own agent. */
export const kickFromTeam = (block: string, member: string) =>
  linesOf(block)
    .filter((line) => !(line.startsWith("- ") && invitesMember(line, member)))
    .flatMap((line) => (line === TEAM_BLOCK_END ? [`${KICKED} ${member}`, line] : [line]))
    .join("\n");

const invitesMember = (line: string, member: string) => line.split(" ").includes(`model:${member}`);

const TeamReply = Schema.fromJsonString(
  Schema.Struct({
    status: Schema.optional(Schema.String),
    summary: Schema.optional(Schema.String),
    filesChanged: Schema.optional(Schema.Array(Schema.String)),
    bugs: Schema.optional(
      Schema.Array(
        Schema.Struct({
          file: Schema.optional(Schema.String),
          line: Schema.optional(Schema.Unknown),
          problem: Schema.optional(Schema.String),
          steps: Schema.optional(Schema.Unknown),
        }),
      ),
    ),
  }),
);
const decodeTeamReply = Schema.decodeUnknownOption(TeamReply);

// Helpers often wrap the reply in a code fence or a sentence.
export const readTeamReply = (result: string | null) =>
  result === null
    ? undefined
    : Option.getOrUndefined(
        decodeTeamReply(result.slice(result.indexOf("{"), result.lastIndexOf("}") + 1)),
      );

const LearnedReply = Schema.fromJsonString(
  Schema.Struct({ learned: Schema.Array(Schema.Unknown) }),
);
const decodeLearnedReply = Schema.decodeUnknownOption(LearnedReply);
const decodeLearnedNote = Schema.decodeUnknownOption(
  Schema.Struct({
    note: Schema.String,
    files: Schema.optional(Schema.Array(Schema.String)),
  }),
);
const MAX_LEARNED = 8;

/** The lasting facts a helper put in its reply. A malformed one costs only itself. */
export function learnedNotes(
  result: string,
): ReadonlyArray<{ readonly note: string; readonly files: ReadonlyArray<string> }> {
  const reply = decodeLearnedReply(result.slice(result.indexOf("{"), result.lastIndexOf("}") + 1));
  if (Option.isNone(reply)) return [];
  return reply.value.learned
    .flatMap((entry) => {
      const note = decodeLearnedNote(entry);
      return Option.isNone(note)
        ? []
        : [{ note: note.value.note, files: (note.value.files ?? []).slice(0, 5).map(normalPath) }];
    })
    .slice(0, MAX_LEARNED);
}

const normalPath = (path: string) => path.replaceAll("\\", "/").replace(/^\.\//u, "");
// One helper may write the full path and another the path inside the project.
const isSameFile = (a: string, b: string) => a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);

/** A pattern stands for the folder it starts in; an empty path is the whole project. */
const ownedPath = (path: string) => {
  const plain = normalPath(path.trim());
  const star = plain.search(/[*?{]/u);
  const kept = star === -1 ? plain : plain.slice(0, plain.lastIndexOf("/", star) + 1);
  return kept.replace(/\/+$/u, "").replace(/^\.$/u, "").toLowerCase();
};

/** Whether a changed file is one of these files or lies in one of these folders. */
export const isOwnFile = (file: string, owned: ReadonlyArray<string>): boolean => {
  const path = ownedPath(file);
  return owned
    .map(ownedPath)
    .some(
      (own) =>
        own === "" ||
        isSameFile(path, own) ||
        path.startsWith(`${own}/`) ||
        path.includes(`/${own}/`),
    );
};

/** Whether two tasks could change the same file. */
export const filesOverlap = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean =>
  a
    .map(ownedPath)
    .some((one) =>
      b
        .map(ownedPath)
        .some(
          (two) =>
            one === two ||
            one === "" ||
            two === "" ||
            one.startsWith(`${two}/`) ||
            two.startsWith(`${one}/`),
        ),
    );

export interface EndedTeamTask {
  readonly threadId: string;
  readonly member: string;
  readonly status: string;
  readonly result: string | null;
}

/**
 * Each agent's record over ended tasks, oldest first. A reported bug counts against whoever last
 * changed that file before the report in the same chat; a bug nobody's reply explains counts for none.
 */
export function scoreTeam(tasks: ReadonlyArray<EndedTeamTask>) {
  const scores = new Map<
    string,
    { finished: number; unfinished: number; stopped: number; bugs: number }
  >();
  const scoreOf = (member: string) => {
    const score = scores.get(member) ?? { finished: 0, unfinished: 0, stopped: 0, bugs: 0 };
    scores.set(member, score);
    return score;
  };
  const changes: Array<{ threadId: string; member: string; file: string }> = [];
  const seenBugs = new Set<string>();
  for (const task of tasks) {
    const score = scoreOf(task.member);
    const reply = readTeamReply(task.result);
    if (task.status === "cancelled" || task.status === "interrupted") score.stopped += 1;
    else if (
      task.status !== "completed" ||
      reply?.status === "failed" ||
      reply?.status === "blocked"
    )
      score.unfinished += 1;
    else score.finished += 1;

    for (const bug of reply?.bugs ?? []) {
      const file = normalPath(bug.file ?? "");
      const key = JSON.stringify([task.threadId, file, bug.problem]);
      if (file === "" || seenBugs.has(key)) continue;
      seenBugs.add(key);
      const maker = changes.findLast(
        (change) => change.threadId === task.threadId && isSameFile(change.file, file),
      );
      if (maker !== undefined) scoreOf(maker.member).bugs += 1;
    }
    for (const file of reply?.filesChanged ?? [])
      changes.push({
        threadId: task.threadId,
        member: task.member,
        file: normalPath(file),
      });
  }
  return [...scores].map(([member, score]) => ({ member, ...score }));
}
