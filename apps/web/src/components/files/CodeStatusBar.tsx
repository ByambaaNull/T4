import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { CodeProblem } from "@t3tools/contracts/codeCheck";
import { part, plural, T, useGT } from "gt-react";
import { BotIcon, CornerDownRightIcon, TextCursorInputIcon } from "lucide-react";
import { useState } from "react";

import { ProviderModelPicker } from "~/components/chat/ProviderModelPicker";
import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Switch } from "~/components/ui/switch";
import { Kbd } from "~/components/ui/kbd";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn, isMacPlatform } from "~/lib/utils";

import type { CodeModels, useCodeCompletion } from "./codeEditModels";
import type { useCodeCheck } from "./useCodeCheck";

/** The strip under an open file: the AI edit button and the autocomplete switch. */
export function CodeStatusBar({
  environmentId,
  models,
  completion,
  check,
  editDisabled,
  onEdit,
  onGoToDefinition,
  onOpenProblem,
}: {
  readonly environmentId: EnvironmentId;
  readonly models: CodeModels;
  readonly completion: ReturnType<typeof useCodeCompletion>;
  readonly check: Omit<ReturnType<typeof useCodeCheck>, "goToDefinition">;
  readonly editDisabled: boolean;
  readonly onEdit: () => void;
  readonly onGoToDefinition: () => void;
  readonly onOpenProblem: (problem: CodeProblem, fixWithAi: boolean) => void;
}) {
  const gt = useGT();
  const [checkOpen, setCheckOpen] = useState(false);
  const count = check.problems.length;
  const checkLabel = !check.enabled
    ? gt`Error checks off`
    : check.state.status === "checking"
      ? gt`Checking…`
      : check.state.status === "failed"
        ? gt`Error checks stopped`
        : count === 0
          ? gt`No problems`
          : gt`${plural({ count }, { one: part`${{ count }} problem`, other: part`${{ count }} problems` })}`;
  const completionLabel = completion.enabled ? gt`Autocomplete on` : gt`Autocomplete off`;
  const keys = isMacPlatform(navigator.platform) ? "⌘K" : "Ctrl+K";
  return (
    <div className="code-status-strip @container relative flex h-8 shrink-0 items-center gap-1 px-1.5">
      <Button type="button" size="xs" variant="ghost" disabled={editDisabled} onClick={onEdit}>
        <BotIcon aria-hidden="true" />
        <T>Edit with AI</T>
        <span className="hidden @xs:contents">
          <Kbd>{keys}</Kbd>
        </span>
      </Button>
      <div className="ms-auto flex min-w-0 items-center gap-0.5">
        {check.enabled ? (
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`Go to definition (F12)`}
                onClick={onGoToDefinition}
              />
            }
            label={gt`Go to definition (F12)`}
            side="top"
          >
            <CornerDownRightIcon aria-hidden="true" />
          </SharedTooltipTrigger>
        ) : null}
        {check.supported ? (
          <Popover open={checkOpen} onOpenChange={setCheckOpen}>
            <PopoverTrigger
              render={
                <Button type="button" size="xs" variant="ghost-muted" aria-label={checkLabel} />
              }
            >
              <span
                aria-hidden="true"
                className={cn(
                  "size-2 rounded-full transition-colors duration-300",
                  !check.enabled || check.state.status === "checking"
                    ? "bg-muted-foreground/50"
                    : check.state.status === "failed"
                      ? "bg-warning"
                      : count === 0
                        ? "bg-success"
                        : "bg-destructive",
                )}
              />
              <span className="hidden truncate @sm:inline">{checkLabel}</span>
              {check.enabled && count > 0 ? (
                <span className="tabular-nums @sm:hidden">{count}</span>
              ) : null}
            </PopoverTrigger>
            <PopoverPopup align="end" side="top" className="w-96">
              <div className="flex flex-col gap-3 text-sm">
                <label className="flex items-center justify-between gap-3 font-medium">
                  <T>Error checks</T>
                  <Switch checked={check.enabled} onCheckedChange={check.setEnabled} />
                </label>
                {check.enabled && check.state.status === "failed" ? (
                  <p role="alert" className="text-xs text-destructive">
                    {check.state.message}
                  </p>
                ) : check.problems.length > 0 ? (
                  <ul className="-mx-2 flex max-h-64 flex-col overflow-y-auto">
                    {check.problems.map((problem) => (
                      <li
                        key={`${problem.start.line}:${problem.start.character}:${problem.code}:${problem.message}`}
                        className="flex items-start gap-2 rounded-md px-2 py-1 hover:bg-accent"
                      >
                        <button
                          type="button"
                          className="min-w-0 flex-1 cursor-pointer text-left text-xs break-words"
                          onClick={() => {
                            setCheckOpen(false);
                            onOpenProblem(problem, false);
                          }}
                        >
                          <span className="text-muted-foreground tabular-nums">
                            {gt`Line ${{ line: problem.start.line + 1 }}`}
                          </span>{" "}
                          {problem.message}
                        </button>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={editDisabled}
                          onClick={() => {
                            setCheckOpen(false);
                            onOpenProblem(problem, true);
                          }}
                        >
                          <T>Fix with AI</T>
                        </Button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    <T>
                      Underlines mistakes as you type and lets you jump to where something is
                      defined. It runs the TypeScript installed in this project and uses extra
                      memory while a file is open.
                    </T>
                  </p>
                )}
              </div>
            </PopoverPopup>
          </Popover>
        ) : null}
        <Popover>
          <PopoverTrigger
            render={
              <Button
                type="button"
                size="xs"
                variant={completion.enabled ? "ghost" : "ghost-muted"}
                aria-label={completionLabel}
              />
            }
          >
            <TextCursorInputIcon aria-hidden="true" />
            <span className="hidden truncate @sm:inline">{completionLabel}</span>
          </PopoverTrigger>
          <PopoverPopup align="end" side="top" className="w-72">
            <div className="flex flex-col gap-3 text-sm">
              <label className="flex items-center justify-between gap-3 font-medium">
                <T>Autocomplete</T>
                <Switch
                  checked={completion.enabled}
                  disabled={completion.model === null}
                  onCheckedChange={completion.setEnabled}
                />
              </label>
              <p className="text-xs text-muted-foreground">
                <T>
                  Suggests code when you pause typing. Press Tab to take it or Escape to hide it.
                  Every pause uses some tokens, so pick a fast, cheap AI.
                </T>
              </p>
              {completion.model ? (
                <ProviderModelPicker
                  environmentId={environmentId}
                  activeInstanceId={completion.model.instanceId}
                  model={completion.model.model}
                  lockedProvider={null}
                  instanceEntries={models.instanceEntries}
                  modelOptionsByInstance={models.modelOptionsByInstance}
                  onInstanceModelChange={(instanceId, model) =>
                    completion.setModel({ instanceId, model })
                  }
                />
              ) : null}
            </div>
          </PopoverPopup>
        </Popover>
      </div>
    </div>
  );
}
