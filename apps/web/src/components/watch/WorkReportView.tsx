import { teamMemberName } from "@t3tools/client-runtime/ai-team";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { markdownPlainText } from "../chat/timelineMinimapItems";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { openReport } from "./reportSeen";
import type { useAgentEntries } from "./useAgentEntries";
import { ChatLink, ChecksNote, StateWord } from "./WatchPage";

const HOUR = 3_600_000;
const LAST_LOOK = "last";
const SPANS = [12, 24, 24 * 7];

/** What happened while the user was away. It is read from T4's own records, so it costs no tokens. */
export function WorkReportView(props: {
  readonly environmentId: EnvironmentId;
  readonly agents: ReturnType<typeof useAgentEntries>;
}) {
  const gt = useGT();
  const m = useMessages();
  const { agents, environmentId } = props;
  const [openedAt] = useState(() => Date.now());
  const [lastLook] = useState(() => openReport(openedAt));
  const [span, setSpan] = useState(lastLook === null ? "24" : LAST_LOOK);
  const since = span === LAST_LOOK && lastLook !== null ? lastLook : openedAt - Number(span) * HOUR;
  const report = useEnvironmentQuery(
    serverEnvironment.workReport({
      environmentId,
      input: { since: new Date(since).toISOString() },
    }),
    m,
  );
  const items = [
    ...(lastLook === null ? [] : [{ value: LAST_LOOK, label: gt`Since you last looked` }]),
    { value: String(SPANS[0]), label: gt`Last 12 hours` },
    { value: String(SPANS[1]), label: gt`Last 24 hours` },
    { value: String(SPANS[2]), label: gt`Last 7 days` },
  ];
  const data = report.data;
  const count = (states: ReadonlyArray<string>) =>
    data?.chats.filter((chat) => states.includes(chat.state)).length ?? 0;
  const total = data?.agents.reduce((sum, agent) => sum + agent.tokens, 0) ?? 0;

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="font-medium text-2xl tracking-tight">
          {data === null
            ? gt`Report`
            : gt`${{ finished: count(["finished"]) }} finished, ${{
                trouble: count(["failed", "stuck", "stopped"]),
              }} not finished, ${{ needs: count(["needsYou"]) }} need you`}
        </h1>
        <div className="ms-auto flex items-center gap-2">
          <div className="w-52">
            <Select
              items={items}
              value={span}
              onValueChange={(value) => {
                if (value !== null) setSpan(value);
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Report time`}>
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
          <Button size="sm" variant="outline" onClick={report.refresh}>
            <T>Refresh</T>
          </Button>
        </div>
      </div>
      {report.error === null ? null : <p className="text-destructive text-sm">{report.error}</p>}
      {data === null ? (
        report.error === null ? (
          <p className="text-muted-foreground text-sm">
            <T>Putting the report together…</T>
          </p>
        ) : null
      ) : data.chats.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          <T>No AI worked in this time.</T>
        </p>
      ) : (
        <>
          <ul className="divide-y border-y">
            {data.chats.map((chat) => (
              <li key={chat.threadId} className="grid gap-1.5 py-4 text-sm">
                <div className="flex items-baseline gap-3">
                  <StateWord state={chat.state} />
                  <ChatLink
                    environmentId={environmentId}
                    threadId={chat.needsThreadId ?? chat.threadId}
                  >
                    <span className="truncate font-medium text-base">{chat.title}</span>
                  </ChatLink>
                  <ChecksNote checks={chat.checks} />
                  <span className="ms-auto shrink-0 text-muted-foreground tabular-nums">
                    {gt`${{ files: chat.filesChanged }} files changed, ${{ tokens: formatTokens(chat.tokens) }} tokens`}
                  </span>
                </div>
                {chat.summary === "" ? null : (
                  <p className="line-clamp-3 max-w-prose text-muted-foreground">
                    {markdownPlainText(chat.summary)}
                  </p>
                )}
              </li>
            ))}
          </ul>
          <div className="grid gap-2">
            <h2 className="font-medium text-base">
              {gt`${{ total: formatTokens(total) }} tokens used`}
            </h2>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>
                    <T>AI</T>
                  </TableHead>
                  <TableHead>
                    <T>Tokens</T>
                  </TableHead>
                  <TableHead>
                    <T context="how many times an AI was given work">Turns</T>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.agents.map((agent) => (
                  <TableRow key={`${agent.instanceId}/${agent.model}`}>
                    <TableCell>{teamMemberName(agents, agent.instanceId, agent.model)}</TableCell>
                    <TableCell>{formatTokens(agent.tokens)}</TableCell>
                    <TableCell>{agent.turns}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </>
      )}
    </>
  );
}
