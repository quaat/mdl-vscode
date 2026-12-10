# Installing MDL Toolchain

Published GitHub Releases up to `v0.7.1` attach `mdl-language-<version>.vsix`, `mdl-tools-lint-<version>.tgz`, `mdl-tools-language-server-<version>.tgz`, `mdl-tools-formatter-<version>.tgz`, `SHA256SUMS`, and `PROVENANCE.json`. Beginning with `0.8.0` (prepared in M7.2.2), releases also attach `mdl-tools-test-<version>.tgz`, `mdl-tools-repl-<version>.tgz`, and `mdl-emacs-<version>.tar.gz` (9 artifacts total).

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

## 6. Standalone Test Runner (`mdl-tools-test-<version>.tgz`, 0.8.0+)

```bash
npm install -g ./mdl-tools-test-<version>.tgz
mdl-test --version
mdl-test --list .
```

## 7. Standalone Listener REPL (`mdl-tools-repl-<version>.tgz`, 0.8.0+)

```bash
npm install -g ./mdl-tools-repl-<version>.tgz
mdl-repl --version
mdl-repl --check
mdl-repl .
```

## 8. GNU Emacs Integration (`mdl-emacs-<version>.tar.gz`, 0.8.0+)

Install without cloning or building the monorepo:

```bash
tar -xzf mdl-emacs-<version>.tar.gz -C ~/.local/share/
# Add to ~/.emacs.d/init.el:
#   (add-to-list 'load-path "~/.local/share/mdl-emacs-<version>")
#   (require 'mdl-mode)
#   (require 'inferior-mdl-mode)
```

For developers working from a git checkout, `scripts/install-local.sh` remains supported for building and linking `mdl-repl`, `mdl-language-server`, and `integrations/emacs` from source.

## 9. Optional MDL-Racket Runtime (for Execution, Listener & Debugger)

Syntax, diagnostics, navigation, and formatting work offline without Racket. To enable running MDL programs, the persistent interactive listener, and the native source-level debugger in trusted workspaces, configure **User** or **Machine** settings:

- `mdl.runtime.racketPath`: path or command name for `racket` (default `"racket"`).
- `mdl.runtime.mdlRacketPath`: optional absolute path to a local `mdl-racket` checkout passed via `-S`.
