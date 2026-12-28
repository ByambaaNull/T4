import { APP_DISPLAY_NAME } from "~/branding";
import { useBroadcastMode } from "~/hooks/useBroadcastMode";
import { useAtomValue } from "@effect/atom-react";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { KeybindingCommand } from "@t3tools/contracts/keybindings";
import { type NavigateOptions, RouterContextProvider, useRouter } from "@tanstack/react-router";
import { T } from "gt-react";
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { ComposerHandleContext } from "../composerHandleContext";
import { OwnerWindowContext } from "../lib/ownerWindow";
import { cn } from "../lib/utils";
import { moveWorkspaceFocus, startWorkspaceFocusIn } from "../lib/workspaceFocus";
import { usePanelAnimationSettings } from "../panelAnimations";
import type { AppRouter } from "../router";
import {
  type CommandHandlers,
  registerCommands,
  runMainWindowCommand,
} from "../shortcuts/dispatcher";
import { useQuietThreadShell } from "../state/entities";
import { useEnvironmentShellStatus } from "../state/shell";
import { environmentThreadShells, useEnvironmentThread } from "../state/threads";
import {
  isThreadRoutePathname,
  isThreadRouteSnapshotAuthoritative,
  resolveThreadRouteRenderState,
} from "../threadRoutes";
import {
  closeAllThreadPopouts,
  closeThreadPopout,
  revealThreadPopout,
  useThreadPopoutStore,
  type CodeWindow,
  type ThreadPopout,
} from "../threadPopoutStore";
import { returnCodeEditor } from "../threadPopoutActions";
import type { ChatComposerHandle } from "./chat/ChatComposer";
import { registerOpenFavoriteEditorCommand } from "./chat/OpenInPickerShortcut";
import { ConfirmDialogHost } from "./ConfirmDialogHost";
import { QuitHoldOverlay } from "./QuitHoldOverlay";
import { Button } from "./ui/button";
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from "./ui/empty";
import { dispatchPreviewAction } from "./preview/previewActionBus";
import { PortalContainerContext } from "./ui/portal-container";
import { SharedTooltipProvider } from "./ui/shared-tooltip";

/**
 * The router as a pop-out's chat uses it. The app has one router, and its location is what the
 * main window shows, so a pop-out never follows it. Going somewhere from a pop-out is a request
 * to show that place: in the window of the thread it names, or else in the main window, which
 * comes to the front.
 */
function createPopoutRouter(router: AppRouter): AppRouter {
  const navigate = (options: NavigateOptions) => {
    const location = router.buildLocation(options);
    const target = useThreadPopoutStore
      .getState()
      .popouts.find((popout) => isThreadRoutePathname(location.pathname, popout.threadRef));
    if (target === undefined) {
      void window.desktopBridge?.revealWindow();
      return router.navigate(options);
    }
    revealThreadPopout(target.threadRef);
    return Promise.resolve();
  };
  return Object.create(router, { navigate: { value: navigate } });
}

// The app-wide commands a pop-out has no place for. Their keys bring the main window forward.
const MAIN_WINDOW_COMMANDS = [
  "commandPalette.toggle",
  "filePicker.toggle",
  "projectSearch.toggle",
  "chat.new",
  "chat.newLocal",
  "chat.newWithoutProject",
  "usage.open",
  "watch.open",
  "watch.next",
] as const satisfies ReadonlyArray<KeybindingCommand>;

/**
 * A pop-out window's own keys and focus: moving between its areas, and the app-wide commands,
 * which run in the main window. The chat registers its thread's commands itself. `panelWindow` is
 * the window of the chat whose panel this one shows.
 */
function startPopoutWindow(view: Window, panelWindow = view): () => void {
  const commands: CommandHandlers = {};
  for (const command of MAIN_WINDOW_COMMANDS) {
    commands[command] = (event) => {
      if (!runMainWindowCommand(command, event)) return false;
      void window.desktopBridge?.revealWindow();
    };
  }
  // The main window's handler acts on the thread of its route. This window's panel hears the
  // action instead, and checks what the user may do.
  commands["preview.toggle"] = (event) => {
    event.preventDefault();
    event.stopPropagation();
    dispatchPreviewAction("toggle-panel", panelWindow);
  };
  const moveFocus = (direction: 1 | -1) => (event: KeyboardEvent) => {
    if (event.isComposing) return false;
    event.preventDefault();
    event.stopPropagation();
    moveWorkspaceFocus(direction, undefined, view.document);
  };
  const stops = [
    startWorkspaceFocusIn(view.document),
    registerCommands(commands, { view }),
    // Capture phase, so the key also leaves widgets that swallow keys, such as the terminal.
    registerCommands(
      { "workspace.focusNext": moveFocus(1), "workspace.focusPrevious": moveFocus(-1) },
      { view, capture: true },
    ),
    registerOpenFavoriteEditorCommand(view),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}

function ThreadPopoutWindow({ popout }: { readonly popout: ThreadPopout }) {
  const { threadRef, ChatView } = popout;
  const router = useRouter();
  const [popoutRouter] = useState(() => createPopoutRouter(router));
  const shell = useQuietThreadShell(threadRef);
  const shellStatus = useEnvironmentShellStatus(threadRef.environmentId);
  // An archived or deleted thread leaves the shell, so its own detail says which it was.
  const unlistedDetail = useEnvironmentThread(
    shell === null ? threadRef.environmentId : null,
    shell === null ? threadRef.threadId : null,
  );
  const hidden = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom).has(
    threadKey(threadRef),
  );
  // The thread route leaves a thread for the same reasons.
  const gone =
    hidden ||
    resolveThreadRouteRenderState({
      bootstrapComplete: isThreadRouteSnapshotAuthoritative(shellStatus),
      serverThreadExists: shell !== null,
      serverThreadDeleted: shell?.deletedAt != null,
      unlistedThreadDetail: unlistedDetail,
      draftThreadExists: false,
    }) === "missing";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the native window once its thread is deleted, archived or hidden by a tag filter
  useEffect(() => {
    if (gone) closeThreadPopout(threadRef);
  }, [gone, threadRef]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the pop-out window's key scopes and area focus, and stops them when it closes
  useEffect(() => startPopoutWindow(popout.window), [popout.window]);
  const panelAnimations = usePanelAnimationSettings();
  const broadcasting = useBroadcastMode(popout.window);
  const composerRef = useRef<ChatComposerHandle | null>(null);

  if (gone) return null;
  return createPortal(
    <div
      className="flex h-dvh min-h-0 flex-col bg-background text-foreground"
      data-panel-animations={panelAnimations.active ? "true" : "false"}
      style={{ "--panel-animation-duration": `${panelAnimations.durationMs}ms` } as CSSProperties}
    >
      {/* React moves a title to the head of the document it is drawn in: the native window's name. */}
      <title>{broadcasting ? APP_DISPLAY_NAME : shell?.title}</title>
      <RouterContextProvider router={popoutRouter}>
        <OwnerWindowContext value={popout.window}>
          <PortalContainerContext value={popout.popups}>
            <ConfirmDialogHost />
            <SharedTooltipProvider>
              <ComposerHandleContext value={composerRef}>
                <ChatView
                  environmentId={threadRef.environmentId}
                  threadId={threadRef.threadId}
                  routeKind="server"
                />
              </ComposerHandleContext>
            </SharedTooltipProvider>
          </PortalContainerContext>
        </OwnerWindowContext>
      </RouterContextProvider>
      <QuitHoldOverlay />
    </div>,
    popout.content,
  );
}

/**
 * The code editor's window. The main window's chat draws its panel here through `CodeWindowPanel`;
 * what is below shows through while the main window has no chat with files.
 */
function CodeWindowFrame({ codeWindow }: { readonly codeWindow: CodeWindow }) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the code window's key scopes and area focus, and stops them when it closes
  useEffect(() => startPopoutWindow(codeWindow.window, window), [codeWindow.window]);
  return createPortal(
    <CodeWindowShell codeWindow={codeWindow}>
      <title>{APP_DISPLAY_NAME}</title>
      <ConfirmDialogHost />
      <div className="drag-region h-[var(--workspace-topbar-height)] shrink-0" />
      <Empty className="flex-1" data-code-window-empty>
        <EmptyHeader>
          <EmptyTitle>
            <T>Open a chat with a project to see its files here</T>
          </EmptyTitle>
        </EmptyHeader>
        <EmptyContent>
          <Button size="sm" variant="outline" onClick={returnCodeEditor}>
            <T>Move back to the main window</T>
          </Button>
        </EmptyContent>
      </Empty>
      <QuitHoldOverlay />
    </CodeWindowShell>,
    codeWindow.content,
  );
}

function CodeWindowShell(props: {
  readonly codeWindow: CodeWindow;
  /** Above the placeholder, which React can add to the window later. */
  readonly inFront?: boolean;
  readonly children: ReactNode;
}) {
  const panelAnimations = usePanelAnimationSettings();
  return (
    <div
      className={cn(
        "absolute inset-0 flex min-h-0 flex-col bg-background text-foreground",
        props.inFront ? "z-1" : "[&:not(:only-child)_[data-code-window-empty]]:invisible",
      )}
      data-panel-animations={panelAnimations.active ? "true" : "false"}
      style={{ "--panel-animation-duration": `${panelAnimations.durationMs}ms` } as CSSProperties}
    >
      <OwnerWindowContext value={props.codeWindow.window}>
        <PortalContainerContext value={props.codeWindow.popups}>
          <SharedTooltipProvider>{props.children}</SharedTooltipProvider>
        </PortalContainerContext>
      </OwnerWindowContext>
    </div>
  );
}

/** Draws a chat's right panel in the code editor's window instead of beside the chat. */
export function CodeWindowPanel(props: {
  readonly codeWindow: CodeWindow | null;
  readonly children: ReactNode;
}) {
  const { codeWindow } = props;
  if (codeWindow === null) return props.children;
  return createPortal(
    <CodeWindowShell codeWindow={codeWindow} inFront>
      {props.children}
    </CodeWindowShell>,
    codeWindow.content,
  );
}

/** Shows where the code editor goes when its window is dropped on this one. */
function CodeWindowDockHint() {
  const over = useThreadPopoutStore((state) => state.codeWindowOverMain);
  if (!over) return null;
  return (
    <div className="pointer-events-none fixed inset-2 z-100 flex items-center justify-center rounded-xl border-2 border-primary border-dashed bg-background/80 font-medium text-foreground text-lg">
      <T>Drop to snap the code editor back</T>
    </div>
  );
}

/** Draws each popped-out thread, and the code editor, into its window. */
export function ThreadPopoutHost() {
  const popouts = useThreadPopoutStore((state) => state.popouts);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the native windows when a route without the app shell, such as /connect, unmounts this host
  useEffect(() => closeAllThreadPopouts, []);
  const codeWindow = useThreadPopoutStore((state) => state.codeWindow);
  return (
    <>
      {popouts.map((popout) => (
        <ThreadPopoutWindow key={popout.key} popout={popout} />
      ))}
      {codeWindow === null ? null : (
        <CodeWindowFrame key={codeWindow.name} codeWindow={codeWindow} />
      )}
      <CodeWindowDockHint />
    </>
  );
}

/** What the main window shows for a thread that is open in its own window. */
export function PoppedOutThreadState({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyTitle>
          <T>This thread is in its own window</T>
        </EmptyTitle>
      </EmptyHeader>
      <EmptyContent className="flex-row justify-center">
        <Button size="sm" onClick={() => closeThreadPopout(threadRef)}>
          <T>Bring back here</T>
        </Button>
        <Button size="sm" variant="outline" onClick={() => revealThreadPopout(threadRef)}>
          <T>Show window</T>
        </Button>
      </EmptyContent>
    </Empty>
  );
}
