import type { FileDiffMetadata } from "@pierre/diffs";
import type { Editor, EditorSelection } from "@pierre/diffs/edit";
import {
  CODE_EDIT_CONTEXT_MAX_LENGTH,
  CODE_EDIT_SELECTION_MAX_LENGTH,
} from "@t3tools/contracts/codeEdit";

export interface CodeEditTarget {
  /** 1-based, inclusive. */
  readonly startLine: number;
  readonly endLine: number;
  readonly start: number;
  readonly text: string;
  readonly before: string;
  readonly after: string;
}

/** Whole lines under the selection, or the caret's line, as one block a model can replace. */
export function resolveCodeEditTarget(
  contents: string,
  selections: ReadonlyArray<Pick<EditorSelection, "start" | "end">>,
): CodeEditTarget | "too-long" | null {
  if (selections.length === 0) return null;
  const points = selections.flatMap((selection) => [selection.start, selection.end]);
  const lineStarts = [0];
  for (let index = contents.indexOf("\n"); index >= 0; index = contents.indexOf("\n", index + 1)) {
    lineStarts.push(index + 1);
  }
  const lastLine = lineStarts.length - 1;
  const first = Math.min(lastLine, ...points.map((point) => point.line));
  const furthest = Math.max(...points.map((point) => point.line));
  // A selection that ends before a line's first character does not include that line.
  const endsAtLineStart =
    furthest > first && points.every((point) => point.line < furthest || point.character === 0);
  const last = Math.min(lastLine, endsAtLineStart ? furthest - 1 : furthest);
  const start = lineStarts[first] ?? 0;
  const lineEnd = last < lastLine ? (lineStarts[last + 1] ?? contents.length) : contents.length;
  const text = contents.slice(start, lineEnd).replace(/\r?\n$/, "");
  if (text.length > CODE_EDIT_SELECTION_MAX_LENGTH) return "too-long";
  return {
    startLine: first + 1,
    endLine: last + 1,
    start,
    text,
    before: contents.slice(Math.max(0, start - CODE_EDIT_CONTEXT_MAX_LENGTH), start),
    after: contents.slice(start + text.length, start + text.length + CODE_EDIT_CONTEXT_MAX_LENGTH),
  };
}

/** Where the target's text is now: in place, or moved whole by edits above it. */
export function locateCodeEditTarget(
  contents: string,
  target: Pick<CodeEditTarget, "start" | "text">,
): number | null {
  const isWholeLinesAt = (start: number) => {
    const end = start + target.text.length;
    return (
      contents.startsWith(target.text, start) &&
      (start === 0 || contents[start - 1] === "\n") &&
      (end === contents.length || /[\r\n]/.test(contents[end] ?? ""))
    );
  };
  if (isWholeLinesAt(target.start)) return target.start;
  if (target.text.trim() === "") return null;
  let found: number | null = null;
  for (
    let start = contents.indexOf(target.text);
    start >= 0;
    start = contents.indexOf(target.text, start + 1)
  ) {
    if (!isWholeLinesAt(start)) continue;
    if (found !== null) return null;
    found = start;
  }
  return found;
}

function positionAt(contents: string, offset: number) {
  const before = contents.slice(0, offset);
  const lineStart = before.lastIndexOf("\n") + 1;
  return { line: before.split("\n").length - 1, character: offset - lineStart };
}

/** The 1-based line the edit went in at, or null when its lines changed meanwhile and nothing was replaced. */
export function applyCodeEdit<Annotation>(
  editor: Editor<"file", Annotation, undefined>,
  target: CodeEditTarget,
  replacement: string,
): number | null {
  const contents = editor.getText();
  const start = locateCodeEditTarget(contents, target);
  if (start === null) return null;
  const lineEnding = contents.includes("\r\n") ? "\r\n" : "\n";
  editor.applyEdits([
    {
      range: {
        start: positionAt(contents, start),
        end: positionAt(contents, start + target.text.length),
      },
      newText: replacement.replace(/\r\n|\r|\n/g, lineEnding),
    },
  ]);
  return positionAt(contents, start).line + 1;
}

/** One run of changed lines in an answer, as 0-based line indexes. */
export interface CodeEditChange {
  readonly deletionLineIndex: number;
  readonly deletions: number;
  readonly additionLineIndex: number;
  readonly additions: number;
}

export const codeEditChanges = (
  diff: Pick<FileDiffMetadata, "hunks">,
): ReadonlyArray<CodeEditChange> =>
  diff.hunks.flatMap((hunk) => hunk.hunkContent.filter((content) => content.type === "change"));

/** The answer with the dropped changes left as they were. */
export function composeCodeEdit(
  before: string,
  after: string,
  changes: ReadonlyArray<CodeEditChange>,
  dropped: ReadonlySet<number>,
): string {
  if (dropped.size === 0) return after;
  const beforeLines = before.split("\n");
  const afterLines = after === "" ? [] : after.split("\n");
  const lines: Array<string> = [];
  let copied = 0;
  changes.forEach((change, index) => {
    lines.push(...beforeLines.slice(copied, change.deletionLineIndex));
    copied = change.deletionLineIndex + change.deletions;
    lines.push(
      ...(dropped.has(index)
        ? beforeLines.slice(change.deletionLineIndex, copied)
        : afterLines.slice(change.additionLineIndex, change.additionLineIndex + change.additions)),
    );
  });
  lines.push(...beforeLines.slice(copied));
  return lines.join("\n");
}

/** The whole file with the edit in place, or null when the lines changed meanwhile. */
export function previewCodeEdit(
  contents: string,
  target: CodeEditTarget,
  replacement: string,
): string | null {
  const start = locateCodeEditTarget(contents, target);
  if (start === null) return null;
  const lineEnding = contents.includes("\r\n") ? "\r\n" : "\n";
  return (
    contents.slice(0, start) +
    replacement.replace(/\r\n|\r|\n/g, lineEnding) +
    contents.slice(start + target.text.length)
  );
}
