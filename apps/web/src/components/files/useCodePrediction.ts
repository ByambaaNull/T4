import type { EditPredictContext, EditPredictRequest } from "@pierre/diffs/edit";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { CODE_EDIT_CONTEXT_MAX_LENGTH } from "@t3tools/contracts/codeEdit";
import { createModelSelection } from "@t3tools/shared/model";
import { useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";

import type { CodeModel } from "./codeEditModels";

// Secrets must not leave the computer because somebody paused typing in them.
const NEVER_PREDICTED = [
  "**/.env",
  "**/.env.*",
  "**/*.pem",
  "**/*.key",
  "**/*secret*",
  "**/*credential*",
];

/** The editor's autocomplete, answered by `model`. The object stays the same between renders. */
export function useCodePrediction(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
  model: CodeModel | null,
) {
  const generate = useAtomCommand(projectEnvironment.generateCodeEdit, {
    reportFailure: false,
    reportDefect: false,
  });
  const predict = useStableCallback(
    async (request: EditPredictRequest, { signal }: EditPredictContext) => {
      const cursor = request.cursorOffsetInExcerpt;
      const before = request.excerptText.slice(0, cursor);
      const lines = before.split(/\r\n|\r|\n/);
      const line = request.excerptStartLine + lines.length - 1;
      const character = lines.at(-1)?.length ?? 0;
      const position = { line, character };
      if (model === null || before.trim() === "") return { edits: [], newCursor: position };
      const result = await generate(
        {
          environmentId,
          input: {
            kind: "complete",
            projectId,
            path: request.path,
            before: before.slice(-CODE_EDIT_CONTEXT_MAX_LENGTH),
            selection: "",
            after: request.excerptText.slice(cursor, cursor + CODE_EDIT_CONTEXT_MAX_LENGTH),
            instruction: "",
            modelSelection: createModelSelection(model.instanceId, model.model),
          },
        },
        { signal },
      );
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      const newText = result.value.replacement.replace(/\r\n|\r|\n/g, request.eol);
      const added = newText.split(request.eol);
      return {
        edits: newText === "" ? [] : [{ range: { start: position, end: position }, newText }],
        newCursor: {
          line: line + added.length - 1,
          character: (added.length === 1 ? character : 0) + (added.at(-1)?.length ?? 0),
        },
      };
    },
  );
  // The editor drops its suggestion and edit history whenever this object changes.
  const [prediction] = useState(() => ({ provider: { predict }, exclude: NEVER_PREDICTED }));
  return prediction;
}
