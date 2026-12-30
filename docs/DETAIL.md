![CodeKit preview](preview.svg)

A lightweight code workbench inside the DeepSeek Harness conversation right split-pane—browse, edit, search, inspect Git, run a minimal terminal, and cite code lines straight back into chat without burning memory.

## Highlights

- **Right split-pane & single workspace**: Scoped strictly to the active conversation's local workspace, switching to an overlay drawer on narrow panes.
- **Ultra-low memory**: Only one active runtime exists at a time. Switching workspaces keeps unsaved drafts while releasing old editors, indexes, and terminals; unbound chats render a zero-listener empty state; hiding sleeps heavy resources automatically.
- **Add to Chat (`Ctrl+L`)**: Floating selection capsule, `Ctrl+L`, and context menus insert `@path/to/file.php:12-38` (`@"dir name/file.php":12-38` for paths with spaces) into the chat input and focus it—never auto-submitting.
- **Zero runtime deps, lazy by default**: Under 8 KiB entry shell. CodeMirror 6, terminal, syntax grammars, Quick Open, and search helpers load on demand with no background `fs.watch`.
- **Focused dev tools**: Lazy file tree (create, rename, trash-safe delete), `Alt+P` Quick Open (plus `>tools` command mode), `Alt+T` lightweight text transform toolkit (JSON, PHP serialize/unserialize, Unix timestamp, URL/Base64/Unicode with inline capsule preview & right-click in-place transforms), streaming search & replace, single-line inline Git Blame, paginated File History tabs, and a terminal-only bottom drawer.

## Getting Started

1. Install and enable `@lumiacgn/dsh-codekit`.
2. Open the right split-pane in a workspace-bound conversation and select **Code Workbench**.
3. Press `Alt+P` to jump to a file, `Ctrl+L` to cite selected lines into chat, `Alt+T` to open text transforms, and `Ctrl+S` to save.

## Security Guarantees

- Local endpoints enforce `POST`, JSON, `Sec-Fetch-Site`, and a custom CSRF header, and resolve workspaces authoritatively from the active session.
- All file operations and replacements enforce workspace boundaries, reject symlinks and path traversal, block binary/NUL writes, and detect concurrent edits.
- External editors are limited to a preset allowlist or host-configured path, and deletes use the system trash when available.
