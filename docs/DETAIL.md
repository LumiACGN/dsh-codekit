![CodeKit panel in the conversation right split-pane with collapsible drawer, lazy explorer, and CodeMirror editor](preview.svg)

## Highlights

- **Conversation right split-pane & single-active lifecycle**: Removes the global left sidebar entry and mounts inside the conversation right split-pane (peer with Workspace Files and Terminal), strictly scoped to the active conversation's bound workspace. A `SingleActiveCoordinator` guards against Keep-Alive multi-instance leaks: switching chats inside the same workspace requires zero reloads; switching workspaces saves lightweight LRU snapshots (up to 5) plus dirty drafts and tears down old editor/index/terminals; unbound chats render a zero-listener static empty state; hiding sleeps heavy editor DOM/views after idle while preserving drafts and same-workspace terminals.
- **Ultra-light architecture**: Zero runtime dependencies, no Electron, no Monaco, and no `fs.watch`. The browser entry shell is under 8 KiB; panel UI, CodeMirror 6 runtime (single `EditorView`, clean background tab state LRU cap 3), Quick Open scorer, search helpers, terminal, and all 16 grammar chunks load on demand.
- **Add to Chat (`@path:line`)**: Cursor-style selection capsule (`Add to Chat (Ctrl+L)`), editor `Ctrl+L` shortcut, and editor/tree context menu actions insert `@path/to/file.php:12-38` (line numbers placed outside quotes for paths with spaces: `@"dir name/file.php":12-38`) directly into the active conversation input and focus it—never auto-submitting.
- **Scoped explorer & narrow drawer**: Renders the bound workspace root directly; collapsible internal sidebar automatically switches to an overlay drawer when width `< 680px` (auto-closes on file open). Supports inline multi-level creation, safe rename, and trash-safe delete confirmation.
- **Quick Open (`Ctrl+P` / `Cmd+P`)**: Isolated per-workspace four-field path index and disk cache (`path-index.v2.<hash>.json`) built via `rg --files` / `fd` with `.gitignore` fallback, MRU weighting, fuzzy boundary scoring, and `file:line` / `:line` jumps.
- **Streaming search & replace**: Strictly scoped to the active conversation workspace, streaming `rg --json` (with Node fallback), 2,000-match cap, BOM and line-ending preservation, optimistic locking, and atomic writes.
- **Inline Git Blame & File History**: Debounced single-line Blame with hover card and toggle; `File History (<filename>)` virtual tab with paginated commits (25/page), lazy diffs, read-only revisions, and guarded reset/tag/branch actions.
- **Minimal integrated terminal**: Terminal-only bottom drawer (no Problems/Output/Debug Console/Ports), lazily loaded (`xterm.js` + `FitAddon`, DOM renderer, no WebGL, 1,200-line scrollback), kept alive on hide/sleep in the same workspace and killed cleanly on workspace switch, close, or dispose.

## Getting Started

1. Install and enable `@lumiacgn/dsh-codekit`.
2. Open the right split-pane in a conversation bound to a local workspace and choose **Code Workbench**.
3. Open files from the tree or press `Ctrl+P`, select code and press `Ctrl+L` to cite it in the chat input, and save with `Ctrl+S`.

## Security Guarantees

- Local HTTP endpoints require `POST`, `application/json`, a safe `Sec-Fetch-Site`, and `X-DSH-Codekit: 1`, and resolve workspaces authoritatively from `sessionId` (rejecting remote `exec-host` sessions and unbound `workspaceId`/`cwd` spoofing).
- All filesystem reads, writes, renames, deletes, scoped searches, and replacements enforce workspace boundaries and reject symlinks and path traversal.
- External editors are limited to a validated preset allowlist (or trusted `config.externalEditorPath` in host config).
- File saves and replacements guard against binary/NUL corruption, concurrent edits, and in-flight saves.
