import { useAtomValue } from "@effect/atom-react";
import {
  addExtraJob,
  EXTRA_JOBS,
  extraJobNumber,
  type ExtraJobKind,
  hasHelper,
  hasJobRules,
  listTeamChoices,
  MAX_EXTRA_JOBS,
  resolveTeam,
  suggestSmartPicker,
  type SavedTeam,
  type SubagentLimits,
  type Team,
  TEAM_ROLES,
  type TeamChoice,
  type TeamRole,
  offeredModels,
  teamMemberName,
  withoutMember,
} from "@t3tools/client-runtime/ai-team";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { invitedMembers, isTeamWaiting, teamJob } from "@t3tools/shared/aiTeam";
import * as Schema from "effect/Schema";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { UsersIcon, XIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "../../providerInstances";
import { useQuietThreadVisibleTurnItemsValue, useThreadStructureValue } from "../../state/entities";
import { useManagedPolicy } from "../../state/managedPolicy";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { DraftInput } from "../ui/draft-input";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { useCurrentTeam, useNamedTeams } from "./savedTeams";
import { TeamMemoryView } from "./TeamMemoryView";
import { TokenBudgetRows } from "./TokenBudgetRows";
import {
  selectTeamBlock,
  selectWorkingTaskCount,
  TeamBoard,
  TeamGoButton,
  TeamScoreboard,
} from "./ComposerTeamBoard";

const NOBODY = "nobody";
const NO_LIMIT = "none";
const LIMIT_CHOICES = [0, 1, 2, 3, 4, 5, 10, 15, 20, 30, 50];
const NO_LIMITS: SubagentLimits = {};
const MILLION = 1_000_000;
const TOKEN_LIMITS = [1, 5, 10, 25, 50, 100, 250, 500].map((count) => count * MILLION);
const FIX_ROUNDS = [1, 2, 3, 5, 10];

/** The composer's Team button and the dialog that says which agent does each job. */
export function ComposerTeamMaker(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly active: boolean;
  /** An agent is working, so a new team is sent to it at once when the composer is empty. */
  readonly live: boolean;
  readonly canSteer: boolean;
  /** Null while the chat is a draft. */
  readonly threadRef: ScopedThreadRef | null;
  readonly onApply: (
    team: Team<ProviderInstanceId>,
    limits: SubagentLimits,
    planFirst: boolean,
    /** When the job this changes began, so its token count goes on. */
    startedAt: string | undefined,
  ) => void;
  readonly onRemove: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState("team");
  const block = useQuietThreadVisibleTurnItemsValue(props.threadRef, selectTeamBlock);
  const working = useThreadStructureValue(props.threadRef, selectWorkingTaskCount);
  const invited = (block !== null && invitedMembers(block)) || [];
  const nameOf = (member: string) => {
    const slash = member.indexOf("/");
    return teamMemberName(
      props.instanceEntries,
      member.slice(0, slash),
      member.slice(slash + 1) || null,
    );
  };
  const waiting = block !== null && isTeamWaiting(block);
  const [planFirst, setPlanFirst] = useLocalStorage(
    "t3code:ai-team:plan-first:v1",
    true,
    Schema.Boolean,
  );
  const [saved, setSaved] = useCurrentTeam();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(props.environmentId));
  const readyAgents = props.instanceEntries.filter(isProviderInstancePickerReady).map((entry) => {
    const preferences = settings?.providerModelPreferences?.[entry.instanceId];
    const agent = {
      ...entry,
      hiddenModels: preferences?.hiddenModels,
      modelOrder: preferences?.modelOrder,
    };
    return { ...agent, offered: offeredModels(agent) };
  });
  const choices = listTeamChoices(readyAgents);
  const limits = settings?.subagentLimits ?? NO_LIMITS;
  // A pick that is turned off or signed out now, so the job would silently have nobody.
  const isGone = (mention: string | null | undefined) =>
    mention != null && !choices.some((choice) => choice.mention === mention);
  const team = resolveTeam(choices, saved);
  const roles: Readonly<Record<TeamRole, { readonly title: string; readonly job: string }>> = {
    leader: {
      title: gt`Leader`,
      job: gt`Plans the work, guides the other AIs, reviews their code and fixes the bugs.`,
    },
    builder: { title: gt`Builder`, job: gt`Writes the code the leader asks for.` },
    researcher: {
      title: gt`Researcher`,
      job: gt`Looks things up and brings back facts with links. Changes no files.`,
    },
    tester: {
      title: gt`Tester`,
      job: gt`Runs the app and its checks, then reports bugs to the leader.`,
    },
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {waiting && !props.live && !props.active ? (
        <div className="me-1">
          <TeamGoButton threadRef={props.threadRef} block={block} />
        </div>
      ) : null}
      <DialogTrigger
        render={
          <Button
            type="button"
            size="sm"
            variant={props.active ? "secondary" : "ghost"}
            aria-pressed={props.active}
            aria-label={gt`Team`}
          />
        }
      >
        <UsersIcon aria-hidden />
        <span className="@max-md/composer-footer:hidden">
          <T>Team</T>
        </span>
        {working > 0 ? <span className="tabular-nums">{working}</span> : null}
      </DialogTrigger>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Team maker</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Only the AIs you invite can work. You can add or remove one at any time, even while
              the team is working.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="mb-5">
            <ToggleGroup
              aria-label={gt`Team views`}
              value={[view]}
              onValueChange={([next]) => {
                if (next !== undefined) setView(next);
              }}
            >
              <Toggle value="team">
                <T>Team</T>
              </Toggle>
              <Toggle value="board">
                <T>Live board</T>
              </Toggle>
              <Toggle value="scores">
                <T>Scoreboard</T>
              </Toggle>
              <Toggle value="memory">
                <T>Memory</T>
              </Toggle>
            </ToggleGroup>
          </div>
          {view === "board" ? (
            <TeamBoard
              threadRef={props.threadRef}
              block={block}
              agents={props.instanceEntries}
              steer={props.live && props.canSteer}
              // Otherwise the next team update would invite the kicked agent again.
              onKicked={(member) => setSaved(withoutMember(saved, member))}
            />
          ) : view === "memory" ? (
            <TeamMemoryView
              key={props.projectId}
              environmentId={props.environmentId}
              projectId={props.projectId}
              agents={props.instanceEntries}
            />
          ) : view === "scores" ? (
            <TeamScoreboard environmentId={props.environmentId} agents={props.instanceEntries} />
          ) : (
            <div className="grid gap-5">
              <SavedTeamRow choices={choices} current={saved} onPick={setSaved} />
              {invited.length > 0 ? (
                <div className="text-sm">
                  {gt`In this chat now: ${{ names: invited.map(nameOf).join(", ") }}`}
                </div>
              ) : null}
              {TEAM_ROLES.map((role) => (
                <JobRow
                  key={role}
                  id={role}
                  title={roles[role].title}
                  job={roles[role].job}
                  choices={choices}
                  value={team[role]?.mention ?? null}
                  required={role === "leader"}
                  gone={isGone(saved[role])}
                  onPick={(mention) => setSaved({ ...saved, [role]: mention })}
                />
              ))}
              <ExtraJobRows
                roles={roles}
                choices={choices}
                team={team}
                saved={saved}
                isGone={isGone}
                onChange={setSaved}
              />
              <SmartPickerRows
                choices={choices}
                team={team}
                saved={saved}
                isGone={isGone}
                suggestion={suggestSmartPicker(choices, settings?.tokenBudgets ?? [])}
                onChange={setSaved}
              />
              <JobRow
                id="backup"
                title={gt`Backup player`}
                job={gt`Waits, and takes over when another AI runs out of usage or fails. If the leader stops, T4 gives it the whole chat.`}
                choices={choices}
                value={team.backup?.mention ?? null}
                gone={isGone(saved.backup)}
                onPick={(backup) => setSaved({ ...saved, backup })}
              />
              <JobRuleRows saved={saved} onChange={setSaved} />
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div id="team-plan-first" className="font-medium text-sm">
                    <T>Plan first</T>
                  </div>
                  <div className="text-muted-foreground text-sm">
                    <T>The leader shows who will do what, and nobody starts until you press Go.</T>
                  </div>
                </div>
                <Switch
                  aria-labelledby="team-plan-first"
                  checked={planFirst}
                  onCheckedChange={setPlanFirst}
                />
              </div>
              <ConnectionsRow environmentId={props.environmentId} />
              <TokenBudgetRows
                environmentId={props.environmentId}
                agents={readyAgents.map((agent) => ({ ...agent, models: agent.offered }))}
              />
              <SubagentLimitRows
                environmentId={props.environmentId}
                agents={readyAgents.map((agent) => ({
                  ...agent,
                  // One limit counts everything an agent reaches, so name it all.
                  displayName:
                    [
                      ...new Set(
                        choices
                          .filter((choice) => choice.instanceId === agent.instanceId)
                          .map((choice) => choice.agentName),
                      ),
                    ].join(" + ") || agent.displayName,
                }))}
                limits={limits}
              />
            </div>
          )}
        </DialogPanel>
        <DialogFooter>
          {props.active ? (
            <Button
              variant="outline"
              onClick={() => {
                props.onRemove();
                setOpen(false);
              }}
            >
              <T>Remove team</T>
            </Button>
          ) : invited.length > 0 ? (
            <Button
              variant="outline"
              onClick={() => {
                props.onClose();
                setOpen(false);
              }}
            >
              <T>Close team</T>
            </Button>
          ) : null}
          {view === "team" ? (
            <Button
              disabled={team.leader === null || !(hasHelper(team) || hasJobRules(team))}
              onClick={() => {
                // Someone added to a team that already has its Go starts without a second one.
                props.onApply(
                  team,
                  limits,
                  planFirst && hasHelper(team) && (!props.live || block === null || waiting),
                  props.live && block !== null
                    ? (teamJob(block).startedAt ?? undefined)
                    : undefined,
                );
                setOpen(false);
              }}
            >
              {props.live ? <T>Update team now</T> : <T>Use this team</T>}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

type RoleText = { readonly title: string; readonly job: string };

function JobRow(props: {
  readonly id: string;
  readonly title: string;
  readonly job: string;
  readonly choices: ReadonlyArray<TeamChoice>;
  readonly value: string | null;
  readonly required?: boolean;
  readonly gone: boolean;
  readonly onPick: (mention: string | null) => void;
  readonly onRemove?: () => void;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const items = [
    ...(props.required ? [] : [{ value: NOBODY, label: gt`Nobody` }]),
    ...props.choices.map((choice) => ({
      value: choice.mention,
      label: `${choice.agentName} · ${choice.modelName}`,
    })),
  ];
  return (
    <div className="grid gap-2">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="font-medium text-sm">{props.title}</div>
          <div id={`team-job-${props.id}`} className="text-muted-foreground text-sm">
            {props.job}
          </div>
        </div>
        {props.onRemove ? (
          <Button
            variant="ghost"
            size="icon-micro"
            aria-label={gt`Remove ${{ job: props.title }}`}
            onClick={props.onRemove}
          >
            <XIcon aria-hidden />
          </Button>
        ) : null}
      </div>
      {props.children}
      <Select
        items={items}
        value={props.value ?? (props.required ? null : NOBODY)}
        onValueChange={(value) => {
          if (value !== null) props.onPick(value === NOBODY ? null : value);
        }}
      >
        <SelectTrigger aria-label={props.title} aria-describedby={`team-job-${props.id}`}>
          <SelectValue placeholder={gt`Choose an AI`} />
        </SelectTrigger>
        <SelectPopup>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      {props.gone ? (
        <div className="text-destructive text-sm">
          <T>The AI you picked is turned off or signed out. Pick another one.</T>
        </div>
      ) : null}
    </div>
  );
}

function ExtraJobRows(props: {
  readonly roles: Readonly<Record<TeamRole, RoleText>>;
  readonly choices: ReadonlyArray<TeamChoice>;
  readonly team: Team;
  readonly saved: SavedTeam;
  readonly isGone: (mention: string | null) => boolean;
  readonly onChange: (saved: SavedTeam) => void;
}) {
  const gt = useGT();
  const extra = props.saved.extra ?? [];
  const kinds: Readonly<Record<ExtraJobKind, RoleText>> = {
    builder: props.roles.builder,
    researcher: props.roles.researcher,
    tester: props.roles.tester,
    designer: { title: gt`Designer`, job: gt`Designs the screens, layout and colors.` },
    artist: {
      title: gt`Artist`,
      job: gt`Makes game art and icons. Pick an AI that can make images.`,
    },
    gameTester: {
      title: gt`Game tester`,
      job: gt`Plays the game and reports what breaks or feels wrong.`,
    },
    writer: { title: gt`Writer`, job: gt`Writes in-app text, guides and store pages.` },
    security: {
      title: gt`Security checker`,
      job: gt`Looks for leaked keys and unsafe code.`,
    },
    custom: { title: gt`Your own job`, job: gt`Type a name and what this AI should do.` },
  };
  const change = (id: number, next: Partial<(typeof extra)[number]>) =>
    props.onChange({
      ...props.saved,
      extra: extra.map((job) => (job.id === id ? { ...job, ...next } : job)),
    });
  const items = EXTRA_JOBS.map((kind) => ({ value: kind, label: kinds[kind].title }));

  return (
    <>
      {extra.map((job, index) => {
        const number = extraJobNumber(extra, job);
        const name = job.kind === "custom" && job.name ? job.name : kinds[job.kind].title;
        return (
          <JobRow
            key={job.id}
            id={`extra-${job.id}`}
            title={number === 1 || (job.kind === "custom" && job.name) ? name : `${name} ${number}`}
            job={kinds[job.kind].job}
            choices={props.choices}
            value={props.team.extra[index]?.choice?.mention ?? null}
            gone={props.isGone(job.mention)}
            onPick={(mention) => change(job.id, { mention })}
            onRemove={() =>
              props.onChange({ ...props.saved, extra: extra.filter((other) => other !== job) })
            }
          >
            {job.kind === "custom" ? (
              <>
                <DraftInput
                  size="sm"
                  maxLength={40}
                  value={job.name ?? ""}
                  aria-label={gt`Job name`}
                  placeholder={gt`Job name`}
                  onCommit={(value) => change(job.id, { name: value.trim() })}
                />
                <DraftInput
                  size="sm"
                  maxLength={300}
                  value={job.work ?? ""}
                  aria-label={gt`What this AI does`}
                  placeholder={gt`What this AI does`}
                  onCommit={(value) => change(job.id, { work: value.trim() })}
                />
              </>
            ) : null}
          </JobRow>
        );
      })}
      {extra.length < MAX_EXTRA_JOBS ? (
        <Select
          items={items}
          value={null}
          onValueChange={(kind) => {
            if (kind !== null) props.onChange(addExtraJob(props.saved, kind));
          }}
        >
          <SelectTrigger aria-label={gt`Add job`}>
            <SelectValue placeholder={gt`Add job`} />
          </SelectTrigger>
          <SelectPopup>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}
    </>
  );
}

/** Lets the leader choose between a cheap and a strong AI for each task. */
function SmartPickerRows(props: {
  readonly choices: ReadonlyArray<TeamChoice>;
  readonly team: Team;
  readonly saved: SavedTeam;
  readonly isGone: (mention: string | null) => boolean;
  readonly suggestion: NonNullable<SavedTeam["smart"]>;
  readonly onChange: (saved: SavedTeam) => void;
}) {
  const gt = useGT();
  const smart = props.saved.smart ?? null;
  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <div>
          <div id="team-smart-picker" className="font-medium text-sm">
            <T>Smart picker</T>
          </div>
          <div className="text-muted-foreground text-sm">
            <T>
              The leader judges each task. Easy ones go to one AI, hard ones to another, and an easy
              one that goes wrong twice moves up.
            </T>
          </div>
        </div>
        <Switch
          aria-labelledby="team-smart-picker"
          checked={smart !== null}
          disabled={props.choices.length === 0}
          onCheckedChange={(on) =>
            props.onChange({ ...props.saved, smart: on ? props.suggestion : null })
          }
        />
      </div>
      {smart === null ? null : (
        <>
          <JobRow
            id="easy"
            title={gt`Easy jobs`}
            job={gt`Small, clear work. Pick an AI with many tokens.`}
            choices={props.choices}
            value={props.team.easy?.mention ?? null}
            gone={props.isGone(smart.easy)}
            onPick={(easy) => props.onChange({ ...props.saved, smart: { ...smart, easy } })}
          />
          <JobRow
            id="hard"
            title={gt`Hard jobs`}
            job={gt`Big or risky work. Pick your best AI.`}
            choices={props.choices}
            value={props.team.hard?.mention ?? null}
            gone={props.isGone(smart.hard)}
            onPick={(hard) => props.onChange({ ...props.saved, smart: { ...smart, hard } })}
          />
        </>
      )}
    </>
  );
}

/** What T4 itself holds the job to, whoever works on it. */
function JobRuleRows(props: {
  readonly saved: SavedTeam;
  readonly onChange: (saved: SavedTeam) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const amount = new Intl.NumberFormat(locale, { notation: "compact" });
  return (
    <>
      <RuleRow
        id="fix-rounds"
        title={gt`Keep fixing until it passes`}
        text={gt`When the AI says it is done, T4 runs your project's build and tests itself and sends back what fails.`}
        none={gt`Off`}
        choices={FIX_ROUNDS.map((rounds) => ({
          value: rounds,
          label: rounds === 1 ? gt`Once` : gt`Up to ${{ rounds }} times`,
        }))}
        value={props.saved.fixRounds ?? null}
        onPick={(fixRounds) => props.onChange({ ...props.saved, fixRounds })}
      />
      <RuleRow
        id="token-limit"
        title={gt`Most tokens for this job`}
        text={gt`At this limit T4 stops the helpers and the leader finishes up. An AI's tokens count when its turn ends, so it can go a bit over.`}
        none={gt`No limit`}
        choices={TOKEN_LIMITS.map((tokens) => ({ value: tokens, label: amount.format(tokens) }))}
        value={props.saved.tokenLimit ?? null}
        onPick={(tokenLimit) => props.onChange({ ...props.saved, tokenLimit })}
      />
    </>
  );
}

function RuleRow(props: {
  readonly id: string;
  readonly title: string;
  readonly text: string;
  readonly none: string;
  readonly choices: ReadonlyArray<{ readonly value: number; readonly label: string }>;
  readonly value: number | null;
  readonly onPick: (value: number | null) => void;
}) {
  const items = [
    { value: NO_LIMIT, label: props.none },
    ...props.choices.map(({ value, label }) => ({ value: String(value), label })),
  ];
  return (
    <div className="flex items-center justify-between gap-3">
      <div>
        <div className="font-medium text-sm">{props.title}</div>
        <div id={`team-${props.id}`} className="text-muted-foreground text-sm">
          {props.text}
        </div>
      </div>
      <div className="w-36 shrink-0">
        <Select
          items={items}
          value={props.value === null ? NO_LIMIT : String(props.value)}
          onValueChange={(value) => {
            if (value !== null) props.onPick(value === NO_LIMIT ? null : Number(value));
          }}
        >
          <SelectTrigger aria-label={props.title} aria-describedby={`team-${props.id}`}>
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
    </div>
  );
}

function SavedTeamRow(props: {
  readonly choices: ReadonlyArray<TeamChoice>;
  readonly current: SavedTeam;
  readonly onPick: (team: SavedTeam) => void;
}) {
  const gt = useGT();
  const [name, setName] = useState("");
  const { teams, named, setNamed, isSaved } = useNamedTeams(props.choices);
  const newName = name.trim();

  return (
    <div className="grid gap-2">
      <div className="font-medium text-sm">
        <T>Saved teams</T>
      </div>
      <div className="flex flex-wrap gap-2">
        {teams.map((entry) => (
          <div key={entry.name} className="flex items-center">
            <Button variant="outline" size="sm" onClick={() => props.onPick(entry.team)}>
              {entry.name}
            </Button>
            {isSaved(entry.name) ? (
              <Button
                variant="ghost"
                size="icon-micro"
                aria-label={gt`Delete saved team ${{ name: entry.name }}`}
                onClick={() => setNamed(named.filter((other) => other.name !== entry.name))}
              >
                <XIcon aria-hidden />
              </Button>
            ) : null}
          </div>
        ))}
      </div>
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          // The dialog sits inside the composer's React tree, whose own form would send the message.
          event.stopPropagation();
          if (newName === "") return;
          setNamed([
            ...named.filter((entry) => entry.name !== newName),
            { name: newName, team: props.current },
          ]);
          setName("");
        }}
      >
        <Input
          size="sm"
          value={name}
          maxLength={40}
          aria-label={gt`Team name`}
          placeholder={gt`Name the team below to save it`}
          onChange={(event) => setName(event.target.value)}
        />
        <Button type="submit" variant="outline" size="sm" disabled={newName === ""}>
          <T>Save</T>
        </Button>
      </form>
    </div>
  );
}

function ConnectionsRow({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const policy = useManagedPolicy(environmentId);
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  return (
    <div className="flex items-center justify-between gap-3">
      <div>
        <div id="team-connections" className="font-medium text-sm">
          <T>Connections only when needed</T>
        </div>
        <div className="text-muted-foreground text-sm">
          <T>
            OpenCode AIs start faster with their own MCP connections off. They turn one on when a
            job needs it. This applies to every chat.
          </T>
        </div>
      </div>
      <Switch
        aria-labelledby="team-connections"
        checked={settings?.connectionsOnDemand ?? true}
        disabled={
          settings === null || !canWrite || isManagedSettingPath(policy, "connectionsOnDemand")
        }
        onCheckedChange={async (connectionsOnDemand) => {
          const result = await updateSettings({
            environmentId,
            input: { patch: { connectionsOnDemand } },
          });
          if (result._tag === "Failure")
            toastManager.add({
              type: "error",
              title: gt`Couldn't change the connections setting`,
              description: formatEnvironmentQueryError(result.cause, m),
            });
        }}
      />
    </div>
  );
}

function SubagentLimitRows(props: {
  readonly environmentId: EnvironmentId;
  readonly agents: ReadonlyArray<ProviderInstanceEntry>;
  readonly limits: SubagentLimits;
}) {
  const gt = useGT();
  const m = useMessages();
  const canWrite = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);
  const policy = useManagedPolicy(props.environmentId);
  const [saving, setSaving] = useState(false);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });

  const setLimit = async (agent: ProviderInstanceEntry, limit: number | null) => {
    const others = Object.entries(props.limits).filter(([id]) => id !== agent.instanceId);
    setSaving(true);
    const result = await updateSettings({
      environmentId: props.environmentId,
      input: {
        patch: {
          subagentLimits: Object.fromEntries(
            limit === null ? others : [...others, [agent.instanceId, limit]],
          ),
        },
      },
    });
    setSaving(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Couldn't change the limit for ${{ agent: agent.displayName }}`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
    }
  };

  return (
    <div className="grid gap-3">
      <div>
        <div className="font-medium text-sm">
          <T>Sub-agent limits</T>
        </div>
        <div className="text-muted-foreground text-sm">
          <T>
            How many sub-agents of each AI can work at once in one chat. This applies to every chat,
            with or without a team.
          </T>
        </div>
      </div>
      {props.agents.map((agent) => {
        const limit = props.limits[agent.instanceId];
        const items = [
          { value: NO_LIMIT, label: gt`No limit` },
          ...[...new Set([...LIMIT_CHOICES, ...(limit === undefined ? [] : [limit])])]
            .sort((a, b) => a - b)
            .map((count) => ({ value: String(count), label: String(count) })),
        ];
        return (
          <div key={agent.instanceId} className="flex items-center justify-between gap-3">
            <span className="min-w-0 truncate text-sm">{agent.displayName}</span>
            <div className="w-36 shrink-0">
              <Select
                items={items}
                value={limit === undefined ? NO_LIMIT : String(limit)}
                disabled={!canWrite || saving || isManagedSettingPath(policy, "subagentLimits")}
                onValueChange={(value) => {
                  if (value !== null)
                    void setLimit(agent, value === NO_LIMIT ? null : Number(value));
                }}
              >
                <SelectTrigger aria-label={gt`Sub-agent limit for ${{ agent: agent.displayName }}`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {items.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          </div>
        );
      })}
    </div>
  );
}
