import { describe, expect, it } from "vite-plus/test";

import { parseDiffFromFile } from "@pierre/diffs";

import {
  codeEditChanges,
  composeCodeEdit,
  locateCodeEditTarget,
  resolveCodeEditTarget,
} from "./codeEdit";

const at = (line: number, character: number) => ({ line, character });

describe("resolveCodeEditTarget", () => {
  it("takes whole lines and leaves out a line the selection only touches", () => {
    const contents = "one\r\ntwo\r\nthree\r\n";
    expect(resolveCodeEditTarget(contents, [{ start: at(0, 2), end: at(2, 0) }])).toMatchObject({
      startLine: 1,
      endLine: 2,
      start: 0,
      text: "one\r\ntwo",
      after: "\r\nthree\r\n",
    });
    expect(resolveCodeEditTarget(contents, [{ start: at(3, 0), end: at(3, 0) }])).toMatchObject({
      startLine: 4,
      text: "",
      start: contents.length,
    });
  });
});

describe("locateCodeEditTarget", () => {
  it("follows moved lines but never guesses between copies or changed text", () => {
    const target = { start: 0, text: "b();" };
    expect(locateCodeEditTarget("a();\nb();\n", target)).toBe(5);
    expect(locateCodeEditTarget("a();\nb();\nb();\n", target)).toBeNull();
    expect(locateCodeEditTarget("b();c();\n", target)).toBeNull();
    expect(locateCodeEditTarget("a();\n", target)).toBeNull();
    expect(locateCodeEditTarget("a();\n", { start: 0, text: "" })).toBeNull();
  });
});

describe("composeCodeEdit", () => {
  it("keeps chosen changes and leaves dropped ones as they were", () => {
    const before = "a\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk";
    const after = "a\nB\nc\nnew\nd\ne\nf\ng\nh\ni\nj";
    const changes = codeEditChanges(
      parseDiffFromFile(
        { name: "x.txt", contents: `${before}\n` },
        { name: "x.txt", contents: `${after}\n` },
      ),
    );
    expect(changes).toHaveLength(3);
    const compose = (...dropped: ReadonlyArray<number>) =>
      composeCodeEdit(before, after, changes, new Set(dropped));
    expect(compose()).toBe(after);
    expect(compose(0, 1, 2)).toBe(before);
    expect(compose(0)).toBe("a\nb\nc\nnew\nd\ne\nf\ng\nh\ni\nj");
    expect(compose(1, 2)).toBe("a\nB\nc\nd\ne\nf\ng\nh\ni\nj\nk");
  });
});
