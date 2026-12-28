# Diffs and workspace files

Inspect changes, browse or edit workspace files, and send line-specific feedback directly to your agent without leaving the thread.

## Diff pane

Open the Diff pane in the right panel (web and desktop) and choose a source from the source picker:

- **Turn changes**: Files edited, committed, or conflict-resolved by a specific turn (excludes unrelated files brought in by `git pull`/`merge`/`rebase`).
- **Uncommitted**: Current working-tree changes.
- **Changes**: Full branch comparison against your base branch.
- **Commits**: Inspect up to the newest 100 local commits individually.

In [multi-repo projects](./multi-repo-projects.md), use the repository picker beside the source picker to filter by repository.

- **Find in diff**: Click into a diff and press `mod+f` to search across all loaded files (automatically unfolds matching files; `Enter` / `Shift+Enter` navigates matches).

## Workspace files

Open files from agent file links, the file picker, or the Diff pane to read or edit them (editing over a remote connection requires `filesystem:write`).

On web and desktop, a file link in the chat opens in a dialog, so the right panel keeps what it was showing. **Open in panel** moves the file beside the conversation, and folder links always open there. To open files in the panel every time, change **Settings → Chat → Open file links in**.

- Supports syntax-highlighted code/JSON, rendered and raw views for Markdown, HTML, CSV, and TSV, PDF previews, and ZIP browsing. Large files open automatically when the app and environment run on the same machine. If a remote file exceeds the preview download limit, select **Load anyway**.
- Files outside the workspace open read-only.
- Edits save on their own. If an agent changes the same file while you edit it, T3 Code keeps both texts and asks which one to use.

### Code editor

On web and desktop, press `mod+e` or select **Code editor** at the top right to put the file tree on the left, the open file in the middle, and the chat on the right. Press it again to go back.

- **Edit with AI**: Select code and press `mod+k`, then say what to change. Choose several models to compare their answers, and accept the one you want. Nothing changes until you accept, and undo works as usual. With the cursor outside the file, `mod+k` still opens the command palette.
- **Before you accept an edit**: The answer says why it changed the code and how many tokens it used, with the price when T4 knows it. The price is what the API would charge; a subscription covers it. When an edit has several changes, select **Drop change** on the ones you don't want and accept the rest.
- **Test it first**: Runs your project's tests with the edit in place, then puts the file back. T4 finds the command, and you can change it. If the tests fail, it checks whether they already failed before the edit, and **Fix with AI** sends the output back to the model. Tests can't start while an AI is working in the project.
- **Locked files**: Right-click a file and select **Lock from AIs**. AIs are told to leave it alone, it is read-only while they work, and any change they still make is undone when they finish. You can't edit a locked file either until you unlock it. Locks cover files up to 10 MB, not whole folders.
- **Autocomplete**: Turn it on under the open file. Press `Tab` to take a suggestion or `Escape` to hide it. It asks the chosen model each time you pause, so a fast, low-cost model works best. It never runs in files that usually hold secrets, such as `.env`.
- **Error checks**: Turn them on under a JavaScript or TypeScript file to underline mistakes and list them with **Fix with AI**. Press `F12` or `mod`-click a name to go to its definition. Checks run the TypeScript installed in your project, so turn them on only for projects you trust.
- **Second screen** (desktop app): Select **Move code editor to its own window** above the file. It opens on your other screen if you have one and shows the files of whichever chat is open in the main window. To bring it back, drop it on the main window, close it, or press `mod+e`. If both windows are on one screen, drop it on the main window's title bar. It also returns by itself when its screen is unplugged. On Linux, use the button instead of dragging.
- **Files**: Right-click the file tree to create, rename, move, or delete. Deleted files go to the trash of the computer that holds them.

## Inline review comments

Select lines in any diff or workspace file to leave a review comment. Comments attach to your composer as inline context chips so you can collect feedback across multiple files and send it to the agent in one message.

## Diff settings

Configure defaults in **Settings → Diffs & pull requests**:

- **Diff layout**: Unified (stacked) or split (side-by-side).
- **Diff colors**: Standard or colorblind-friendly palettes.
- **Hide whitespace changes**: Ignore whitespace-only edits.
- **Default diff file state**: Expanded or collapsed by default.
- **Open pull requests and changes panels proactively**: Automatically open relevant panels when turns finish.
- **Open pull requests in T3 Code**: Open PR and local commit links inside T3 Code instead of an external browser (`Cmd/Ctrl+Click` always opens in your external browser).
