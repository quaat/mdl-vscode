# Installing MDL Toolchain (`0.7.0`)

All official release artifacts are attached to GitHub Releases (`mdl-language-<version>.vsix`, `mdl-tools-lint-<version>.tgz`, `mdl-tools-language-server-<version>.tgz`, `mdl-tools-formatter-<version>.tgz`, `SHA256SUMS`, and `PROVENANCE.json`).

## 1. Verify SHA-256 Checksums

Download the artifacts and `SHA256SUMS` from the GitHub Release, then verify integrity:

```bash
sha256sum -c SHA256SUMS
```

On macOS:

```bash
shasum -a 256 -c SHA256SUMS
```

## 2. VS Code Extension (`mdl-language-0.7.0.vsix`)

Requires Visual Studio Code `>= 1.90.0`.

```bash
code --install-extension mdl-language-0.7.0.vsix
```

Or in VS Code: **Extensions** view → `...` → **Install from VSIX...**.

## 3. Standalone CLI Linter (`mdl-tools-lint-0.7.0.tgz`)

Requires Node.js `>= 20.0.0`.

```bash
npm install -g ./mdl-tools-lint-0.7.0.tgz
mdl-lint --version
mdl-lint --strict src/
```

`mdl-lint` automatically discovers `mdl.project.json` in target directories or ancestor folders (pass `--no-project` to disable or `--config <path>` to specify a config file).

## 4. Standalone Formatter CLI (`mdl-tools-formatter-0.7.0.tgz`)

Requires Node.js `>= 20.0.0`.

```bash
npm install -g ./mdl-tools-formatter-0.7.0.tgz
mdl-fmt --version
mdl-fmt --check src/
mdl-fmt --write src/
```

`mdl-fmt` automatically discovers `mdl.project.json` (using `include`/`exclude`, `limits`, `profile`, and `format`) and safely abstains on syntax errors, reader customization, or layout-sensitive read-time evaluation.

## 5. Standalone Language Server (`mdl-tools-language-server-0.7.0.tgz`)

Requires Node.js `>= 20.0.0`.

```bash
npm install -g ./mdl-tools-language-server-0.7.0.tgz
mdl-language-server --stdio
```

Configure your LSP-capable editor (Neovim, Emacs `eglot`/`lsp-mode`, Helix, Zed, etc.) to launch `mdl-language-server --stdio` for `.mdl` and `.mud` files.

## 6. Optional MDL-Racket Runtime (for Execution, Listener & Debugger)

Syntax, diagnostics, navigation, and formatting work offline without Racket. To enable running MDL programs, the persistent interactive listener, and the native source-level debugger in trusted workspaces, configure **User** or **Machine** settings:

- `mdl.runtime.racketPath`: path or command name for `racket` (default `"racket"`).
- `mdl.runtime.mdlRacketPath`: optional absolute path to a local `mdl-racket` checkout passed via `-S`.
