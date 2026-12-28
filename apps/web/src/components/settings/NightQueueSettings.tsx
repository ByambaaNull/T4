import { useAtomValue } from "@effect/atom-react";
import {
  hasHelper,
  listTeamChoices,
  resolveTeam,
  teamMemberName,
  withTeamBrief,
} from "@t3tools/client-runtime/ai-team";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { NightJob } from "@t3tools/contracts/nightQueue";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { isProviderInstancePickerReady } from "../../providerInstances";
import { useProjects } from "../../state/entities";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useCurrentTeam, useNamedTeams } from "../chat/savedTeams";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { useAgentEntries } from "../watch/useAgentEntries";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";

const AUTO = "auto";
const NO_PROJECT = "none";
const TEAM = "team:";
const HOURS = [1, 2, 3, 6, 12, 24];

/** Settings → Night queue: jobs the AIs work through on their own while the user is away. */
export function NightQueueSettings() {
  const gt = useGT();
  const { environment } = useSettingsScope();
  return (
    <SettingsPageContainer>
      {environment === null ? (
        <SettingsSection id="night-queue" title={gt`Night queue`}>
          {null}
        </SettingsSection>
      ) : (
        <NightQueuePanel
          key={environment.environmentId}
          environmentId={environment.environmentId}
        />
      )}
    </SettingsPageContainer>
  );
}

function NightQueuePanel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const live = useEnvironmentQuery(
    serverEnvironment.nightQueueLive({ environmentId, input: {} }),
    m,
  );
  const allowed = useAtomValue(serverEnvironment.setNightQueue.permissionAtom(environmentId));
  const change = useAtomCommand(serverEnvironment.setNightQueue, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const queue = live.data;

  const set = async (input: Parameters<typeof change>[0]["input"]) => {
    setBusy(true);
    const result = await change({ environmentId, input });
    setBusy(false);
    if (result._tag === "Failure")
      toastManager.add({
        type: "error",
        title: gt`Couldn't change the night queue`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
  };

  if (queue === null)
    return (
      <SettingsSection id="night-queue" title={gt`Night queue`}>
        <SettingsRow title={live.error ?? <T>Loading…</T>} />
      </SettingsSection>
    );

  const on = queue.mode !== "off";
  const waiting = queue.jobs.filter((job) => job.status === "waiting").length;
  const working = queue.jobs.some((job) => job.status === "working");
  const locked = !allowed || busy;
  return (
    <>
      <SettingsSection
        id="night-queue"
        title={gt`Night queue`}
        description={
          <T>
            Add jobs, press Start, and the AIs do them one after another without asking you
            anything. They have full access to this computer, so only add jobs you trust them with.
            Keep the computer plugged in and T4 open.
          </T>
        }
      >
        <SettingsRow
          title={
            queue.waitingForAgent && on ? (
              <T>Waiting for an AI with tokens left</T>
            ) : working ? (
              <T>Working</T>
            ) : on ? (
              <T>On, waiting for a job</T>
            ) : (
              <T>Off</T>
            )
          }
          description={
            queue.waitingForAgent && on ? (
              <T>It goes on by itself when tokens come back.</T>
            ) : (
              gt`Jobs waiting: ${{ waiting }}`
            )
          }
          control={
            on || working ? (
              <Button
                size="sm"
                variant="destructive"
                disabled={locked}
                onClick={() => void set({ mode: "off" })}
              >
                <T>Stop everything</T>
              </Button>
            ) : (
              <Button
                size="sm"
                disabled={locked || waiting === 0}
                onClick={() => void set({ mode: "untilEmpty" })}
              >
                <T>Start</T>
              </Button>
            )
          }
        />
        <SettingsRow
          title={<T>Run 24/7</T>}
          description={<T>Stays on when the list is empty and starts new jobs as you add them.</T>}
          control={
            <Switch
              checked={queue.mode === "always"}
              disabled={locked}
              aria-label={gt`Run 24/7`}
              onCheckedChange={(always) => void set({ mode: always ? "always" : "untilEmpty" })}
            />
          }
        />
        <SettingsRow
          title={<T>Time limit</T>}
          description={<T>How long one AI may work on a job before it is stopped.</T>}
          control={
            <ChoiceSelect
              label={gt`Time limit`}
              disabled={locked}
              value={String(queue.hoursPerJob)}
              items={HOURS.map((hours) => ({
                value: String(hours),
                label: gt`${{ hours }} h`,
              }))}
              onPick={(hours) => void set({ hoursPerJob: Number(hours) })}
            />
          }
        />
      </SettingsSection>
      <AddJobSection environmentId={environmentId} />
      <JobsSection environmentId={environmentId} jobs={queue.jobs} />
    </>
  );
}

function ChoiceSelect(props: {
  readonly label: string;
  readonly value: string;
  readonly disabled?: boolean;
  readonly items: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  readonly onPick: (value: string) => void;
}) {
  return (
    <Select
      items={props.items}
      value={props.value}
      disabled={props.disabled}
      onValueChange={(value) => {
        if (value !== null) props.onPick(value);
      }}
    >
      <SelectTrigger aria-label={props.label} size="sm">
        <SelectValue />
      </SelectTrigger>
      <SelectPopup>
        {props.items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function AddJobSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const allowed = useAtomValue(serverEnvironment.addNightJob.permissionAtom(environmentId));
  const addJob = useAtomCommand(serverEnvironment.addNightJob, { reportFailure: false });
  const projects = useProjects().filter(
    (project) =>
      project.environmentId === environmentId && !project.isScratch && project.archivedAt == null,
  );
  const choices = listTeamChoices(
    useAgentEntries(environmentId).filter(isProviderInstancePickerReady),
  );
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const [current] = useCurrentTeam();
  const named = useNamedTeams(choices);
  const teams = [{ name: gt`My team`, team: current }, ...named.teams].flatMap(
    ({ name, team: saved }, index) => {
      const team = resolveTeam(choices, saved);
      return hasHelper(team) ? [{ value: `${TEAM}${index}:${name}`, name, team }] : [];
    },
  );
  const [text, setText] = useState("");
  const [project, setProject] = useState(NO_PROJECT);
  const [agent, setAgent] = useState(AUTO);
  const [adding, setAdding] = useState(false);
  // A pick can disappear while the page is open: a removed project, a signed-out AI.
  const picked = choices.find((choice) => choice.mention === agent);
  const team = teams.find((entry) => entry.value === agent)?.team;
  const agentGone = agent !== AUTO && picked === undefined && team === undefined;
  const members =
    team === undefined
      ? []
      : [
          team.leader,
          team.builder,
          team.researcher,
          team.tester,
          team.easy,
          team.hard,
          ...team.extra.map((job) => job.choice),
          team.backup,
        ].flatMap((choice, index, all) =>
          choice !== null && all.findIndex((other) => other?.mention === choice.mention) === index
            ? [choice]
            : [],
        );
  const projectId = projects.find((entry) => entry.id === project)?.id ?? null;
  const [first, ...others] = (
    team !== undefined ? members : picked !== undefined ? [picked] : choices
  ).map(({ instanceId, model }): ModelSelection => ({ instanceId, model }));

  const add = async () => {
    if (first === undefined || agentGone) return;
    setAdding(true);
    const result = await addJob({
      environmentId,
      input: {
        projectId: projectId as ProjectId | null,
        text:
          team === undefined
            ? text.trim()
            : withTeamBrief(text.trim(), team, settings?.subagentLimits ?? {}),
        agents: [first, ...others],
        team: team !== undefined,
      },
    });
    setAdding(false);
    if (result._tag === "Success") setText("");
    else
      toastManager.add({
        type: "error",
        title: gt`Couldn't add the job`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
  };

  return (
    <SettingsSection id="night-queue-add" title={gt`Add a job`}>
      <div className="grid gap-3 p-4">
        <Textarea
          value={text}
          maxLength={20_000}
          disabled={!allowed}
          aria-label={gt`What should be done`}
          placeholder={gt`What should be done? Say how you will know it is finished.`}
          onChange={(event) => setText(event.currentTarget.value)}
        />
        <div className="flex flex-wrap items-center gap-2">
          <ChoiceSelect
            label={gt`Project`}
            value={projectId ?? NO_PROJECT}
            items={[
              { value: NO_PROJECT, label: gt`No project (new folder)` },
              ...projects.map((entry) => ({ value: entry.id, label: entry.title })),
            ]}
            onPick={setProject}
          />
          <ChoiceSelect
            label={gt`Who does it`}
            value={agentGone ? AUTO : agent}
            items={[
              { value: AUTO, label: gt`Auto: most tokens left` },
              ...teams.map((entry) => ({
                value: entry.value,
                label: gt`Team: ${{ team: entry.name }}`,
              })),
              ...choices.map((choice) => ({
                value: choice.mention,
                label: `${choice.agentName} · ${choice.modelName}`,
              })),
            ]}
            onPick={setAgent}
          />
          <Button
            size="sm"
            className="ms-auto"
            disabled={!allowed || adding || text.trim().length === 0 || first === undefined}
            onClick={() => void add()}
          >
            <T>Add job</T>
          </Button>
        </div>
        {team === undefined ? null : (
          <div className="text-muted-foreground text-sm">
            {gt`Leader: ${{ leader: `${members[0]?.agentName} · ${members[0]?.modelName}` }}. Helpers: ${{
              helpers:
                members
                  .slice(1)
                  .map((member) => `${member.agentName} · ${member.modelName}`)
                  .join(", ") || `${members[0]?.agentName} · ${members[0]?.modelName}`,
            }}.`}
          </div>
        )}
        {choices.length === 0 ? (
          <div className="text-destructive text-sm">
            <T>No AI is ready. Sign in to one or turn on its models in Providers.</T>
          </div>
        ) : null}
      </div>
    </SettingsSection>
  );
}

function JobsSection(props: {
  readonly environmentId: EnvironmentId;
  readonly jobs: ReadonlyArray<NightJob>;
}) {
  const gt = useGT();
  const entries = useAgentEntries(props.environmentId);
  if (props.jobs.length === 0) return null;
  return (
    <SettingsSection
      id="night-queue-jobs"
      title={gt`Jobs`}
      description={
        <T>
          Work on a project happens in a separate copy. Your project changes only when you press
          Keep.
        </T>
      }
    >
      {props.jobs.map((job) => (
        <JobRow
          key={job.id}
          environmentId={props.environmentId}
          job={job}
          agentName={
            job.current === null
              ? null
              : teamMemberName(entries, job.current.instanceId, job.current.model)
          }
        />
      ))}
    </SettingsSection>
  );
}

function JobRow(props: {
  readonly environmentId: EnvironmentId;
  readonly job: NightJob;
  readonly agentName: string | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, job } = props;
  const allowed = useAtomValue(serverEnvironment.keepNightJob.permissionAtom(environmentId));
  const keep = useAtomCommand(serverEnvironment.keepNightJob, { reportFailure: false });
  const retry = useAtomCommand(serverEnvironment.retryNightJob, { reportFailure: false });
  const remove = useAtomCommand(serverEnvironment.removeNightJob, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const title = job.text.trim().split("\n")[0]!;
  const ended = job.status !== "waiting" && job.status !== "working";

  const run = async (command: typeof keep) => {
    setBusy(true);
    const result = await command({ environmentId, input: { id: job.id } });
    setBusy(false);
    if (result._tag === "Failure")
      toastManager.add({
        type: "error",
        title: gt`That didn't work`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
  };

  return (
    <SettingsRow
      title={
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate">{title}</span>
          <StatusBadge job={job} />
        </span>
      }
      description={
        <span className="line-clamp-4 whitespace-pre-line break-words">
          {[props.agentName, job.note].filter(Boolean).join("\n")}
        </span>
      }
      control={
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          {job.launched ? (
            <Button
              size="sm"
              variant="outline"
              render={
                <Link
                  to="/$environmentId/$threadId"
                  params={buildThreadRouteParams(scopeThreadRef(environmentId, job.id))}
                />
              }
            >
              <T context="opens the chat where a job was done">Open chat</T>
            </Button>
          ) : null}
          {ended && job.separateCopy && job.launched ? (
            <Button
              size="sm"
              disabled={!allowed || busy || job.kept}
              onClick={() => void run(keep)}
            >
              {job.kept ? (
                <T context="a job's work is now in the project">Kept</T>
              ) : (
                <T context="bring a job's work into the project">Keep</T>
              )}
            </Button>
          ) : null}
          {ended && job.status !== "done" ? (
            <Button
              size="sm"
              variant="outline"
              disabled={!allowed || busy}
              onClick={() => void run(retry)}
            >
              <T>Try again</T>
            </Button>
          ) : null}
          {job.status !== "working" ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={!allowed || busy}
              aria-label={gt`Remove ${{ job: title }} from the list`}
              onClick={() => void run(remove)}
            >
              <T>Remove</T>
            </Button>
          ) : null}
        </div>
      }
    />
  );
}

function StatusBadge({ job }: { readonly job: NightJob }) {
  switch (job.status) {
    case "waiting":
      return (
        <Badge variant="outline">
          <T context="status of a queued job">Waiting</T>
        </Badge>
      );
    case "working":
      return (
        <Badge variant="info">
          <T context="status of a queued job">Working</T>
        </Badge>
      );
    case "done":
      return (
        <Badge variant="success">
          <T context="status of a queued job">Done</T>
        </Badge>
      );
    case "needsYou":
      return (
        <Badge variant="warning">
          <T context="status of a queued job">Needs you</T>
        </Badge>
      );
    case "failed":
      return (
        <Badge variant="error">
          <T context="status of a queued job">Failed</T>
        </Badge>
      );
    case "stopped":
      return (
        <Badge variant="outline">
          <T context="status of a queued job">Stopped</T>
        </Badge>
      );
  }
}
