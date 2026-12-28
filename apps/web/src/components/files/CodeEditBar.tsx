import { parseDiffFromFile } from "@pierre/diffs";
import { FileDiff } from "@pierre/diffs/react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { CODE_EDIT_INSTRUCTION_MAX_LENGTH, type CodeEditUsage } from "@t3tools/contracts/codeEdit";
import { createModelSelection } from "@t3tools/shared/model";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon, BotIcon, SquareIcon, TriangleAlertIcon, Undo2Icon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ComposerLiveEdge } from "~/components/chat/ComposerLiveEdge";
import { ProviderModelPicker } from "~/components/chat/ProviderModelPicker";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";
import { toastManager } from "~/components/ui/toast";
import { useDiffThemeName } from "~/lib/diffRendering";
import { isMacPlatform } from "~/lib/utils";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";

import { codeEditChanges, type CodeEditTarget, composeCodeEdit } from "./codeEdit";
import { CodeEditProof } from "./CodeEditProof";
import { CodeEditUsageLabel } from "./CodeEditUsageLabel";
import { useEditProof } from "./useEditProof";
import {
  type CodeModel,
  type CodeModels,
  sameCodeModel,
  useCodeEditSelection,
} from "./codeEditModels";

type CodeEditRun = {
  readonly model: CodeModel;
  readonly label: string;
} & (
  | { readonly status: "running" }
  | {
      readonly status: "done";
      readonly replacement: string;
      readonly seconds: number;
      readonly reason: string | null;
      readonly usage: CodeEditUsage | null;
    }
  | { readonly status: "failed"; readonly message: string }
);

const NO_CHANGES: ReadonlySet<number> = new Set();
const FIX_OUTPUT_LENGTH = 4000;

const startStopwatch = () => {
  const startedAt = performance.now();
  return () => Math.max(1, Math.round((performance.now() - startedAt) / 1000));
};

/** Asks one or several AIs to rewrite the target, then shows each answer to accept or drop. */
export function CodeEditBar({
  environmentId,
  projectId,
  relativePath,
  resolvedTheme,
  target,
  models,
  initialInstruction = "",
  cwd,
  previewFile,
  onAccept,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly relativePath: string;
  readonly resolvedTheme: "light" | "dark";
  readonly target: CodeEditTarget;
  readonly models: CodeModels;
  readonly initialInstruction?: string;
  readonly cwd: string;
  /** The file now and with the edit in place; null when the lines changed meanwhile. */
  readonly previewFile: (
    replacement: string,
  ) => { readonly before: string; readonly after: string } | null;
  /** Changed lines count from 0 inside the answer. False when the lines changed meanwhile and nothing was replaced. */
  readonly onAccept: (replacement: string, changedLines: ReadonlyArray<number>) => boolean;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const theme = useDiffThemeName(resolvedTheme);
  const generate = useAtomCommand(projectEnvironment.generateCodeEdit, { reportFailure: false });
  const { selected, setSelected } = useCodeEditSelection(models);
  const [instruction, setInstruction] = useState(initialInstruction);
  const [runs, setRuns] = useState<ReadonlyArray<CodeEditRun>>([]);
  const [shown, setShown] = useState<CodeModel | null>(null);
  const [drops, setDrops] = useState<{
    readonly answer: string;
    readonly changes: ReadonlySet<number>;
  } | null>(null);
  const prove = useEditProof({ environmentId, projectId, cwd, relativePath });
  const controllerRef = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops the AIs still answering when the bar unmounts, so they spend nothing more
  useEffect(() => () => controllerRef.current?.abort(), []);

  const active =
    runs.find((run) => shown !== null && sameCodeModel(run.model, shown)) ??
    runs.find((run) => run.status === "done") ??
    runs[0];
  const running = runs.some((run) => run.status === "running");
  const fullAnswer = active?.status === "done" ? active.replacement.replace(/\r\n?/g, "\n") : null;
  const original = target.text.replace(/\r\n?/g, "\n");
  const diff =
    fullAnswer !== null && fullAnswer !== original
      ? parseDiffFromFile(
          { name: relativePath, contents: `${original}\n` },
          { name: relativePath, contents: fullAnswer === "" ? "" : `${fullAnswer}\n` },
        )
      : null;
  const changes = diff ? codeEditChanges(diff) : [];
  const dropped = drops !== null && drops.answer === fullAnswer ? drops.changes : NO_CHANGES;
  const answer =
    fullAnswer === null ? null : composeCodeEdit(original, fullAnswer, changes, dropped);
  const keptCount = changes.length - dropped.size;
  const proof = prove.proof?.answer === answer ? prove.proof : null;
  const proving = prove.proof?.status === "running";
  const primary = selected[0];

  const submit = (request: string) => {
    const trimmed = request.trim();
    if (!trimmed || running || proving || selected.length === 0) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    // Asking again builds on the answer on screen.
    const base = answer ?? target.text;
    setShown(null);
    setInstruction("");
    setRuns(
      selected.map((model) => ({
        model,
        label: models.labelOf(model),
        status: "running" as const,
      })),
    );
    for (const model of selected) {
      const elapsedSeconds = startStopwatch();
      void generate(
        {
          environmentId,
          input: {
            kind: "edit",
            projectId,
            path: relativePath,
            before: target.before,
            selection: base,
            after: target.after,
            instruction: trimmed,
            modelSelection: createModelSelection(model.instanceId, model.model),
          },
        },
        { signal: controller.signal },
      ).then((result) => {
        if (controller.signal.aborted) return;
        const label = models.labelOf(model);
        let settled: CodeEditRun;
        if (result._tag === "Success") {
          const seconds = elapsedSeconds();
          const { replacement, reason = null, usage = null } = result.value;
          settled = { model, label, status: "done", replacement, seconds, reason, usage };
        } else {
          const error = squashAtomCommandFailure(result);
          settled = {
            model,
            label,
            status: "failed",
            message: isAtomCommandInterrupted(result)
              ? gt`The connection dropped. Try again.`
              : (errorDisplayMessage(error, messages) ?? gt`This AI could not make the edit.`),
          };
        }
        setRuns((current) =>
          current.map((run) => (sameCodeModel(run.model, model) ? settled : run)),
        );
      });
    }
  };

  const stop = () => {
    controllerRef.current?.abort();
    setRuns((current) => current.filter((run) => run.status !== "running"));
  };

  const accept = () => {
    if (answer === null || proving || keptCount === 0) return;
    const written = codeEditChanges(
      parseDiffFromFile(
        { name: relativePath, contents: `${original}\n` },
        { name: relativePath, contents: `${answer}\n` },
      ),
    ).flatMap((change) =>
      Array.from({ length: change.additions }, (_, offset) => change.additionLineIndex + offset),
    );
    if (onAccept(answer, written)) {
      onClose();
      return;
    }
    reportMovedLines();
  };

  const reportMovedLines = () =>
    toastManager.add({
      type: "error",
      title: gt`These lines changed`,
      description: gt`Select them again and ask for the edit once more.`,
    });

  const test = async () => {
    if (answer === null) return true;
    const file = previewFile(answer);
    if (file !== null) return prove.run(answer, file);
    reportMovedLines();
    return true;
  };

  const toggleChange = (index: number) => {
    if (fullAnswer === null) return;
    const next = new Set(dropped);
    if (!next.delete(index)) next.add(index);
    setDrops({ answer: fullAnswer, changes: next });
  };
  const droppedCss = changes
    .flatMap((change, index) =>
      dropped.has(index)
        ? [
            ...Array.from(
              { length: change.deletions },
              (_, offset) =>
                `[data-line-type="change-deletion"][data-line="${change.deletionLineIndex + offset + 1}"]`,
            ),
            ...Array.from(
              { length: change.additions },
              (_, offset) =>
                `[data-line-type="change-addition"][data-line="${change.additionLineIndex + offset + 1}"]`,
            ),
          ]
        : [],
    )
    .join(",");
  const suggestions = [gt`Fix the bugs`, gt`Make it faster`, gt`Make it simpler`, gt`Add comments`];
  const acceptKeys = isMacPlatform(navigator.platform) ? "⌘↵" : "Ctrl+Enter";

  return (
    <section
      aria-label={gt`Edit with AI`}
      className="code-edit-bar relative m-2 flex max-h-[70%] min-h-0 shrink-0 flex-col gap-2 rounded-xl border border-border bg-popover p-2 text-popover-foreground shadow-lg"
      data-code-edit-bar
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && answer !== null) {
          event.preventDefault();
          accept();
        }
      }}
    >
      {running || proving ? (
        <ComposerLiveEdge
          entry={
            running
              ? models.instanceEntries.find(
                  (entry) => entry.instanceId === (active?.model ?? primary)?.instanceId,
                )
              : undefined
          }
        />
      ) : null}
      {runs.length > 0 ? (
        <div className="flex min-h-0 flex-col gap-2">
          <div className="flex shrink-0 flex-wrap items-center gap-1" role="tablist">
            {runs.map((run) => (
              <Button
                key={`${run.model.instanceId}:${run.model.model}`}
                type="button"
                size="xs"
                variant={run === active ? "secondary" : "ghost"}
                role="tab"
                aria-selected={run === active}
                onClick={() => setShown(run.model)}
              >
                {run.status === "running" ? (
                  <Spinner className="size-3" />
                ) : run.status === "done" ? (
                  <CheckIcon aria-hidden="true" />
                ) : (
                  <TriangleAlertIcon aria-hidden="true" />
                )}
                {run.status === "done"
                  ? gt`${{ name: run.label }} in ${{ seconds: run.seconds }}s`
                  : run.label}
              </Button>
            ))}
          </div>
          {active?.status === "done" && (active.reason !== null || active.usage !== null) ? (
            <div className="flex shrink-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 px-1">
              <p className="min-w-0 flex-[1_1_16rem] text-sm text-pretty" dir="auto">
                {active.reason}
              </p>
              {active.usage ? <CodeEditUsageLabel usage={active.usage} /> : null}
            </div>
          ) : null}
          <div
            className="min-h-0 overflow-auto rounded-md border border-border/60"
            aria-live="polite"
          >
            {active?.status === "running" ? (
              <p className="px-3 py-2 text-xs text-muted-foreground">
                <T>Writing the edit…</T>
              </p>
            ) : active?.status === "failed" ? (
              <p className="px-3 py-2 text-xs text-destructive">{active.message}</p>
            ) : diff ? (
              <FileDiff<number>
                fileDiff={diff}
                lineAnnotations={
                  changes.length > 1
                    ? changes.map((change, index) => ({
                        side:
                          change.additions > 0 ? ("additions" as const) : ("deletions" as const),
                        lineNumber:
                          change.additions > 0
                            ? change.additionLineIndex + change.additions
                            : change.deletionLineIndex + change.deletions,
                        metadata: index,
                      }))
                    : []
                }
                renderAnnotation={({ metadata: index }) => (
                  <div className="flex items-center gap-1 px-2 py-1">
                    <Button
                      type="button"
                      size="xs"
                      variant={dropped.has(index) ? "outline" : "ghost-muted"}
                      disabled={proving}
                      onClick={() => toggleChange(index)}
                    >
                      {dropped.has(index) ? (
                        <Undo2Icon aria-hidden="true" />
                      ) : (
                        <XIcon aria-hidden="true" />
                      )}
                      {dropped.has(index)
                        ? gt`Put change ${{ number: index + 1 }} back`
                        : gt`Drop change ${{ number: index + 1 }}`}
                    </Button>
                  </div>
                )}
                options={{
                  unsafeCSS: droppedCss === "" ? "" : `:is(${droppedCss}) { opacity: 0.35 }`,
                  theme,
                  themeType: resolvedTheme,
                  diffStyle: "unified",
                  overflow: "wrap",
                  disableFileHeader: true,
                  disableLineNumbers: true,
                }}
              />
            ) : (
              <p className="px-3 py-2 text-xs text-muted-foreground">
                <T>This AI thinks the code needs no change.</T>
              </p>
            )}
          </div>
        </div>
      ) : null}
      {diff && prove.allowed && keptCount > 0 ? (
        <CodeEditProof
          prove={prove}
          proof={proof}
          onRun={test}
          onFix={(output) =>
            submit(
              gt`The tests fail with this change. Fix it. The end of the test output:` +
                `\n${output.slice(-FIX_OUTPUT_LENGTH)}`,
            )
          }
        />
      ) : null}
      <div className="flex shrink-0 items-start gap-2">
        <Textarea
          autoFocus
          size="sm"
          rows={1}
          maxLength={CODE_EDIT_INSTRUCTION_MAX_LENGTH}
          value={instruction}
          aria-label={gt`What to change`}
          placeholder={
            answer !== null
              ? gt`Ask for another change to this answer`
              : target.text.trim() === ""
                ? gt`Say what code to write here`
                : gt`Say what to change`
          }
          onChange={(event) => setInstruction(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key !== "Enter" ||
              event.shiftKey ||
              event.ctrlKey ||
              event.metaKey ||
              event.nativeEvent.isComposing
            )
              return;
            event.preventDefault();
            submit(instruction);
          }}
        />
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={gt`Close AI edit`}
          onClick={onClose}
        >
          <XIcon aria-hidden="true" />
        </Button>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1">
        {primary ? (
          <ProviderModelPicker
            environmentId={environmentId}
            activeInstanceId={primary.instanceId}
            model={primary.model}
            lockedProvider={null}
            instanceEntries={models.instanceEntries}
            modelOptionsByInstance={models.modelOptionsByInstance}
            disabled={running}
            {...(selected.length > 1 ? { selectedModels: selected } : {})}
            onToggleModel={(instanceId, model) => {
              const toggled = { instanceId, model };
              const without = selected.filter((entry) => !sameCodeModel(entry, toggled));
              if (without.length === 0) return;
              setSelected(without.length < selected.length ? without : [...selected, toggled]);
            }}
            onInstanceModelChange={(instanceId, model) => setSelected([{ instanceId, model }])}
          />
        ) : (
          <span className="text-xs text-muted-foreground">
            <T>Turn on an AI in Settings to edit with it.</T>
          </span>
        )}
        <span className="px-1 text-xs text-muted-foreground tabular-nums">
          {target.startLine === target.endLine
            ? gt`Line ${{ line: target.startLine }}`
            : gt`Lines ${{ start: target.startLine }}–${{ end: target.endLine }}`}
        </span>
        <div className="ms-auto flex flex-wrap items-center gap-1">
          {runs.length === 0 && instruction === "" && target.text.trim() !== "" && primary
            ? suggestions.map((suggestion) => (
                <Button
                  key={suggestion}
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => submit(suggestion)}
                >
                  {suggestion}
                </Button>
              ))
            : null}
          {running ? (
            <Button type="button" size="xs" variant="outline" onClick={stop}>
              <SquareIcon aria-hidden="true" />
              <T>Stop</T>
            </Button>
          ) : (
            <Button
              type="button"
              size="xs"
              variant={answer === null ? "default" : "outline"}
              disabled={instruction.trim() === "" || !primary || proving}
              onClick={() => submit(instruction)}
            >
              <BotIcon aria-hidden="true" />
              {answer === null ? gt`Edit` : gt`Ask again`}
            </Button>
          )}
          {diff ? (
            <>
              <Button type="button" size="xs" variant="outline" onClick={onClose}>
                <T>Reject</T>
              </Button>
              <Button
                type="button"
                size="xs"
                disabled={proving || keptCount === 0}
                onClick={accept}
              >
                <CheckIcon aria-hidden="true" />
                {dropped.size > 0
                  ? gt`Accept ${{ kept: keptCount }} of ${{ total: changes.length }} (${{ keys: acceptKeys }})`
                  : gt`Accept (${{ keys: acceptKeys }})`}
              </Button>
            </>
          ) : null}
        </div>
      </div>
    </section>
  );
}
