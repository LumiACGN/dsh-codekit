![CodeKit panel with a compact top header, narrow activity bar, lazy file explorer, and CodeMirror editor](preview.svg)

## Highlights

- **Ultra-light architecture**: Zero runtime dependencies, no Electron, no Monaco, and no `fs.watch`. The browser entry shell is under 7 KiB; panel UI, CodeMirror 6 runtime, Quick Open scorer, search helpers, and all 16 grammar chunks load on demand.
- **Multi-workspace explorer**: Lazy directory loading across every registered DSH workspace with ignore rules, inline multi-level file creation, safe rename (preserving open drafts, undo history, and language mode), and trash-safe delete confirmation.
- **Quick Open (`Ctrl+P` / `Cmd+P`)**: Cached four-field path index built via `rg --files` / `fd` with `.gitignore`-aware fallback, MRU weighting, fuzzy boundary scoring, and `file:line` / `:line` jumps.
- **Streaming global search & replace**: Streams `rg --json` (with Node line-by-line fallback), scopes searches directly to target subdirectories, caps results at 2,000, preserves BOM and line endings, writes atomically with optimistic locking, and keeps ignored matches untouched.
- **Inline Git Blame**: Debounced single-line `git blame -L <line>,<line> --porcelain` for the active cursor line only, bounded LRU cache cleared on save, silent skip on non-Git directories and files >1 MiB, hover detail card, and a one-click breadcrumb toggle.
- **File History virtual tab**: Opens as `File History (<filename>)` without adding a sidebar; streams paginated commits (25/page) with keyword/branch/author filters, lazy diffs, read-only revision tabs, and guarded `Soft` / `Hard` reset, `+ Tag`, and `+ Branch` actions. Closing the tab immediately releases state.
- **Minimal integrated terminal**: Terminal-only bottom drawer (no Problems/Output/Debug Console/Ports tabs), lazily loaded on first open (`xterm.js` + `FitAddon`, DOM renderer, no WebGL, 1,200-line scrollback), preferring bundled `node-pty` with piped `spawn` fallback, keeping processes alive on hide and killing the full process tree on close/dispose.
- **Native DSH feel**: Reuses DSH `FileTypeIcon`, `Menu`, `Modal`, and `desktopFiles` with crisp fallbacks aligned to `@lumiacgn/dsh-source-control`, dynamic light/dark theme switching, and floating toasts.

## Getting Started

1. Install and enable `@lumiacgn/dsh-codekit`.
2. Open **Code Workbench** from the sidebar.
3. Click any file in the explorer or press `Ctrl+P` (`Cmd+P`) to jump straight to a file or line; edit and save with `Ctrl+S` (`Cmd+S`).

## Security Guarantees

- Local HTTP endpoints require `POST`, `application/json`, a safe `Sec-Fetch-Site`, and the custom `X-DSH-Codekit: 1` header.
- All filesystem reads, writes, renames, deletes, scoped searches, and replacements enforce workspace boundaries and reject symlinks and path traversal.
- External editors are limited to a validated preset allowlist (or trusted `config.externalEditorPath` in host config); arbitrary executable paths over HTTP are rejected.
- File saves and replacements guard against binary/NUL corruption, concurrent edits, and in-flight saves.
