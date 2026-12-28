import type { Editor, Marker } from "@pierre/diffs/edit";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  CODE_CHECK_CONTENTS_MAX_LENGTH,
  CodeCheckError,
  type CodeProblem,
} from "@t3tools/contracts/codeCheck";
import { useGT } from "gt-react";
import * as Schema from "effect/Schema";
import { useEffect, useRef, useState } from "react";

import { toastManager } from "~/components/ui/toast";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";

const CHECKED_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
const CHECK_DELAY_MS = 500;
const NO_PROBLEMS: ReadonlyArray<CodeProblem> = [];
const isCodeCheckError = Schema.is(CodeCheckError);

type CheckState =
  | { readonly status: "checking" | "ready"; readonly problems: ReadonlyArray<CodeProblem> }
  | { readonly status: "failed"; readonly message: string };

/** Underlines the open file's problems and finds definitions, with the project's TypeScript. */
export function useCodeCheck<Annotation>(input: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly relativePath: string;
  readonly contents: string;
  readonly editor: Editor<"file", Annotation, undefined> | null;
  readonly allowed: boolean;
}) {
  const { environmentId, cwd, relativePath, contents, editor } = input;
  const gt = useGT();
  const [on, setOn] = useLocalStorage("t3code.codeCheck", false, Schema.Boolean);
  const supported =
    input.allowed &&
    CHECKED_FILE.test(relativePath) &&
    contents.length <= CODE_CHECK_CONTENTS_MAX_LENGTH;
  const enabled = on && supported;
  const [state, setState] = useState<CheckState>({ status: "checking", problems: NO_PROBLEMS });
  const checkCode = useAtomCommand(projectEnvironment.checkCode, { reportFailure: false });
  const findDefinition = useAtomCommand(projectEnvironment.findDefinition, {
    reportFailure: false,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server to check the text after typing pauses, and stops when the text or file changes
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void checkCode(
        { environmentId, input: { cwd, relativePath, contents } },
        { signal: controller.signal },
      ).then((result) => {
        if (controller.signal.aborted) return;
        if (result._tag === "Success") {
          setState({ status: "ready", problems: result.value.problems });
        } else if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          setState({
            status: "failed",
            message: isCodeCheckError(error) ? error.detail : gt`The code check failed.`,
          });
        }
      });
    }, CHECK_DELAY_MS);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [checkCode, contents, cwd, enabled, environmentId, gt, relativePath]);

  const problems = enabled && state.status !== "failed" ? state.problems : NO_PROBLEMS;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the underlines live in the imperative editor
  useEffect(() => {
    if (!editor?.getEditState()?.document) return;
    editor.setMarkers(
      problems.map((problem): Marker => ({
        start: problem.start,
        end: problem.end,
        severity: problem.severity,
        message: problem.message,
        ...(problem.code === undefined ? {} : { source: `ts(${problem.code})` }),
      })),
    );
  }, [editor, problems]);

  const lookupRef = useRef<AbortController | null>(null);
  const goToDefinition = async (open: (path: string, line: number) => void) => {
    const caret = editor?.getViewState().selections?.at(-1)?.start;
    if (!enabled || !editor || !caret) return;
    lookupRef.current?.abort();
    const controller = new AbortController();
    lookupRef.current = controller;
    const result = await findDefinition(
      {
        environmentId,
        input: { cwd, relativePath, contents: editor.getText(), position: caret },
      },
      { signal: controller.signal },
    );
    if (controller.signal.aborted || isAtomCommandInterrupted(result)) return;
    if (result._tag === "Success" && result.value.definition) {
      const { path, start } = result.value.definition;
      open(path, start.line + 1);
      return;
    }
    const error = result._tag === "Failure" ? squashAtomCommandFailure(result) : null;
    toastManager.add({
      type: error ? "error" : "info",
      title: gt`No definition found`,
      ...(isCodeCheckError(error) ? { description: error.detail } : {}),
    });
  };

  return { supported, enabled, setEnabled: setOn, state, problems, goToDefinition };
}
