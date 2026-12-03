# Security Model and Threat Analysis

## Threat Model

Developers frequently open untrusted historical archives, third-party MDL
repositories, or malformed/fuzz-generated `.mdl` and `.mud` files in VS Code.
MDL itself has read-time evaluation (`%`, `%%`), mutable read tables
(`READ-TABLE`, `PARSE-TABLE`), and file/channel primitives (`OPEN`, `FLOAD`,
`SAVE`), making naive evaluation-based tooling unsafe on untrusted code.

## Security Guarantees

1. **Zero evaluation**: `packages/mdl-syntax` and `packages/vscode-mdl` never
   evaluate MDL source code during highlighting, parsing, folding,
   commenting, indentation, or manual lookup. `%`, `%%`, `READ-TABLE`,
   `PARSE-TABLE`, `DEFMAC`, and `EXPAND` are treated strictly as static
   syntax.
2. **No dangerous Node/host APIs**: Shipped extension and syntax packages
   never use `child_process`, `vm`, `eval`, `new Function`, `worker_threads`,
   or network modules (`http`, `https`, `net`, `dgram`, `tls`, `dns`). This
   is enforced by an automated security test scanning the bundled
   `dist/extension.js`.
3. **No network access in shipped code**: Manual lookup opens the user's
   configured documentation URL (`mdl.manual.baseUrl`) via VS Code's
   `vscode.env.openExternal`, using an offline bundled index
   (`data/manual-index.json`).
4. **Workspace Trust**: Phase 1 declares
   `capabilities.untrustedWorkspaces: { supported: true }` and
   `capabilities.virtualWorkspaces: true` because it performs no code
   execution, process spawning, or workspace writes outside explicit user
   editing commands.
5. **Bounded resource consumption**:
   - `mdl.maxFileSize` defaults to `4194304` (4 MiB / 4,194,304 characters).
     Files exceeding this limit are not parsed; providers return empty
     results and show a one-time informational notice.
   - `lexer.ts` runs in linear time with a hard cap of `2,000,000` tokens.
   - `parser.ts` is strictly iterative (explicit stack, no recursion over
     nesting depth), preventing stack overflow on deeply nested inputs such
     as 1,000,000 `<` tokens.

## Future Execution Features (Phases 2–4)

- Any future feature that invokes `racket`, `mdl-racket`, or an external
  linter/runtime **must** require VS Code Workspace Trust
  (`untrustedWorkspaces: { supported: "limited" }`), require an explicit user
  action (never on file open or save), and **must never** expose a raw MDL
  interpreter/REPL over a network or web client.

## Reporting Security Issues

Report security vulnerabilities privately to the repository maintainers via
GitHub Security Advisories (once the repository is published) rather than
opening public issues.
