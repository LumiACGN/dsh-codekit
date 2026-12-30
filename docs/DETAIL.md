![CodeKit panel with a compact top header, narrow activity bar, lazy file explorer, and CodeMirror editor](preview.svg)

## Highlights

- **Ultra-light architecture**: Zero runtime dependencies, no Electron, no Monaco, and no `fs.watch`. The browser entry shell is under 7 KiB; panel UI, CodeMirror 6 runtime, Quick Open scorer, search helpers, and all 16 grammar chunks load on demand.
- **Multi-workspace explorer**: Lazy directory loading across every registered DSH workspace with ignore rules, inline multi-level file creation, safe rename (preserving open drafts, undo history, and language mode), and trash-safe delete confirmation.
- **Quick Open (`Ctrl+P` / `Cmd+P`)**: Cached four-field path index built via `rg --files` / `fd` with `.gitignore`-aware fallback, MRU weighting, fuzzy boundary scoring, and `file:line` / `:line` jumps.
- **Streaming global search & replace**: Streams `rg --json` (with Node line-by-line fallback), scopes searches directly to target subdirectories, caps results at 2,000, preserves BOM and line endings, writes atomically with optimistic locking, and keeps ignored matches untouched.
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
