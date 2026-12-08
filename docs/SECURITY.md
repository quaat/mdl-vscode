# Security Model and Threat Analysis

## Threat Model

Developers frequently open untrusted historical archives, third-party MDL
repositories, or malformed/fuzz-generated `.mdl` and `.mud` files in VS Code.
MDL itself has read-time evaluation (`%`, `%%`), mutable read tables
(`READ-TABLE`, `PARSE-TABLE`), and file/channel primitives (`OPEN`, `FLOAD`,
`SAVE`), making naive evaluation-based tooling unsafe on untrusted code.

## Security Guarantees

1. **Zero evaluation**: `packages/mdl-syntax`, `packages/mdl-registry`,
   `packages/mdl-analysis`, `packages/mdl-workspace`, `packages/mdl-formatter`,
   `packages/mdl-lint`, `packages/mdl-language-server`, and `packages/vscode-mdl`
   never evaluate MDL source code during highlighting, parsing, indexing,
   formatting, `FLOAD` resolution, folding, commenting, indentation, or manual
   lookup. `%`, `%%`, `READ-TABLE`, `PARSE-TABLE`, `DEFMAC`, and `EXPAND` are
   treated strictly as static syntax (and `mdl-formatter` abstains on
   reader-table customization or layout-sensitive read-time evaluation).
2. **No dangerous Node/host APIs or workspace-configured execution**: First-party
   source trees in static packages (`mdl-syntax`, `mdl-registry`, `mdl-analysis`,
   `mdl-workspace`, `mdl-formatter`, `mdl-lint`, `mdl-language-server`) and
   non-runtime `vscode-mdl` modules never import or use `child_process`, `vm`,
   `eval`, `new Function`, `worker_threads`, or network modules (`http`, `https`,
   `net`, `dgram`, `tls`, `dns`). Only `@mdl-tools/runtime` (`packages/mdl-runtime/src/`)
   is permitted to spawn user-authorized `racket` processes (`shell: false`),
   and `shell: true` is forbidden across all packages (`scripts/lint-codebase.mjs`).
   `@mdl-tools/debug-adapter` delegates all runtime process spawning to
   `@mdl-tools/runtime` (`MdlDebugClient`). Execution, debugging, and runtime probing
   require `vscode.workspace.isTrusted`, local `file:` URIs, explicit user
   initiation, and user/machine-scoped executable settings
   (`mdl.runtime.racketPath`, `mdl.runtime.mdlRacketPath`). Workspace Trust is
   an authorization boundary, not an OS sandbox.
3. **Unified filesystem admission & `FLOAD` containment (`fsPolicy.ts`)**:
   - All disk reads in `@mdl-tools/workspace` and `@mdl-tools/lint` pass through
     a unified admission policy: canonical containment within authorized
     workspace roots, per-segment `fs.lstatSync` symlink/junction rejection
     *before* `realpathSync`, `O_NOFOLLOW` + `fstatSync` regular-file checks,
     pre-allocation byte-size checks, bounded chunked reads, and fatal UTF-8
     decoding.
   - Standalone or virtual documents opened in the editor may be analyzed from
     their supplied text without authorizing arbitrary disk indexing.
   - Static `FLOAD` targets block `..` traversal, absolute paths, network URIs
     (`external-blocked`), and symlinks/junctions. Unmapped ITS historical paths
     require explicit `pathMappings` in `mdl.project.json`.
   - Residual platform limitation: Node.js's public `fs` API does not expose
     POSIX `openat`/`O_DIRECTORY` for atomic directory-fd-anchored traversal, so
     a concurrent ancestor-directory swap between segment `lstatSync` checks and
     `openSync` cannot be prevented atomically at the OS handle level (mitigated
     by post-read canonical re-verification). On Windows, `O_NOFOLLOW` and `O_NONBLOCK` are not supported by `fs.openSync`;
     symlink/junction protection relies on per-segment `lstatSync` checks prior
     to opening.
4. **No network access in shipped code**: Manual lookup opens the user's
   configured documentation URL (`mdl.manual.baseUrl`, validated as `http:` or
   `https:`) via VS Code's `vscode.env.openExternal`, using an offline bundled
   index (`data/manual-index.json`).
5. **Workspace Trust & Virtual Workspaces**:
   - `capabilities.untrustedWorkspaces: { supported: "limited" }` (Restricted
     Mode supports static syntax, diagnostics, hover, navigation, commenting,
     and formatting, while execution, runtime probing, tasks, and tests are
     strictly disabled).
   - **Remote Extension Hosts & Windows UNC Paths**: Checking `uri.scheme === "file"`
     rejects virtual/untitled/remote VS Code schemes, but does **not** by itself
     prove that the physical storage is on the user's local machine (for example,
     a remote SSH/container extension host or a Windows `\\server\share` UNC
     path mapped to `file:`). Execution authorization still relies on VS Code
     Workspace Trust and user-configured local executables.
   - `capabilities.virtualWorkspaces: { supported: "limited" }`: single-file
     syntax, diagnostics, hover, and editing work on virtual documents;
     workspace-wide disk indexing and `FLOAD` resolution require local
     filesystem roots.
6. **Bounded resource consumption**:
   - `mdl.maxFileSize` defaults to `4194304` (4 MiB / 4,194,304 bytes), capped
     by `HARD_MAX_FILE_SIZE` (8 MiB).
   - `HARD_MAX_CONFIG_BYTES = 256 KiB` for `mdl.project.json`.
   - `HARD_MAX_WORKSPACE_FILES = 2,000`, `HARD_MAX_WORKSPACE_BYTES = 64 MiB`,
     `HARD_MAX_DIR_ENTRIES = 50,000`, `HARD_MAX_TRAVERSAL_DEPTH = 64`,
     `HARD_MAX_INDEX_SYMBOLS = 200,000`, `HARD_MAX_DEPENDENCY_DEPTH = 32`.
   - Response bounds: `HARD_MAX_DOCUMENT_SYMBOLS = 2,000`,
     `HARD_MAX_SYMBOL_DEPTH = 64`, `HARD_MAX_DEFINITIONS = 100`,
     `HARD_MAX_REFERENCES = 1,000`, `HARD_MAX_COMPLETION_RESULTS = 200`,
     `HARD_MAX_SEMANTIC_TOKENS = 100,000`.
   - `lexer.ts` runs in linear time with a hard cap of `2,000,000` tokens;
     `parser.ts` is strictly iterative (explicit stack).
   - `glob.ts` uses a linear/polynomial DP matcher (no regex backtracking).

## Future Execution Features

- Any future feature that invokes `racket`, `mdl-racket`, or an external
  runtime **must** require VS Code Workspace Trust
  (`untrustedWorkspaces: { supported: "limited" }`), require an explicit user
  action (never on file open or save), and **must never** expose a raw MDL
  interpreter/REPL over a network or web client.

## Reporting Security Issues

Report security vulnerabilities privately to the repository maintainers via
GitHub Security Advisories rather than opening public issues.
