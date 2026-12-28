import { describe, expect, it } from "vite-plus/test";

import { isOverDock, resolveCodeWindowPlacement } from "./codeWindowPlacement.ts";

const laptop = { x: 0, y: 0, width: 1920, height: 1040 };
const second = { x: 1920, y: 0, width: 2560, height: 1400 };
const defaultSize = { width: 1080, height: 800 };

describe("resolveCodeWindowPlacement", () => {
  const place = (
    saved: { x: number; y: number; width: number; height: number } | null,
    workAreas = [laptop, second],
  ) =>
    resolveCodeWindowPlacement({
      saved: saved && { bounds: saved, isMaximized: false },
      workAreas,
      mainWorkArea: laptop,
      defaultSize,
    });

  it("fills the other screen unless the user already chose a place there", () => {
    expect(place(null)).toEqual({ bounds: second, isMaximized: true });
    expect(place({ x: 100, y: 100, width: 900, height: 700 }).bounds).toEqual(second);
    const chosen = { x: 2000, y: 50, width: 900, height: 700 };
    expect(place(chosen)).toEqual({ bounds: chosen, isMaximized: false });
  });

  it("stays reachable when only one screen is left", () => {
    expect(place({ x: 2000, y: 50, width: 900, height: 700 }, [laptop]).bounds).toEqual({
      x: 420,
      y: 120,
      ...defaultSize,
    });
    const chosen = { x: 100, y: 100, width: 900, height: 700 };
    expect(place(chosen, [laptop]).bounds).toEqual(chosen);
  });
});

describe("isOverDock", () => {
  it("takes a drop anywhere from another screen, but only on the title bar from the same one", () => {
    const middle = { x: 900, y: 500 };
    expect(isOverDock({ cursor: middle, mainBounds: laptop, cameFromMainDisplay: false })).toBe(
      true,
    );
    expect(isOverDock({ cursor: middle, mainBounds: laptop, cameFromMainDisplay: true })).toBe(
      false,
    );
    expect(
      isOverDock({ cursor: { x: 900, y: 10 }, mainBounds: laptop, cameFromMainDisplay: true }),
    ).toBe(true);
  });
});
