import { CstNode, LineIndex, decodeMdlStringLiteral, parse } from "@mdl-tools/syntax";
import { MdlRuntimeRunner, RunningSession } from "./runner";
import {
  ExecutionMode,
  ExecutionOutcome,
  RuntimeConfig,
  TestCaseInfo,
  TestCaseResult,
  TestMarkerParseResult,
  TestSuiteResult,
  TestSuiteStatus,
} from "./types";

export const DEFAULT_TEST_TIMEOUT_MS = 30_000;
export const MAX_STATIC_DISCOVERED_TESTS = 500;

const ZERO_ARG_ARGLIST_KEYWORDS = new Set([
  "OPTIONAL",
  "OPT",
  "AUX",
  "EXTRA",
  "TUPLE",
  "ARGS",
  "CALL",
  "NAME",
  "ACT",
  "BIND",
]);

function nonTrivia(node: CstNode): CstNode[] {
  return node.children.filter((c) => c.kind !== "Comment" && c.kind !== "LangLine");
}

function unquoteString(node: CstNode): string | undefined {
  if (node.kind !== "String" || node.token?.kind !== "string") return undefined;
  return decodeMdlStringLiteral(node.token.text);
}

function isZeroArgDefineArglist(elems: CstNode[]): boolean {
  let argList: CstNode | undefined;
  if (elems[2]?.kind === "List") {
    argList = elems[2];
  } else if (elems[2]?.kind === "Atom" && elems[3]?.kind === "List") {
    argList = elems[3];
  }
  if (!argList) return false;
  const argElems = nonTrivia(argList);
  if (argElems.length === 0) return true;
  const firstKw = unquoteString(argElems[0]);
  return firstKw !== undefined && ZERO_ARG_ARGLIST_KEYWORDS.has(firstKw);
}

export interface StaticDiscoveryResult {
  tests: TestCaseInfo[];
  truncated: boolean;
  duplicateNames: string[];
  skippedNonZeroArg: string[];
}

/**
 * Statically discover MDL test definitions without evaluating code:
 * - `<DEFINE TEST-... () ...>` (zero-argument callable candidate; `candidateKind: "define-test"`)
 * - `<DEFTEST "name" ...>` (static candidate convention only, not a native runtime primitive; `candidateKind: "static-candidate"`)
 */
export function discoverTestsStaticDetailed(
  source: string,
  filePath: string
): StaticDiscoveryResult {
  const doc = parse(source);
  if (doc.tooLarge) {
    return { tests: [], truncated: true, duplicateNames: [], skippedNonZeroArg: [] };
  }
  const lineIndex = new LineIndex(source);
  const results: TestCaseInfo[] = [];
  const seenNames = new Map<string, number>();
  const duplicateNameSet = new Set<string>();
  const skippedNonZeroArg: string[] = [];
  let truncated = false;

  const pushCandidate = (entry: TestCaseInfo): void => {
    const firstIdx = seenNames.get(entry.name);
    if (firstIdx !== undefined) {
      duplicateNameSet.add(entry.name);
      results[firstIdx].duplicate = true;
      entry.duplicate = true;
    } else {
      seenNames.set(entry.name, results.length);
    }
    results.push(entry);
  };

  for (const top of nonTrivia(doc)) {
    if (results.length >= MAX_STATIC_DISCOVERED_TESTS) {
      truncated = true;
      break;
    }
    if (top.kind !== "Form") continue;
    const elems = nonTrivia(top);
    if (elems.length < 2) continue;
    const head = elems[0];
    if (head.kind !== "Atom" || head.token?.kind !== "atom") continue;
    const headName = head.token.pname;

    if (headName === "TEST-REGISTER" && elems.length >= 3) {
      const name = unquoteString(elems[1]);
      if (name !== undefined && name.length > 0) {
        const pos = lineIndex.positionAt(top.start);
        pushCandidate({
          id: `${filePath}::${name}`,
          name,
          kind: "test-register",
          candidateKind: "test-register",
          filePath,
          line: pos.line + 1,
          column: pos.character + 1,
        });
      }
    } else if (headName === "DEFTEST") {
      const name = unquoteString(elems[1]);
      if (name !== undefined && name.length > 0) {
        const pos = lineIndex.positionAt(top.start);
        pushCandidate({
          id: `${filePath}::${name}`,
          name,
          kind: "deftest",
          candidateKind: "static-candidate",
          filePath,
          line: pos.line + 1,
          column: pos.character + 1,
        });
      }
    } else if (headName === "DEFINE") {
      const fnAtom = elems[1];
      if (fnAtom.kind === "Atom" && fnAtom.token?.kind === "atom") {
        const fnName = fnAtom.token.pname;
        if (fnName.startsWith("TEST-")) {
          if (!isZeroArgDefineArglist(elems)) {
            skippedNonZeroArg.push(fnName);
            continue;
          }
          const pos = lineIndex.positionAt(top.start);
          pushCandidate({
            id: `${filePath}::${fnName}`,
            name: fnName,
            kind: "define-test",
            candidateKind: "define-test",
            filePath,
            line: pos.line + 1,
            column: pos.character + 1,
          });
        }
      }
    }
  }

  return {
    tests: results,
    truncated,
    duplicateNames: Array.from(duplicateNameSet),
    skippedNonZeroArg,
  };
}

export function discoverTestsStatic(source: string, filePath: string): TestCaseInfo[] {
  return discoverTestsStaticDetailed(source, filePath).tests;
}

/**
 * Parse legacy v1 (`MDL-TEST-PASS`, `MDL-TEST-FAIL <name>: <msg>`, `MDL-TEST-SKIP`)
 * and unambiguous v2 (`MDL-TEST-V2 <json>`) test result markers from stdout.
 *
 * Note: In legacy v1 `MDL-TEST-FAIL <name>: <message>`, `<name>` cannot reliably
 * contain a colon because the first `:` separates name and message. Use
 * `MDL-TEST-V2 {"name":...,"status":"failed","message":...}` when test names
 * may contain colons or special characters.
 */
export function parseTestMarkers(stdout: string): TestMarkerParseResult {
  const cases: TestCaseResult[] = [];
  const malformedLines: string[] = [];
  const duplicateNames: string[] = [];
  const seen = new Set<string>();

  const recordCase = (entry: TestCaseResult): void => {
    if (seen.has(entry.name)) {
      duplicateNames.push(entry.name);
    } else {
      seen.add(entry.name);
    }
    cases.push(entry);
  };

  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("MDL-TEST-")) continue;

    if (trimmed.startsWith("MDL-TEST-V2")) {
      const rest = trimmed.slice("MDL-TEST-V2".length).trim();
      if (rest.length === 0) {
        malformedLines.push(trimmed);
        continue;
      }
      try {
        const parsed = JSON.parse(rest) as unknown;
        if (
          parsed &&
          typeof parsed === "object" &&
          !Array.isArray(parsed)
        ) {
          const obj = parsed as Record<string, unknown>;
          const name = obj.name;
          const status = obj.status;
          const message = obj.message;
          if (
            typeof name === "string" &&
            name.trim().length > 0 &&
            (status === "passed" || status === "failed" || status === "skipped") &&
            (message === undefined || typeof message === "string")
          ) {
            recordCase({
              name,
              status,
              ...(message !== undefined ? { message } : {}),
            });
            continue;
          }
        }
      } catch {
        // Fall through to malformedLines
      }
      malformedLines.push(trimmed);
      continue;
    }

    const passMatch = /^MDL-TEST-PASS\s+(.+)$/.exec(trimmed);
    if (passMatch) {
      const name = passMatch[1].trim();
      if (name.length > 0) {
        recordCase({ name, status: "passed" });
        continue;
      }
    }
    const failMatch = /^MDL-TEST-FAIL\s+([^:]+):\s*(.*)$/.exec(trimmed);
    if (failMatch) {
      const name = failMatch[1].trim();
      if (name.length > 0) {
        recordCase({
          name,
          status: "failed",
          message: failMatch[2].trim(),
        });
        continue;
      }
    }
    const skipMatch = /^MDL-TEST-SKIP\s+(.+)$/.exec(trimmed);
    if (skipMatch) {
      const name = skipMatch[1].trim();
      if (name.length > 0) {
        recordCase({ name, status: "skipped" });
        continue;
      }
    }
    malformedLines.push(trimmed);
  }

  return { cases, malformedLines, duplicateNames };
}

/**
 * Deterministic test suite aggregation contract:
 * - Every discovered test receives a terminal result (missing tests are failed).
 * - Duplicate discovered names, failed markers, missing tests, malformed markers,
 *   duplicate markers, output truncation, or non-zero exit prevent a "passed" suite.
 * - A run that discovers and reports zero tests returns "no-tests" (never "passed").
 */
export function aggregateTestSuite(
  discoveredNames: string[],
  outcome: ExecutionOutcome,
  parsed: TestMarkerParseResult
): { status: TestSuiteStatus; cases: TestCaseResult[]; missingTests: string[] } {
  const discoveredSeen = new Set<string>();
  const duplicateDiscovered = new Set<string>();
  for (const name of discoveredNames) {
    if (discoveredSeen.has(name)) {
      duplicateDiscovered.add(name);
    } else {
      discoveredSeen.add(name);
    }
  }

  const dupSet = new Set(parsed.duplicateNames);
  const cases: TestCaseResult[] = [];
  const emitted = new Set<string>();
  for (const c of parsed.cases) {
    if (emitted.has(c.name)) continue;
    emitted.add(c.name);
    if (duplicateDiscovered.has(c.name)) {
      cases.push({
        name: c.name,
        status: "failed",
        message: "Duplicate discovered test definition.",
      });
    } else if (dupSet.has(c.name)) {
      cases.push({
        name: c.name,
        status: "failed",
        message: "Duplicate test marker reported.",
      });
    } else {
      cases.push(c);
    }
  }
  const reportedNames = new Set(cases.map((c) => c.name));
  const missingTests: string[] = [];

  for (const name of discoveredSeen) {
    if (!reportedNames.has(name)) {
      missingTests.push(name);
      cases.push({
        name,
        status: "failed",
        message: "Test did not report a result.",
      });
    }
  }

  if (outcome.status === "cancelled") {
    return { status: "cancelled", cases, missingTests };
  }
  if (outcome.status === "timeout") {
    return { status: "timeout", cases, missingTests };
  }
  if (outcome.status === "infrastructure-failure") {
    return { status: "infrastructure-failure", cases, missingTests };
  }

  if (
    discoveredNames.length === 0 &&
    cases.length === 0 &&
    outcome.status === "success" &&
    !outcome.outputTruncated &&
    parsed.malformedLines.length === 0
  ) {
    return { status: "no-tests", cases, missingTests };
  }

  const anyFailedCase = cases.some((c) => c.status === "failed");
  const passed =
    outcome.status === "success" &&
    !outcome.outputTruncated &&
    parsed.malformedLines.length === 0 &&
    parsed.duplicateNames.length === 0 &&
    duplicateDiscovered.size === 0 &&
    missingTests.length === 0 &&
    !anyFailedCase;

  return {
    status: passed ? "passed" : "failed",
    cases,
    missingTests,
  };
}

export interface RunTestsRequest {
  filePath: string;
  workingDirectory: string;
  mode: ExecutionMode;
  runtime?: RuntimeConfig;
  env?: Record<string, string>;
  timeoutMs?: number;
  discoveredNames?: string[];
  onSession?: (session: RunningSession) => void;
}

export async function runMdlTests(
  req: RunTestsRequest,
  runner: MdlRuntimeRunner = new MdlRuntimeRunner()
): Promise<TestSuiteResult> {
  const session = runner.start({
    entryFile: req.filePath,
    workingDirectory: req.workingDirectory,
    mode: req.mode,
    runtime: req.runtime,
    env: req.env,
    timeoutMs: req.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS,
  });
  req.onSession?.(session);
  session.endStdin();
  const outcome = await session.done;
  const parsed = parseTestMarkers(outcome.stdout);
  const aggregated = aggregateTestSuite(req.discoveredNames ?? [], outcome, parsed);
  return {
    filePath: req.filePath,
    status: aggregated.status,
    outcome,
    cases: aggregated.cases,
    malformedLines: parsed.malformedLines,
    duplicateNames: parsed.duplicateNames,
    missingTests: aggregated.missingTests,
  };
}
