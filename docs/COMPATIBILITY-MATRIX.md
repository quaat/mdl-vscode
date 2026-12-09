# Compatibility Matrix — `mdl-vscode` and `mdl-racket`

Last updated: 2026-12-09 (M7.0)

## 1. Runtime Revision Pins (`runtime-compatibility.json` & `sources.lock.json`)

| Role | Repository | Commit SHA | Purpose |
|---|---|---|---|
| Reader Oracle (`mdl_racket`) | `quaat/mdl-racket` | `f17e7b9a3458443a8cbfcb00e36e822cd0da6c41` | Pinned reader/AST conformance oracle in `sources.lock.json` |
| Persistent Listener | `quaat/mdl-racket` | `84eb824096458d48a071c5ed8888b5506e86384b` | Merged PR #239 (`mdl/listener`, `mdl/capabilities`, Racket CS deadlock fix) |
| Native Debugger | `quaat/mdl-racket` | `450f2ab5e72d3489e0b27ecdb3cddc183b02a7ee` | Merged PR #240 (`mdl/debug-protocol`, `mdl/debugger`, `v0.7.1` target) |

## 2. Racket Version & Platform Verification Matrix

| Environment | Racket Version / VM | Scope & Role | Status | Notes |
|---|---|---|---|---|
| GitHub Actions `ubuntu-24.04` (x64) | Racket `8.14` CS | Extension-required (`real-runtime`, `real-listener`, `real-debugger`, `package-and-verify`) | **Verified (Required)** | Mandatory CI & release gate across Node 22 + VS Code `1.90.2` & `1.96.4` |
| GitHub Actions `ubuntu-24.04` (x64) | Racket `8.10` BC | Extension-required (`real-runtime`, `real-listener`, `real-debugger`, `differential`) | **Verified (Required)** | Mandatory CI & release gate including differential conformance |
| GitHub Actions `windows-2022` (x64) | Racket `8.14` CS | Extension-required (`real-runtime`, `real-listener`, `real-debugger`) | **Verified (Required)** | Mandatory CI & release gate (runtime/listener/debugger unit & example suites) |
| Local / Upstream Linux (x64) | Racket `9.3` CS | Upstream `mdl-racket` & local developer verification | **Verified (Upstream / Local)** | Local `mdl-runtime`, `mdl-debug-adapter`, and M7.0 feasibility spike verified on `v9.3 [cs]` |
| GitHub Actions `ubuntu-24.04` (x64) | Racket `7.9` BC | Maintainer-targeted legacy compatibility (informational) | **Informational (`continue-on-error: true`)** | Bounded non-blocking CI job + maintainer local smoke testing; not a release-blocking full-support claim |
| GitHub Actions `macos-15` (aarch64) | Racket `8.14` CS | Extension & runtime macOS verification | **NOT RUN (Runner Queue Timeout)** | Disabled in CI/release workflows because `macos-15` hosted runners repeatedly hit GitHub's 15-minute provisioning queue timeout |

> [!NOTE]
> An informational CI job (`continue-on-error: true`) or maintainer local smoke test does **not** constitute full production support certification. Full `mdl-vscode` runtime/listener/debugger support is gated on Linux (`8.10 BC`, `8.14 CS`) and Windows (`8.14 CS`).
