import { useAtomValue } from "@effect/atom-react";
import { teamMemberName } from "@t3tools/client-runtime/ai-team";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { type ChangeTeamMemoryInput, TEAM_NOTE_MAX_LENGTH } from "@t3tools/contracts/teamMemory";
import { T, useGT, useMessages } from "gt-react";
import { XIcon } from "lucide-react";
import { useState } from "react";

import type { ProviderInstanceEntry } from "../../providerInstances";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";

/** What the AIs on this project learned, and what the user wants every one of them to know. */
export function TeamMemoryView(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly agents: ReadonlyArray<ProviderInstanceEntry>;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, projectId } = props;
  const memory = useEnvironmentQuery(
    projectId === null
      ? null
      : serverEnvironment.teamMemory({ environmentId, input: { projectId } }),
    m,
  );
  const allowed = useAtomValue(serverEnvironment.changeTeamMemory.permissionAtom(environmentId));
  const change = useAtomCommand(serverEnvironment.changeTeamMemory, { reportFailure: false });
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const note = text.trim();

  if (projectId === null)
    return (
      <div className="text-muted-foreground text-sm">
        <T>Pick a project first. Each project has its own memory.</T>
      </div>
    );

  const save = async (wanted: ChangeTeamMemoryInput["change"]) => {
    setSaving(true);
    const result = await change({ environmentId, input: { projectId, change: wanted } });
    setSaving(false);
    if (result._tag === "Success") {
      memory.refresh();
      return true;
    }
    toastManager.add({
      type: "error",
      title: gt`Couldn't change the memory`,
      description: formatEnvironmentQueryError(result.cause, m),
    });
    return false;
  };
  const nameOf = (member: string) => {
    const slash = member.indexOf("/");
    return teamMemberName(props.agents, member.slice(0, slash), member.slice(slash + 1) || null);
  };

  return (
    <div className="grid gap-4">
      <div className="text-muted-foreground text-sm">
        <T>
          What your AIs learned about this project. Every new chat and helper gets these notes at
          the start, so they don't have to find it out again. Chats that are already running don't.
        </T>
      </div>
      {allowed && memory.error === null ? (
        <form
          className="flex gap-2"
          onSubmit={async (event) => {
            event.preventDefault();
            // The dialog sits inside the composer's React tree, whose own form would send the message.
            event.stopPropagation();
            if (note !== "" && (await save({ type: "add", text: note }))) setText("");
          }}
        >
          <Input
            size="sm"
            value={text}
            maxLength={TEAM_NOTE_MAX_LENGTH}
            aria-label={gt`New note`}
            placeholder={gt`Tell every AI something, like how to run the tests`}
            onChange={(event) => setText(event.target.value)}
          />
          <Button type="submit" variant="outline" size="sm" disabled={saving || note === ""}>
            <T context="Adds a note to the team memory">Add</T>
          </Button>
        </form>
      ) : null}
      {memory.error !== null ? (
        <div className="text-sm">{memory.error}</div>
      ) : memory.data === null ? (
        <div className="text-muted-foreground text-sm">
          <T>Loading…</T>
        </div>
      ) : memory.data.length === 0 ? (
        <div className="text-muted-foreground text-sm">
          <T>No notes yet. Helpers add them when they finish a task.</T>
        </div>
      ) : (
        <ul className="grid gap-3">
          {memory.data.toReversed().map((entry) => (
            <li key={entry.id} className="flex items-start justify-between gap-3">
              <div className="grid min-w-0 gap-1">
                <div className="text-sm text-pretty wrap-break-word">{entry.text}</div>
                <div className="flex flex-wrap items-center gap-2 text-muted-foreground text-xs">
                  <span>{entry.by === null ? gt`You` : nameOf(entry.by)}</span>
                  {entry.files.map((file) => (
                    <span key={file} className="font-mono break-all" dir="ltr">
                      {file}
                    </span>
                  ))}
                  {entry.outdated ? (
                    <Badge variant="outline" size="sm">
                      <T>File changed since</T>
                    </Badge>
                  ) : null}
                </div>
              </div>
              {allowed ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-micro"
                  disabled={saving}
                  aria-label={gt`Delete note: ${{ text: entry.text }}`}
                  onClick={() => void save({ type: "remove", id: entry.id })}
                >
                  <XIcon aria-hidden />
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
