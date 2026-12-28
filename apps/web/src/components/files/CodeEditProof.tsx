import { T, useGT } from "gt-react";
import {
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  FlaskConicalIcon,
  PencilIcon,
  SquareIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";

import type { EditProof, useEditProof } from "./useEditProof";

/** Runs the project's tests on the answer before it is accepted, and says how that went. */
export function CodeEditProof({
  prove,
  proof,
  onRun,
  onFix,
}: {
  readonly prove: ReturnType<typeof useEditProof>;
  /** Null when the last run was about another version of the answer. */
  readonly proof: EditProof | null;
  /** False when there is no command to run yet. */
  readonly onRun: () => Promise<boolean>;
  readonly onFix: (output: string) => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState<string | null>(null);
  const run = async () => {
    if (!(await onRun())) setDraft("");
  };

  if (draft !== null)
    return (
      <form
        className="flex shrink-0 flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (draft.trim() === "") return;
          prove.setCommand(draft.trim());
          setDraft(null);
        }}
      >
        <div className="min-w-40 flex-1">
          <Input
            autoFocus
            dir="ltr"
            size="sm"
            value={draft}
            spellCheck={false}
            autoComplete="off"
            aria-label={gt`Test command`}
            placeholder={gt`The command that tests this project, like npm test`}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              event.stopPropagation();
              setDraft(null);
            }}
          />
        </div>
        <Button type="submit" size="xs" variant="outline" disabled={draft.trim() === ""}>
          <T>Save command</T>
        </Button>
      </form>
    );

  const passed = proof?.status === "done" && proof.result.status === "passed";
  const failed = proof?.status === "done" && !passed ? proof.result : null;
  return (
    <Collapsible className="min-h-0 shrink-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs" aria-live="polite">
        {proof === null ? (
          <>
            <Button type="button" size="xs" variant="outline" onClick={() => void run()}>
              <FlaskConicalIcon aria-hidden="true" />
              <T>Test it first</T>
            </Button>
            <span className="min-w-0 truncate text-muted-foreground">
              {prove.command === ""
                ? gt`Runs your tests with this edit in place, then puts the file back.`
                : null}
              <code className="font-mono" dir="ltr">
                {prove.command}
              </code>
            </span>
          </>
        ) : proof.status === "running" ? (
          <>
            <Spinner className="size-3.5" />
            <span className="min-w-0 truncate">
              <T>Testing with</T>{" "}
              <code className="font-mono" dir="ltr">
                {proof.command}
              </code>
            </span>
            <Button type="button" size="xs" variant="ghost" onClick={prove.stop}>
              <SquareIcon aria-hidden="true" />
              <T>Stop test</T>
            </Button>
          </>
        ) : proof.status === "error" ? (
          <span className="flex min-w-0 items-center gap-1.5 text-destructive-foreground">
            <TriangleAlertIcon className="size-3.5 shrink-0" aria-hidden="true" />
            {proof.message}
          </span>
        ) : passed ? (
          <span className="code-edit-stamp flex items-center gap-1.5 font-medium text-success-foreground">
            <CheckIcon className="size-3.5 shrink-0" aria-hidden="true" />
            {gt`Tests pass with this edit (${{ seconds: proof.result.seconds }}s)`}
          </span>
        ) : failed ? (
          <span
            className={
              failed.failedBefore
                ? "flex min-w-0 items-center gap-1.5 text-warning-foreground"
                : "flex min-w-0 items-center gap-1.5 font-medium text-destructive-foreground"
            }
          >
            {failed.failedBefore ? (
              <TriangleAlertIcon className="size-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <XIcon className="size-3.5 shrink-0" aria-hidden="true" />
            )}
            {failed.status === "timed-out"
              ? gt`The tests did not finish in 5 minutes`
              : failed.failedBefore
                ? gt`The tests fail with this edit, but they failed before it too`
                : gt`The tests fail because of this edit`}
          </span>
        ) : null}
        {proof !== null && proof.status !== "running" ? (
          <>
            {failed && !failed.failedBefore && failed.status === "failed" ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => onFix(failed.output)}
              >
                <BotIcon aria-hidden="true" />
                <T>Fix with AI</T>
              </Button>
            ) : null}
            <Button type="button" size="xs" variant="ghost" onClick={() => void run()}>
              <T>Test again</T>
            </Button>
            {proof.status === "done" && proof.result.output !== "" ? (
              <CollapsibleTrigger render={<Button type="button" size="xs" variant="ghost-muted" />}>
                <T>Output</T>
                <ChevronDownIcon aria-hidden="true" />
              </CollapsibleTrigger>
            ) : null}
          </>
        ) : null}
        {proof?.status !== "running" && prove.command !== "" ? (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Change the test command`}
            onClick={() => setDraft(prove.command)}
          >
            <PencilIcon aria-hidden="true" />
          </Button>
        ) : null}
      </div>
      {proof?.status === "done" ? (
        <CollapsiblePanel>
          <pre
            dir="ltr"
            className="mt-1 max-h-40 overflow-auto rounded-md bg-muted/50 p-2 font-mono text-2xs whitespace-pre-wrap"
          >
            {proof.result.output}
          </pre>
        </CollapsiblePanel>
      ) : null}
    </Collapsible>
  );
}
