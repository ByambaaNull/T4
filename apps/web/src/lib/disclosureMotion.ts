const DURATION_MS = 280;
const EXIT_MS = 150;
const EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
/** Virtual lists place rows again once they measure them, a frame or two after the click. */
const SETTLE_FRAMES = 8;
const MAX_ANCESTORS = 14;
const MAX_TRACKED = 260;
const MAX_STAGGERED = 8;
/** These animate themselves, or are popups placed by their own positioner. */
const SELF_ANIMATED =
  '[data-slot="collapsible-panel"], [data-slot="animated-height"], [data-disclosure-ghost]';
const IGNORED_TRIGGER =
  '[aria-haspopup]:not([aria-haspopup="false"]), [role="combobox"], [data-slot="sidebar"] *';

interface Tracked {
  readonly element: HTMLElement;
  readonly rect: DOMRect;
  /** Position inside the parent, so a child never repeats its parent's movement. */
  readonly offsetTop: number;
}

interface Level {
  readonly parent: HTMLElement;
  readonly children: ReadonlyMap<HTMLElement, Tracked>;
}

interface Snapshot {
  readonly trigger: HTMLElement;
  readonly expanded: string | null;
  readonly chevron: string | null;
  readonly levels: ReadonlyArray<Level>;
}

const chevronTurns: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  right: { down: -90 },
  down: { right: 90, up: 180 },
  up: { down: 180 },
};

function chevronOf(trigger: HTMLElement) {
  const icon = trigger.querySelector<SVGElement>("svg[class*='lucide-chevron-']");
  const direction = icon?.getAttribute("class")?.match(/lucide-chevron-(right|down|up)(?!s)/)?.[1];
  return icon && direction ? { icon, direction } : null;
}

function isVisible(rect: DOMRect, viewportHeight: number) {
  return rect.height > 0 && rect.width > 0 && rect.bottom > 0 && rect.top < viewportHeight;
}

function isScroller(element: HTMLElement, view: Window) {
  const { overflowY } = view.getComputedStyle(element);
  return overflowY === "auto" || overflowY === "scroll";
}

function takeSnapshot(trigger: HTMLElement, view: Window): Snapshot {
  const levels: Level[] = [];
  let tracked = 0;
  let node = trigger;
  for (let depth = 0; depth < MAX_ANCESTORS && tracked < MAX_TRACKED; depth++) {
    const parent = node.parentElement;
    if (!parent || parent === view.document.body) break;
    const parentRect = parent.getBoundingClientRect();
    const children = new Map<HTMLElement, Tracked>();
    for (const child of parent.children) {
      if (!(child instanceof HTMLElement) || tracked >= MAX_TRACKED) continue;
      const rect = child.getBoundingClientRect();
      if (child !== node && !isVisible(rect, view.innerHeight)) continue;
      children.set(child, { element: child, rect, offsetTop: rect.top - parentRect.top });
      tracked++;
    }
    levels.push({ parent, children });
    if (isScroller(parent, view)) break;
    node = parent;
  }
  return {
    trigger,
    expanded: trigger.getAttribute("aria-expanded"),
    chevron: chevronOf(trigger)?.direction ?? null,
    levels,
  };
}

function animate(element: Element, frames: Keyframe[], duration: number, delay = 0) {
  return element.animate(frames, { duration, delay, easing: EASING, fill: "backwards" });
}

/** Lets a removed block fold away over the spot it left, since React has already taken it out. */
function fadeOutGhost(tracked: Tracked, parent: HTMLElement) {
  if (
    tracked.rect.height > 1200 ||
    !parent.isConnected ||
    tracked.element.querySelector("iframe, video, canvas, webview")
  ) {
    return;
  }
  const ghost = tracked.element.cloneNode(true) as HTMLElement;
  for (const labelled of ghost.querySelectorAll("[id]")) labelled.removeAttribute("id");
  ghost.removeAttribute("id");
  ghost.setAttribute("aria-hidden", "true");
  ghost.setAttribute("data-disclosure-ghost", "");
  ghost.inert = true;
  Object.assign(ghost.style, {
    position: "absolute",
    margin: "0",
    top: "0",
    left: "0",
    width: `${tracked.rect.width}px`,
    height: `${tracked.rect.height}px`,
    pointerEvents: "none",
  });
  parent.append(ghost);
  const placed = ghost.getBoundingClientRect();
  ghost.style.left = `${tracked.rect.left - placed.left}px`;
  ghost.style.top = `${tracked.rect.top - placed.top}px`;
  const leaving = animate(
    ghost,
    [
      { opacity: 1, clipPath: "inset(0 0 0 0)" },
      { opacity: 0, clipPath: "inset(0 0 100% 0)" },
    ],
    EXIT_MS,
  );
  const remove = () => ghost.remove();
  leaving.addEventListener("finish", remove);
  leaving.addEventListener("cancel", remove);
}

function hasSurface(element: HTMLElement, view: Window) {
  const style = view.getComputedStyle(element);
  return (
    style.boxShadow !== "none" ||
    style.borderTopWidth !== "0px" ||
    !/^(rgba\(0, 0, 0, 0\)|transparent)$/.test(style.backgroundColor)
  );
}

/** Moves everything the click displaced from where it was to where it is now. */
function createMotion(snapshot: Snapshot, view: Window) {
  const moving = new Map<HTMLElement, { animation: Animation; layoutTop: number }>();
  const revealed = new Set<HTMLElement>();
  const chain = new Set<HTMLElement>(snapshot.levels.map((level) => level.parent));
  const ghosted = new Set<HTMLElement>();

  /** Runs once per settling frame; a row placed again by its list turns from where it is shown. */
  return () => {
    // Every position is read before anything starts, so layout runs once.
    const starts: Array<() => void> = [];
    for (const { parent, children } of snapshot.levels) {
      if (!parent.isConnected) continue;
      const parentTop = parent.getBoundingClientRect().top;
      for (const child of parent.children) {
        if (!(child instanceof HTMLElement) || child.matches(SELF_ANIMATED)) continue;
        const rect = child.getBoundingClientRect();
        if (!isVisible(rect, view.innerHeight)) continue;
        const before = children.get(child);
        if (before === undefined) {
          if (revealed.has(child)) continue;
          const delay = Math.min(revealed.size, MAX_STAGGERED) * 16;
          revealed.add(child);
          starts.push(() =>
            animate(
              child,
              [
                { opacity: 0, translate: "0 -8px", clipPath: "inset(0 0 100% 0)" },
                { opacity: 1, translate: "0 0", clipPath: "inset(0 0 0 0)" },
              ],
              DURATION_MS,
              delay,
            ),
          );
          continue;
        }
        const current = moving.get(child);
        const shownTop = current ? rect.top - parentTop : before.offsetTop;
        const shift = current
          ? Number.parseFloat(view.getComputedStyle(child).translate.split(" ")[1] ?? "0")
          : 0;
        const layoutTop = rect.top - parentTop - shift;
        const distance = shownTop - layoutTop;
        const placedAgain = Math.abs(layoutTop - (current?.layoutTop ?? before.offsetTop)) > 0.5;
        if (placedAgain && Math.abs(distance) < view.innerHeight * 1.5) {
          starts.push(() => {
            current?.animation.cancel();
            const animation = animate(
              child,
              [{ translate: `0 ${distance}px` }, { translate: "0 0" }],
              DURATION_MS,
            );
            moving.set(child, { animation, layoutTop });
          });
        }
        const grown = rect.height - before.rect.height;
        if (grown > 2 && !revealed.has(child) && (!chain.has(child) || hasSurface(child, view))) {
          revealed.add(child);
          const { borderRadius } = view.getComputedStyle(child);
          starts.push(() =>
            animate(
              child,
              [
                { clipPath: `inset(0 0 ${grown}px 0 round ${borderRadius})` },
                { clipPath: `inset(0 0 0 0 round ${borderRadius})` },
              ],
              DURATION_MS,
            ),
          );
        }
      }
      for (const tracked of children.values()) {
        if (tracked.element.isConnected || ghosted.has(tracked.element)) continue;
        ghosted.add(tracked.element);
        starts.push(() => fadeOutGhost(tracked, parent));
      }
    }
    for (const start of starts) start();
  };
}

function follow(snapshot: Snapshot, view: Window) {
  const settle = createMotion(snapshot, view);
  let frames = 0;
  let changed = false;
  const step = () => {
    if (!changed) {
      changed =
        !snapshot.trigger.isConnected ||
        snapshot.trigger.getAttribute("aria-expanded") !== snapshot.expanded;
      if (changed) turnChevron(snapshot);
    }
    if (changed) settle();
  };
  // A list moves its rows between frames. Seeing each move as it is made corrects it before the
  // browser paints the row in its new place.
  const observer = new MutationObserver(step);
  const root = snapshot.levels.at(-1)?.parent;
  if (!root) return;
  observer.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["style", "aria-expanded"],
  });
  const count = () => {
    step();
    if (++frames < SETTLE_FRAMES) view.requestAnimationFrame(count);
    else observer.disconnect();
  };
  view.requestAnimationFrame(count);
}

function turnChevron({ trigger, chevron }: Snapshot) {
  const next = chevronOf(trigger);
  const turn = chevron && next ? chevronTurns[chevron]?.[next.direction] : undefined;
  if (next && turn !== undefined) {
    animate(next.icon, [{ rotate: `${turn}deg` }, { rotate: "0deg" }], DURATION_MS);
  }
}

/**
 * Makes anything that expands in place unfold instead of jump: what is below slides, new content
 * unrolls, and removed content folds away. One listener serves every control that states
 * `aria-expanded`, so a new disclosure needs no code of its own.
 */
export function startDisclosureMotion(view: Window) {
  const reducedMotion = view.matchMedia("(prefers-reduced-motion: reduce)");
  const onToggle = (event: Event) => {
    if (reducedMotion.matches || view.document.documentElement.dataset.visualEffects === "off") {
      return;
    }
    const origin = event.target instanceof Element ? event.target : null;
    const trigger = origin?.closest<HTMLElement>("[aria-expanded]");
    if (!trigger || trigger.matches(IGNORED_TRIGGER)) return;
    follow(takeSnapshot(trigger, view), view);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    // A native button turns these keys into a click of its own.
    if (event.key !== "Enter" && event.key !== " ") return;
    if (event.target instanceof HTMLButtonElement) return;
    if (event.target instanceof Element && event.target.matches("[aria-expanded]")) onToggle(event);
  };
  view.document.addEventListener("click", onToggle, true);
  view.document.addEventListener("keydown", onKeyDown, true);
  return () => {
    view.document.removeEventListener("click", onToggle, true);
    view.document.removeEventListener("keydown", onKeyDown, true);
  };
}
