Antigravity task: remediate PR #7 (M6B debugger) and get CI green
Dec 8, 2026 · @Thomas Fjæstad Hagelien
Mission and scope
Make PR #7 of quaat/mdl-vscode mergeable: fix the defects listed below, add the missing tests, and get every hosted CI job green without weakening any gate.
Item
Value
Repository
quaat/mdl-vscode (npm workspaces monorepo, Node >= 20, TypeScript)
Branch to work on
m6b-native-debugger
PR
#7, base m6a-interactive-listener (PR #6, still open), head 3810cee when reviewed
What the PR adds
MdlDebugClient in packages/mdl-runtime/src/debugProtocol.ts, the DAP server in packages/mdl-debug-adapter, the VS Code mdl debugger in packages/vscode-mdl/src/runtime/debug.ts, examples/07-debugger, ADRs 0018-0025
Upstream runtime
quaat/mdl-racket PR #240, commit c2cb6a3f809f4f1943296a57d1146373420c1214 (unmerged; provides mdl/debug-protocol.rkt)
The review found one certain CI failure, no hosted coverage of the debugger at all, and a set of reproduced robustness defects. The design is sound; the work is hardening, tests and truthful evidence, not a rewrite.
Out of scope: new debugger features (conditional breakpoints, evaluate, setVariable), dependency upgrades, changes to PR #6's listener behavior, merging either PR, and any Marketplace publication.
Ground rules
AGENTS.md at the repository root is the binding contract and wins over this document wherever they differ. Read it first, then docs/STATUS.md, docs/ARCHITECTURE.md, docs/SECURITY.md and ADRs 0014 and 0018-0025.
• Never weaken a gate to make it pass. No wildcard allowlist entries, no deleted or skipped assertions, no raised thresholds without a measured reason written in the commit message. A gate that cannot pass is reported as FAIL or BLOCKED.
• Do not modify mdl-racket. If a fix belongs upstream, write a proposal under docs/proposals/ and work around it in the adapter.
• Process boundary. Only packages/mdl-runtime/src may import child_process. No vm, eval, new Function, worker_threads or Node network modules in shipped code. scripts/lint-codebase.mjs enforces this, and also rejects : any and as any.
• Pin everything. Add no dependency. If one is unavoidable, stop and ask. GitHub Actions stay pinned by commit SHA with a version comment.
• Tests first. For each defect, commit a failing test before or with the fix. Offline tests must run in plain npm test on Linux, Windows and macOS without Racket.
• Label honestly. Every gate in the evidence docs is PASS, FAIL, BLOCKED or NOT RUN. Nothing is PASS unless it ran on hosted CI, with the run URL recorded.
• Git hygiene. Commit on m6b-native-debugger only, one logical change per commit, conventional prefixes as the history uses (fix(mdl-runtime): ..., test(...), fix(ci): ..., docs(m6b): ...). No force-push, no history rewrite, no merge.
• Ask before deciding these: adding a dependency, changing the public launch configuration schema beyond what is specified here, or dropping a platform from the CI matrix.
Definition of done
The task is finished when all of these hold on the head commit of m6b-native-debugger:
1.  Every job in the CI, Differential Conformance and MDL Lint Example workflows is green.
2.  A real-debugger CI job runs the live DAP tests against the pinned upstream commit with MDL_REQUIRE_DEBUGGER=1, and its log shows those tests passing, not skipped.
3.  Each defect in Phase 2 has a regression test that failed before its fix, or a written disposition explaining why it was not fixed.
4.  npm run build, npm run lint:codebase, node scripts/test-release-guards.mjs, npm test, npm run test:integration, npm run package and node scripts/verify-package-contents.mjs all pass locally.
5.  docs/evidence/M6B/REPORT.md, docs/STATUS.md and README.md state only what hosted CI has demonstrated, with run URLs.
6.  The final report in the format given under "Working method" is delivered.
Phase 1: make CI pass and make it test the debugger
Do this phase first and push it alone, so the remaining work is developed against a green baseline.
1.1 VSIX allowlist rejects the new bundle (certain failure)
packages/vscode-mdl/build.mjs now emits dist/debugAdapter.js and .vscodeignore does not exclude it, so the VSIX holds 14 entries. scripts/verify-package-contents.mjs allows 13. Step "Package VSIX and smoke test standalone packages" in all four build-and-test jobs, and "Verify package contents allowlists" in release.yml, fail with:
Error: [VSIX] Unexpected archive entry not in allowlist: extension/dist/debugAdapter.js
Fix:
• In scripts/verify-package-contents.mjs, add extension/dist/debugAdapter.js to the VSIX required list and an exact-match pattern to the allowlist (next to the server.js pattern at line 121).
• Add the same path to required in scripts/smoke-vsix.mjs.
• In packages/vscode-mdl/test/unit.test.ts (the test starting at line 126), add dist/debugAdapter.js to the bundle scan and packages/mdl-debug-adapter/src to firstPartyDirs.
• Extend scripts/test-release-guards.mjs with a case proving a VSIX that lacks debugAdapter.js is rejected.
1.2 No hosted job runs the debugger
.github/workflows/ci.yml and release.yml are unchanged by this PR and nothing sets MDL_REQUIRE_DEBUGGER. In every existing job, 2 of the 3 tests in packages/mdl-debug-adapter/test/dap.test.ts skip, and the VS Code test in suite.test.ts (line 584) hits a bare return, which Mocha reports as a pass. The bundled dist/debugAdapter.js is never executed by any gate.
Fix:
• Add a real-debugger job to ci.yml and release.yml, modelled on real-listener (same OS and Racket matrix, same pinned actions). Check out quaat/mdl-racket at c2cb6a3f809f4f1943296a57d1146373420c1214 into .cache/corpora/mdl_racket_debugger. Set MDL_CI_STRICT, MDL_REQUIRE_RACKET and MDL_REQUIRE_DEBUGGER to "1" and MDL_RACKET_DIR to that checkout.
• Job steps: build; npm test --workspace=packages/mdl-runtime --workspace=packages/mdl-debug-adapter; node scripts/verify-examples.mjs; on the Linux CS row also xvfb-run -a npm run test:integration and npm run package && xvfb-run -a node scripts/smoke-vsix.mjs.
• Replace the developer-machine default ../mdl-racket/.cache/m6b-worktree (dap.test.ts:9, suite.test.ts:588) with <repo>/.cache/corpora/mdl_racket_debugger.
• In suite.test.ts, change the test to async function () and call this.skip() where it now returns, so a skipped run is reported as skipped.
• Extend packages/vscode-mdl/test/integration/packaged-vsix-runner.ts so that, with MDL_REQUIRE_DEBUGGER=1, it starts a debug session against the installed VSIX and observes stopped and termination. This is the only gate that proves the shipped bundle works.
• Add examples/07-debugger to scripts/verify-examples.mjs behind MDL_REQUIRE_DEBUGGER=1: drive DapSession over both rec.mdl and main.mud, assert a breakpoint stop and exit code 0.
• Add top-level permissions: contents: read to ci.yml, as release.yml already has.
1.3 The VS Code debug test is fragile
suite.test.ts:584-667 arms two 15 s timers inside the suite's 20 s Mocha timeout, never clears them on failure (they reject later, unhandled), and leaves the session running if an assertion throws.
Fix: set an explicit this.timeout(...) sized to a measured cold start on CI, keep the internal timers below it, clear both timers and call vscode.debug.stopDebugging() in finally. Do the same timing review for dap.test.ts, whose suite timeout is 20 s against a 15 s runtime start timeout.
If the live tests fail on a matrix row because of runtime behavior, do not patch around it silently: record the failure, mark the gate FAIL or BLOCKED, and write the upstream proposal.
Phase 2: defects to fix
Sixteen defects, in priority order within each group. "Reproduced" means the compiled adapter CLI showed the behavior against a scripted stand-in runtime; "by reading" means it follows from the source and still needs its failing test written first. Line numbers refer to commit 3810cee.
2A. Trust boundary and launch validation
D1. entryFile silently overrides the validated program (reproduced). dap.ts:102 reads launchArgs.entryFile ?? launchArgs.program, and debug.ts:116 spreads the whole launch.json object into the sanitized configuration. A workspace can set both keys: the saved-source and trust checks run on program, the runtime executes entryFile. Fix: the adapter accepts program only; resolveDebugConfigurationWithSubstitutedVariables builds a new object from an explicit key allowlist (type, request, name, program, rootDir, mode, stopOnEntry, plus the injected racketPath and mdlRacketPath) instead of spreading.
D2. The debug path skips the checks the run path enforces (by reading). mdl.runCurrentFile and mdl.runProject in runtime/index.ts canonicalize the root, require the entry file inside it (readFirstLineWithinRoot) and validate the working directory (validateExecutionDirectory). debug.ts only calls path.resolve. The scheme check at debug.ts:74 is vacuous, because vscode.Uri.file(...) always yields file:. Fix: reuse the same helpers from runtime/config.ts; reject a program outside the canonical rootDir, a rootDir that is not a directory, and a non-local program, each with a clear message.
D3. A test hook leaked into shipped code (by reading). debug.ts:124-126 falls back to process.env.MDL_RACKET_DIR for the runtime collection path. No other feature honors that variable, and the tests already set mdl.runtime.mdlRacketPath. Fix: delete the fallback; readUserScopedRuntimeConfig() is the only source.
D4. Adapter launch depends on inherited environment (risk, not reproduced). debug.ts:146 spawns process.execPath with the script path and relies on the extension host exporting ELECTRON_RUN_AS_NODE. Fix: pass { env: { ELECTRON_RUN_AS_NODE: "1" } } in the DebugAdapterExecutable options and confirm on both VS Code versions the release workflow tests (1.90.2 and 1.96.4).
2B. Adapter and client robustness
D5. One malformed runtime message kills the adapter (reproduced). debugProtocol.ts:466 casts any frame to DebugProtocolEvent, and :258 casts breakpoints, with no validation. A frame {"event":"breakpoint"} throws a TypeError in dap.ts (the breakpoint case, around line 338) inside the stdout handler and the adapter exits with code 1. Fix: add validators in debugProtocol.ts in the style of validateCapabilities and validateEvalResult in protocol.ts, covering capabilities, every event, breakpoints, frames, scopes and variables. Drop invalid frames with a stderr output event. Wrap listener dispatch in emitEvent so a throwing listener cannot escape into the stream handler.
D6. Any adapter message over 1 MiB kills the adapter (reproduced). cli.ts:6 encodes outbound DAP messages with encodeFrame, whose default cap is the 1 MiB request limit, while inbound runtime frames may be 4 MiB. Upstream emits each program write as a single output event (mdl/debug-protocol.rkt:94-96), so one large PRINC is enough. Reproduced with a 1.5 MiB output event: RequestTooLargeError, exit code 1. Fix: split output text into bounded chunks (64 KiB is ample) without splitting a surrogate pair, encode outbound messages with MAX_FRAME_BYTES, and make sendMessage report instead of throw.
D7. Protocol negotiation is not enforced (reproduced). debugProtocol.ts:232 rejects only debugSupported === false. A runtime that omits the flag and advertises only version 9.9 is accepted. Fix: require debugSupported === true, debugProtocolVersions containing DEBUG_PROTOCOL_VERSION, and a matching protocolVersion in the reply, as listener.ts:320-327 does; otherwise fail with INCOMPATIBLE_RUNTIME and kill the process.
D8. One unanswered request freezes the session, including Stop (reproduced). Only initialize and terminate have timeouts; sendRpc (debugProtocol.ts:410) waits forever. cli.ts:16 runs requests strictly in sequence, so a stackTrace that never returns blocks disconnect behind it (no response after 6 s in the reproduction). A rejected link would also poison the chain for good. Fix: give every RPC a default timeout, configurable through MdlDebugClientOptions; handle disconnect, terminate and pause outside the queue so they always run; add a catch to the chain.
D9. Process cleanup is weaker than ADR-0024 states (reproduced in part). Three gaps:
• forceKill (debugProtocol.ts:364) signals only the direct child although the process is spawned detached; a grandchild survived disconnect in the reproduction. Use processAdapter.killProcessTree, as listener.ts:784 does.
• cli.ts reacts only to stdin end. Add SIGTERM, SIGINT, SIGHUP and uncaught-error handlers that dispose the session before exiting. Upstream c2cb6a3 does exit on stdin EOF (debug-protocol.rkt:288-290), so this is defense in depth for a hung or older runtime.
• DEBUG_TERMINATE_TIMEOUT_MS is 2 s and the runtime itself waits up to 2.0 s before answering terminate (debug-protocol.rkt:274). The two race, and doTerminate signals the process the moment the reply arrives, so the reported exit code flips between 0 and 1. Fix: timeout comfortably above the runtime's wait, then a short grace period for natural exit before any signal.
Also treat a spawn error as exited; today that path waits the full 3 s kill timeout.
D10. The first error most users will see is a raw Racket trace (reproduced). Released MDL-Racket has no mdl/debug-protocol, so launch fails with Debug runtime exited (code=1, ...): standard-module-name-resolver: collection not found .... Fix: map this case to one actionable sentence naming the required runtime and the mdl.runtime.mdlRacketPath setting, and report debugger support in probeRuntime and MDL: Check Runtime Installation next to listenerSupported.
2C. DAP conformance
D11. initialized is sent before the adapter can accept breakpoints (reproduced). dap.ts:97 emits initialized inside the initialize handler, but setBreakpoints needs the client that only launch creates; sent first, it fails with "Debug session has not been launched". It works today only because VS Code happens to send launch first. Fix: emit initialized after client.launch() succeeds, before the launch response.
D12. Variables are silently cut at 100 (reproduced). The runtime returns totalVariables (500 in the reproduction); dap.ts:231-238 drops it and sends 100 items with no paging hint. Globals come from a hash iteration upstream, so a user's own global, such as G-VAL in example 07, may not be among them. Fix in the adapter only: walk the runtime's pages up to a documented cap, sort named scopes by name, and append an explicit "N more not shown" entry when capped.
D13. exited can be sent twice (reproduced). dap.ts:349 forwards the runtime's exited; if the process then ends without terminated, dap.ts:133 sends exited again. Fix: track it with its own flag, as terminated already is.
D14. setBreakpoints can return a misaligned array (by reading). DAP requires one result per requested breakpoint, in order. dap.ts:153-171 drops entries without a numeric line and trusts the runtime's count. A missing source.path is forwarded as an empty string. Fix: return an error for a missing path, and build the response by index, marking any entry the runtime did not answer as unverified with a message.
D15. Source paths may not round-trip on symlinked workspaces (likely, test first). Upstream canonicalizes sources with normalize-path (mdl/debug.rkt:42-49), which resolves symlinks; the adapter sends those paths straight back. On macOS, where /tmp and /var are symlinks, frames and breakpoints may point at a second copy of the file. Write the test with a symlinked temp directory first. If it fails, keep a map from canonical path to the client's path and translate outbound; if it passes, record that and change nothing.
D16. "All" is mistranslated (by reading). DAP uses levels: 0 and count: 0 to mean "everything". Upstream returns zero frames for levels 0 (debug.rkt:324-325). Fix: map 0 or absent to the adapter's bounded maximum.
Phase 3: tests to add
The 482-line MdlDebugClient has no unit test, and DapSession has one that never reaches a runtime. Both already expose the seams needed: ProcessAdapter in the client constructor and DebugClientFactory in the session constructor.
Add two offline suites that run in plain npm test on every OS:
• packages/mdl-runtime/test/debugProtocol.test.ts, driving MdlDebugClient through a fake ProcessAdapter that scripts runtime frames.
• New cases in packages/mdl-debug-adapter/test/dap.test.ts, driving DapSession through a fake client, plus at least one test that spawns the built CLI and speaks DAP over stdio.
Minimum cases, one per defect:
Defect
Assertion
D1
A launch carrying both program and entryFile debugs program; unknown launch keys never reach the runtime
D5
Malformed events, breakpoints, frames and variables are dropped and reported; the session stays alive
D6
A 3 MiB output arrives as ordered chunks whose concatenation equals the input; no exception
D7
Missing flag, wrong version list and wrong reply version each yield INCOMPATIBLE_RUNTIME and a killed process
D8
A request that is never answered times out; disconnect sent behind it completes promptly
D9
Termination calls killProcessTree; SIGTERM to the CLI disposes the session; a clean terminate reports exit code 0 every time
D10
A "collection not found" exit produces the actionable message
D11
No initialized event before a successful launch; exactly one after
D12
500 variables across pages are all returned, sorted; the cap adds the marker entry
D13
Exactly one exited and one terminated in every exit ordering
D14
Response length and order match the request; missing source.path is an error
D16
levels: 0 and count: 0 return the bounded maximum
For the VS Code layer, replace the Restricted Mode check in restricted.test.ts. It currently instantiates MdlDebugConfigurationProvider from the development tree, which says nothing about the installed extension. Assert instead that vscode.debug.startDebugging(...) resolves false and that no debug session starts. Add trusted-mode cases for D2 and D3.
Extend the two live tests with one assertion each that the offline fakes cannot give: frame and breakpoint source paths equal the paths the client sent (D15), and Globals contains G-VAL (D12).
Phase 4: maintainability and documentation
M1. One #lang mdl detector. Three exist with different regular expressions: detectDebugModeFromFile (dap.ts:54), detectExecutionMode (vscode-mdl/src/runtime/config.ts:54) and LANG_MDL_RE (vscode-mdl/src/langDetect.ts:3). The adapter's version reads the whole file unbounded and guesses from the extension when the read fails. Export a single function from @mdl-tools/runtime that takes a first line, have the VS Code layer resolve mode with its bounded reader and pass it explicitly, and make the adapter's fallback a bounded read that returns an error on failure.
M2. Program input is not wired. MdlDebugClient.inputResponse is never called and the event union has no input-request event, so a debugged program that reads from standard input waits forever. Do not build a feature for this. Add it to ADR-0025 and to "Unsupported" in docs/DEBUGGING-MDL.md and README.md, and keep or remove the dead method consistently with that text.
M3. ADRs that disagree with the code. ADR-0023 lists a source request and a --stdio flag; neither exists. ADR-0024 promises process-tree cleanup on terminate, disconnect and deactivate; after D9 make the text match what is tested. docs/DEBUGGER-PROTOCOL.md shows args on launch, which the client never sends. Correct the documents; do not add code to match them.
M4. Evidence must match what ran. docs/STATUS.md and README.md mark M6B and M6A as PASS while both PRs are open and no hosted job has run the debugger. docs/evidence/M6B/REPORT.md cites commands under /home/thomas/..., omits verify-package-contents.mjs, and has no per-gate table although docs/tasks/M6B-native-debugger.md names gates G01-G27. STATUS.md cites 25cf1f4, not the head. Rewrite the report as a gate table with hosted run URLs, set anything not run on hosted CI to NOT RUN, and add this review's findings and their dispositions to docs/evidence/M6B/REVIEW.md as a second review round.
M5. The adapter package's status is ambiguous. CHANGELOG.md advertises an mdl-debug-adapter CLI, but the package has no README or LICENSE, is not packed by the release workflow and has no allowlist. For 0.7.0, state in the changelog that the adapter ships only inside the VSIX. Do not add a release artifact.
M6. Activation is broader than needed. onDebugInitialConfigurations (vscode-mdl/package.json:22) activates the extension whenever any debug configuration is first created, for any language. The static initialConfigurations already cover that case. Remove the event and keep onDebugResolve:mdl and onDebug:mdl; confirm F5 on an MDL file with no launch.json still works.
M7. Small cleanups.
• ensureSavedIfDirty says "Save and Run" during a debug launch, and the loop prompts for every dirty MDL file, including ones outside rootDir. Use debug wording and limit the loop to files under rootDir.
• scripts/smoke-vsix.mjs shells out to python3 to list the archive; import listZipEntries from verify-package-contents.mjs instead.
• Error strings in protocol.ts say "Listener frame" even when the debugger uses the parser. Make them neutral, and update any test that matches the text.
Follow-ups to record, not to do here. Write these into docs/tasks/ as open items: the three real-* jobs and their copies in release.yml largely repeat one another and could share a composite action; typecheck and lint:codebase are the same regex-based script and the project has no AST linter; a frame over 4 MiB resets the parser without ending the session.
Working method
1.  Start with a short implementation plan that maps each item (1.1-1.3, D1-D16, Phase 3, M1-M7) to the files it touches. Flag anything you disagree with before coding, with the evidence.
2.  Reproduce before fixing. For 1.1, run the commands below and see the allowlist error. For each defect, the failing test is the reproduction.
3.  Work in phase order. Push Phase 1 alone and wait for hosted CI before starting Phase 2.
4.  After every commit that touches source, run the local gate. After every push, read the hosted results for every job; do not infer them.
5.  If hosted CI fails, read the failing step's log, fix the cause, and say what it was. Never re-run a job hoping for a different result, and never mark a flaky test as skipped.
6.  If you cannot fix an item, leave it, record why in docs/evidence/M6B/REVIEW.md, and report it as open.
Local gate, from the repository root (Node 22, then once on Node 20 before the final push):
npm ci
npm run fetch-corpora
npm run build
npm run lint:codebase && node scripts/test-release-guards.mjs
MDL_CI_STRICT=1 npm test
npm run test:integration            # Linux: prefix with xvfb-run -a
npm run package && node scripts/verify-package-contents.mjs
node scripts/smoke-vsix.mjs         # Linux: prefix with xvfb-run -a
Live debugger gate, with Racket installed:
git clone https://github.com/quaat/mdl-racket .cache/corpora/mdl_racket_debugger
git -C .cache/corpora/mdl_racket_debugger checkout c2cb6a3f809f4f1943296a57d1146373420c1214
export MDL_RACKET_DIR="$PWD/.cache/corpora/mdl_racket_debugger"
export MDL_REQUIRE_RACKET=1 MDL_REQUIRE_DEBUGGER=1
npm test --workspace=packages/mdl-runtime --workspace=packages/mdl-debug-adapter
node scripts/verify-examples.mjs
npm run test:integration
The extra checkout under .cache/corpora/ follows the real-listener job's precedent. Never edit the corpora that npm run fetch-corpora places there.
Final report, as your closing message and appended to docs/evidence/M6B/REPORT.md:
• A table with one row per item (1.1-1.3, D1-D16, M1-M7): status (FIXED, NOT REPRODUCED, DEFERRED, BLOCKED), commit hash, and the test that covers it.
• The hosted run URL and result of every CI job on the final head commit.
• Skipped-test counts per job, with the reason for each skip.
• Anything you changed that this document did not ask for, and why.
• Open questions for the maintainer.
Appendix: basis and limits of the review
The findings come from reading every file PR #7 changes at 3810cee, reading upstream mdl/debug-protocol.rkt and mdl/debug.rkt at c2cb6a3, and running what could be run offline. Treat anything below marked "not verified" as a claim to check, not a fact.
Finding
How it was established
1.1 allowlist failure
A 14-entry archive with the PR's file names was passed to the real verify-package-contents.mjs; it threw the error quoted in 1.1. The 13-entry archive passed the VSIX check
1.2 skipped tests
dap.test.js was run under each CI job's environment variables: 1 passing, 2 skipped every time
D1, D5-D13
The compiled packages/mdl-debug-adapter/out/src/cli.js was driven over stdio DAP against a scripted Node stand-in for the runtime
D2, D3, D14, D16, M1-M7
Source reading only
D4, D15
Reasoned risks; no reproduction
Passed locally: verifyReleaseVersion (all packages and lockfile at 0.7.0), test-release-guards.mjs, test-publish-release.mjs, test-provenance.mjs, and the forbidden-API and raw-any scan from lint-codebase.mjs (0 violations). mdl-runtime and mdl-debug-adapter compile cleanly.
Not verified:
• The live status of the PR's hosted checks. The Checks page could not be loaded during the review, so 1.1 is a prediction from the local reproduction.
• npm ci, the full build, vscode-mdl type-checking, unit tests of other packages, and all VS Code integration tests. The review environment had no registry access.
• Compilation used TypeScript 6.0.3; the repository pins 7.0.2.
• No Racket was available, so no test ran against the real runtime. D9's signal-handling gap and D6's large-write trigger rely on reading upstream source.