import { teamMemberName } from "@t3tools/client-runtime/ai-team";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { WatchActivity, WatchChat, WatchState } from "@t3tools/contracts/teamWatch";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { Link, useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ArrowRightIcon, MaximizeIcon } from "lucide-react";
import { useRef } from "react";

import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { useConnectedEnvironmentIds, useEnvironmentLabel } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { buildThreadRouteParams } from "../../threadRoutes";
import { AgentElapsed } from "../chat/AgentElapsed";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { SidebarInset } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { jumpToAiThatNeedsYou } from "./jumpToAiThatNeedsYou";
import { useAgentEntries } from "./useAgentEntries";
import {
  shortDetail,
  WATCH_ACTIVITY_LABELS,
  WATCH_STATE_COLORS,
  WATCH_STATE_LABELS,
} from "./watchCopy";
import { WorkReportView } from "./WorkReportView";

export interface WatchSearch {
  readonly view?: "report" | undefined;
}

type Agents = ReturnType<typeof useAgentEntries>;

const ENDED: ReadonlySet<WatchState> = new Set(["finished", "stopped"]);

/** Everything the AIs do right now on one screen, or what they did while the user was away. */
export function WatchPage() {
  const gt = useGT();
  const navigate = useNavigate();
  const router = useRouter();
  const { view } = useSearch({ from: "/_chat/watch" });
  const environmentIds = useConnectedEnvironmentIds();
  const page = useRef<HTMLDivElement>(null);
  const showsReport = view === "report";
  return (
    <SidebarInset className="h-svh min-h-0 overflow-hidden md:h-dvh">
      <WorkspacePageHeader electron={isElectron}>
        <ToggleGroup
          aria-label={gt`Big screen views`}
          value={[view ?? "now"]}
          onValueChange={([next]) => {
            if (next !== undefined)
              void navigate({
                to: "/watch",
                search: next === "report" ? { view: "report" } : {},
                replace: true,
              });
          }}
        >
          <Toggle value="now">
            <T context="what the AIs are doing right now">Now</T>
          </Toggle>
          <Toggle value="report">
            <T context="what the AIs did while you were away">Report</T>
          </Toggle>
        </ToggleGroup>
        <div className="ms-auto flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={async () => {
              if (!(await jumpToAiThatNeedsYou(router)))
                toastManager.add({ type: "success", title: gt`No AI needs you right now` });
            }}
          >
            <T>Next AI that needs you</T>
            <ArrowRightIcon aria-hidden />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={gt`Full screen`}
            onClick={async () => {
              try {
                await page.current?.requestFullscreen();
              } catch (error) {
                toastManager.add({
                  type: "error",
                  title: gt`Couldn't open full screen`,
                  description: String(error),
                });
              }
            }}
          >
            <MaximizeIcon aria-hidden />
          </Button>
        </div>
      </WorkspacePageHeader>
      <div ref={page} className="flex min-h-0 flex-1 flex-col bg-background">
        <ScrollArea className="min-h-0 flex-1">
          <WorkspacePageContainer width="expanded">
            {environmentIds.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                <T>T4 is not connected to a computer.</T>
              </p>
            ) : null}
            {environmentIds.map((environmentId) => (
              <EnvironmentWatch
                key={environmentId}
                environmentId={environmentId}
                named={environmentIds.length > 1}
                showsReport={showsReport}
              />
            ))}
          </WorkspacePageContainer>
        </ScrollArea>
      </div>
    </SidebarInset>
  );
}

function EnvironmentWatch(props: {
  readonly environmentId: EnvironmentId;
  readonly named: boolean;
  readonly showsReport: boolean;
}) {
  const label = useEnvironmentLabel(props.environmentId);
  const agents = useAgentEntries(props.environmentId);
  return (
    <section className="grid gap-6">
      {props.named ? <h2 className="text-muted-foreground text-sm">{label}</h2> : null}
      {props.showsReport ? (
        <WorkReportView environmentId={props.environmentId} agents={agents} />
      ) : (
        <LiveView environmentId={props.environmentId} agents={agents} />
      )}
    </section>
  );
}

function LiveView(props: { readonly environmentId: EnvironmentId; readonly agents: Agents }) {
  const m = useMessages();
  const { environmentId, agents } = props;
  const live = useEnvironmentQuery(
    serverEnvironment.teamWatchLive({ environmentId, input: {} }),
    m,
  );
  if (live.data === null)
    return (
      <p className="text-muted-foreground text-sm">
        {live.error ?? <T>Looking at what the AIs are doing…</T>}
      </p>
    );
  const current = live.data.chats.filter((chat) => !ENDED.has(chat.state));
  const ended = live.data.chats.filter((chat) => ENDED.has(chat.state));
  return (
    <>
      {live.error === null ? null : <p className="text-destructive text-sm">{live.error}</p>}
      {current.length === 0 ? (
        <div className="grid gap-1 py-16 text-center">
          <h1 className="font-medium text-2xl">
            <T>All quiet</T>
          </h1>
          <p className="text-muted-foreground text-sm">
            <T>No AI is working. Start a chat, and you can watch it here.</T>
          </p>
        </div>
      ) : (
        <div className="grid gap-12">
          {current.map((chat) => (
            <ChatBlock
              key={chat.threadId}
              environmentId={environmentId}
              chat={chat}
              agents={agents}
            />
          ))}
        </div>
      )}
      {ended.length === 0 ? null : (
        <div className="grid gap-2 border-t pt-6">
          <h2 className="text-muted-foreground text-sm">
            <T>Ended in the last 30 minutes</T>
          </h2>
          {ended.map((chat) => (
            <div key={chat.threadId} className="flex items-baseline gap-3 text-sm">
              <StateWord state={chat.state} />
              <ChatLink environmentId={environmentId} threadId={chat.threadId}>
                <span className="truncate">{chat.title}</span>
              </ChatLink>
              <ChecksNote checks={chat.checks} />
              <span className="ms-auto shrink-0 text-muted-foreground tabular-nums">
                {formatTokens(chat.tokens)}
              </span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function ChatBlock(props: {
  readonly environmentId: EnvironmentId;
  readonly chat: WatchChat;
  readonly agents: Agents;
}) {
  const { agents, chat, environmentId } = props;
  // The chat takes the state of the helper that needs the user, but its leader is fine then.
  const helperHasIt = chat.helpers.some(({ state }) => state === chat.state);
  const used = chat.tokenLimit === null ? null : Math.min(1, chat.tokens / chat.tokenLimit);
  return (
    <article className="grid gap-4">
      <header className="flex items-start gap-6">
        <div className="grid min-w-0 gap-1">
          <div className="flex items-baseline gap-3 text-sm">
            <StateWord state={chat.state} />
            <ChecksNote checks={chat.checks} />
            <span className="truncate text-muted-foreground">{chat.project}</span>
          </div>
          <h1 className="min-w-0 font-medium text-2xl tracking-tight">
            <ChatLink environmentId={environmentId} threadId={chat.needsThreadId ?? chat.threadId}>
              <span className="truncate">{chat.title}</span>
            </ChatLink>
          </h1>
        </div>
        <div className="ms-auto grid shrink-0 justify-items-end gap-1">
          <span className="font-medium text-2xl tabular-nums tracking-tight">
            {formatTokens(chat.tokens)}
          </span>
          <span className="text-muted-foreground text-sm">
            {chat.tokenLimit === null ? (
              <T>tokens used</T>
            ) : (
              <TokenLimitText limit={formatTokens(chat.tokenLimit)} />
            )}
          </span>
          {used === null ? null : (
            <span aria-hidden className="h-1 w-32 overflow-hidden rounded-full bg-muted">
              <span
                className={cn(
                  "block h-full origin-left rounded-full",
                  used >= 1 ? "bg-destructive" : used >= 0.8 ? "bg-warning" : "bg-info",
                )}
                style={{ width: `${used * 100}%` }}
              />
            </span>
          )}
        </div>
      </header>
      <div>
        <WorkerLine
          name={teamMemberName(agents, chat.instanceId, chat.model)}
          state={helperHasIt ? "working" : chat.state}
          task={null}
          doing={chat.doing}
          waitsForHelpers={
            chat.doing === null &&
            chat.helpers.some(({ state }) => !ENDED.has(state) && state !== "failed")
          }
          startedAt={chat.startedAt}
          tokens={null}
        />
        {chat.helpers.length === 0 ? null : (
          <ul className="ms-1.25 border-s">
            {chat.helpers.map((helper) => (
              <li
                key={helper.threadId}
                className="relative ps-6 before:absolute before:start-0 before:top-5 before:h-px before:w-4 before:bg-border"
              >
                <Link
                  to="/$environmentId/$threadId"
                  params={buildThreadRouteParams(scopeThreadRef(environmentId, helper.threadId))}
                  className="block rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  <WorkerLine
                    name={teamMemberName(agents, helper.instanceId, helper.model)}
                    state={helper.state}
                    task={helper.title}
                    doing={helper.doing}
                    waitsForHelpers={false}
                    startedAt={helper.startedAt}
                    tokens={helper.tokens}
                  />
                </Link>
              </li>
            ))}
          </ul>
        )}
        {chat.plan === null ? null : <PlanLine plan={chat.plan} />}
      </div>
    </article>
  );
}

function PlanLine({ plan }: { readonly plan: NonNullable<WatchChat["plan"]> }) {
  const gt = useGT();
  const next = plan.waiting.join(", ");
  return (
    <p className="ps-5.5 pt-2 text-muted-foreground text-sm">
      {gt`${{ done: plan.done }} of ${{ total: plan.total }} tasks done`}
      {next === "" ? null : (
        <span className="block truncate">{gt`Waiting to start: ${{ next }}`}</span>
      )}
    </p>
  );
}

function TokenLimitText({ limit }: { readonly limit: string }) {
  const gt = useGT();
  return gt`of ${{ limit }} tokens`;
}

/** One AI: a dot in the colour of its state, who it is, and its newest step. */
function WorkerLine(props: {
  readonly name: string;
  readonly state: WatchState;
  readonly task: string | null;
  readonly doing: WatchActivity | null;
  readonly waitsForHelpers: boolean;
  readonly startedAt: string | null;
  readonly tokens: number | null;
}) {
  const m = useMessages();
  const { doing, state } = props;
  const ended = ENDED.has(state) || state === "failed";
  return (
    <div className={cn("flex items-start gap-3 py-2 text-sm", ended && "opacity-60")}>
      <span
        aria-hidden
        className={cn(
          "mt-1.25 size-2.5 shrink-0 rounded-full bg-current",
          WATCH_STATE_COLORS[state],
        )}
      />
      <div className="grid min-w-0 gap-0.5">
        <span className="flex min-w-0 gap-2">
          <span className="shrink-0 font-medium">{props.name}</span>
          <span className="truncate text-muted-foreground">{props.task}</span>
        </span>
        <span
          // A new step slides in once; nothing moves while the AI stays on it.
          key={doing === null ? state : `${doing.kind}:${doing.detail}`}
          className="flex min-w-0 gap-1.5 motion-safe:animate-step-in"
        >
          {doing === null || ended || state === "needsYou" || state === "stuck" ? (
            <span className={props.waitsForHelpers ? undefined : WATCH_STATE_COLORS[state]}>
              {props.waitsForHelpers ? (
                <T>Waiting for its helpers</T>
              ) : (
                m(WATCH_STATE_LABELS[state])
              )}
            </span>
          ) : (
            <>
              <span className="shrink-0">{m(WATCH_ACTIVITY_LABELS[doing.kind])}</span>
              <span
                dir="ltr"
                className="truncate font-mono text-muted-foreground text-xs leading-5"
              >
                {shortDetail(doing)}
              </span>
            </>
          )}
        </span>
      </div>
      <span className="ms-auto flex shrink-0 gap-4 text-muted-foreground tabular-nums">
        {props.tokens ? <span>{formatTokens(props.tokens)}</span> : null}
        {props.startedAt === null || ended ? null : (
          <span className="min-w-14 text-end">
            <AgentElapsed
              agent={{ status: "running", startedAt: props.startedAt, completedAt: null }}
            />
          </span>
        )}
      </span>
    </div>
  );
}

export function StateWord({ state }: { readonly state: WatchState }) {
  const m = useMessages();
  return (
    <span className={cn("shrink-0 font-medium", WATCH_STATE_COLORS[state])}>
      {m(WATCH_STATE_LABELS[state])}
    </span>
  );
}

export function ChecksNote({ checks }: { readonly checks: WatchChat["checks"] }) {
  const gt = useGT();
  if (checks === null) return null;
  const { round, rounds, status } = checks;
  return (
    <span className="shrink-0 text-muted-foreground">
      {status === "running"
        ? gt`T4 runs the project's checks`
        : status === "passed"
          ? gt`Tests pass`
          : status === "none"
            ? gt`No tests found to run`
            : gt`Tests fail, fix round ${{ round }} of ${{ rounds }}`}
    </span>
  );
}

export function ChatLink(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly children: React.ReactNode;
}) {
  return (
    <Link
      to="/$environmentId/$threadId"
      params={buildThreadRouteParams(scopeThreadRef(props.environmentId, props.threadId))}
      className="flex min-w-0 rounded-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {props.children}
    </Link>
  );
}
