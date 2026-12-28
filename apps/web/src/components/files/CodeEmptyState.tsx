import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";

import { Kbd } from "~/components/ui/kbd";
import { isMacPlatform } from "~/lib/utils";

import { OpenWorkFolder } from "./OpenWorkFolder";

/** Lines of a made-up function: indent and word widths, in characters. */
const LINES: ReadonlyArray<{
  readonly indent: number;
  readonly words: ReadonlyArray<readonly [width: number, tone: Tone]>;
}> = [
  {
    indent: 0,
    words: [
      [6, "keyword"],
      [9, "name"],
      [12, "plain"],
    ],
  },
  {
    indent: 2,
    words: [
      [5, "keyword"],
      [7, "plain"],
      [10, "string"],
    ],
  },
  {
    indent: 2,
    words: [
      [3, "keyword"],
      [14, "plain"],
    ],
  },
  {
    indent: 4,
    words: [
      [8, "name"],
      [6, "string"],
      [4, "plain"],
    ],
  },
  { indent: 4, words: [[16, "plain"]] },
  {
    indent: 2,
    words: [
      [6, "keyword"],
      [5, "name"],
    ],
  },
  { indent: 0, words: [[1, "plain"]] },
];
type Tone = "keyword" | "name" | "string" | "plain";
const TONE_CLASS: Record<Tone, string> = {
  keyword: "bg-primary/70",
  name: "bg-warning/60",
  string: "bg-success/60",
  plain: "bg-muted-foreground/25",
};

/** Shown beside the file tree while no file is open: code that writes itself once, and what to do. */
export function CodeEmptyState({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const mod = isMacPlatform(navigator.platform) ? "⌘" : "Ctrl";
  return (
    <div className="flex min-w-0 flex-1 flex-col items-start justify-center gap-8 overflow-hidden bg-code px-12">
      <OpenWorkFolder threadRef={threadRef} />
      <div aria-hidden="true" className="flex flex-col gap-2.5">
        {LINES.map((line, index) => (
          <div
            // oxlint-disable-next-line react/no-array-index-key -- a fixed drawing that never reorders
            key={index}
            className="flex gap-2"
            style={{ paddingInlineStart: `${line.indent}ch` }}
          >
            {line.words.map(([width, tone], word) => {
              const order = LINES.slice(0, index).flatMap((above) => above.words).length + word;
              return (
                <span
                  key={order}
                  className={`code-ghost-word h-2 rounded-full ${TONE_CLASS[tone]}`}
                  style={{ width: `${width}ch`, animationDelay: `${order * 45}ms` }}
                />
              );
            })}
          </div>
        ))}
      </div>
      <div className="flex flex-col gap-4">
        <p className="text-lg font-medium text-pretty">
          <T>Pick a file on the left to start coding.</T>
        </p>
        <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-2 text-sm text-muted-foreground">
          <dt>
            <Kbd>{`${mod}+K`}</Kbd>
          </dt>
          <dd>{gt`Ask an AI to change the lines you are on`}</dd>
          <dt>
            <Kbd>{`${mod}+Enter`}</Kbd>
          </dt>
          <dd>{gt`Accept its answer`}</dd>
          <dt>
            <Kbd>{`${mod}+J`}</Kbd>
          </dt>
          <dd>{gt`Open the terminal under the code`}</dd>
          <dt>
            <Kbd>{gt`Right-click`}</Kbd>
          </dt>
          <dd>{gt`Lock a file so no AI can touch it`}</dd>
        </dl>
      </div>
    </div>
  );
}
