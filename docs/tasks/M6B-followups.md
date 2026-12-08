# M6B Follow-up Items (Open)

Recorded from PR #7 remediation review (2026-12-08) for post-`0.7.0` cleanup:

1. **Shared composite action for `real-*` CI jobs**: `.github/workflows/ci.yml` and `.github/workflows/release.yml` duplicate setup steps across `real-runtime`, `real-listener`, and `real-debugger`. Extract a shared composite action.
2. **AST-based static linter**: `npm run typecheck` and `npm run lint:codebase` both run `scripts/lint-codebase.mjs`, which uses regex-based scans for forbidden APIs and `: any` / `as any`. Replace or augment it with an AST-based linter (ESLint / TypeScript compiler AST check).
3. **`FrameParser` >4 MiB error handling**: When an inbound frame exceeds `MAX_FRAME_BYTES` (4 MiB), `FrameParser` currently resets its buffer and reports `FRAME_TOO_LARGE` without ending the session. Decide whether `MdlDebugClient` / `MdlListenerSession` should terminate the session on `FRAME_TOO_LARGE` or resynchronize cleanly.
