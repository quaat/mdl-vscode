# Debugging MDL in Visual Studio Code

Starting in `0.7.0`, **MDL Language Support** provides native source-level debugging (`type: "mdl"`) backed by MDL-Racket (`mdl/debug-protocol`) and `@mdl-tools/debug-adapter`.

## Prerequisites

- **Trusted Workspace**: Debugging is disabled in VS Code Restricted Mode (`vscode.workspace.isTrusted === false`).
- **MDL-Racket Runtime**: Requires Racket (`8.10` BC or `8.14` CS) and a debugger-enabled `quaat/mdl-racket` checkout at `main` commit `450f2ab5e72d3489e0b27ecdb3cddc183b02a7ee` (merged PR #240, retaining the PR #239 listener deadlock fix `84eb824096458d48a071c5ed8888b5506e86384b`; see [`runtime-compatibility.json`](../runtime-compatibility.json)).
  ```bash
  git clone https://github.com/quaat/mdl-racket.git
  cd mdl-racket
  git fetch origin 450f2ab5e72d3489e0b27ecdb3cddc183b02a7ee
  git checkout 450f2ab5e72d3489e0b27ecdb3cddc183b02a7ee
  ```
  Configure `mdl.runtime.racketPath` (if `racket` is not on `PATH`) and `mdl.runtime.mdlRacketPath` (pointing to your `mdl-racket` checkout) in **User** or **Machine** settings. Workspace settings cannot override runtime executables.
- **Saved Files**: Unsaved dirty entry files are prompted for save before launching so runtime line numbers match editor buffers.

## Launch Configurations (`.vscode/launch.json`)

```json
{
  "version": "0.2.0",
  "configurations": [
    {
      "type": "mdl",
      "request": "launch",
      "name": "Debug MDL File",
      "program": "${file}",
      "rootDir": "${workspaceFolder}",
      "stopOnEntry": false
    }
  ]
}
```

### Attributes

- `program` (required): Entry `.mdl` or `.mud` file.
- `rootDir` (optional): Project root directory for `FLOAD` resolution (defaults to `${workspaceFolder}` or the file's directory).
- `mode` (optional): `"lang-mdl"` or `"fload-loader"`. If omitted, automatically detected from a leading `#lang mdl` line.
- `stopOnEntry` (optional): Pause immediately on the first executable MDL form (`false` by default).

## Supported Capabilities

- **Line Breakpoints**: Exact line matching and automatic relocation to the next executable MDL form in the file. Pending breakpoints in `FLOAD`ed files resolve automatically when loaded.
- **Stepping**: `Continue` (`F5`), `Step Over` (`F10`), `Step Into` (`F11`), `Step Out` (`Shift+F11`), `Pause`, and `Terminate`.
- **Call Stack**: Shows top-level and `DEFINE`/`FUNCTION` frames with historical source attribution (`original`, `macro`, `dynamic`).
- **Inspection**: Side-effect-free, bounded (`100` items/page up to `1000` items, `64 KiB` string cap) inspection of `Locals`, `Globals`, and `OBLISTs` without invoking `EVALTYPE`, `APPLYTYPE`, or `PRINTTYPE`.

## Unsupported

- **Program standard input (`stdin`)**: Interactive program input is not wired in the debugger; programs that read from standard input during a debug session will wait indefinitely.
- **Conditional breakpoints, hit counts, logpoints, data breakpoints, watch/Debug Console evaluation, and `setVariable`**.

See [examples/07-debugger/README.md](../examples/07-debugger/README.md) for a working `#lang mdl` and `FLOAD` debugging example.
