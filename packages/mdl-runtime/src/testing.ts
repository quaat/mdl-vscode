import { CstNode, LineIndex, parse } from "@mdl-tools/syntax";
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

function nonTrivia(node: CstNode): CstNode[] {
  return node.children.filter((c) => c.kind !== "Comment" && c.kind !== "LangLine");
}

function unquoteString(node: CstNode): string | undefined {
  if (node.kind !== "String" || node.token?.kind !== "string") return undefined;
  const raw = node.token.text;
  if (raw.length < 2) return undefined;
  return raw.slice(1, -1);
}

/**
 * Statically discover MDL test definitions without evaluating code:
 * - `<DEFTEST "name" ...>`
 * - `<DEFINE TEST-... () ...>`
 */
export function discoverTestsStatic(source: string, filePath: string): TestCaseInfo[] {
  const doc = parse(source);
  if (doc.tooLarge) return [];
  const lineIndex = new LineIndex(source);
  const results: TestCaseInfo[] = [];

  for (const top of nonTrivia(doc)) {
    if (results.length >= MAX_STATIC_DISCOVERED_TESTS) break;
    if (top.kind !== "Form") continue;
    const elems = nonTrivia(top);
    if (elems.length < 2) continue;
    const head = elems[0];
    if (head.kind !== "Atom" || head.token?.kind !== "atom") continue;
    const headName = head.token.pname;

    if (headName === "DEFTEST") {
      const name = unquoteString(elems[1]);
      if (name) {
        const pos = lineIndex.positionAt(top.start);
        results.push({
          id: `${filePath}::${name}`,
          name,
          kind: "deftest",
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
          const pos = lineIndex.positionAt(top.start);
          results.push({
            id: `${filePath}::${fnName}`,
            name: fnName,
            kind: "define-test",
            filePath,
            line: pos.line + 1,
            column: pos.character + 1,
          });
        }
      }
    }
  }

  return results;
}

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
 * - Any failed marker, missing test, malformed marker, duplicate marker,
 *   output truncation, or non-zero exit prevents a "passed" suite status.
 */
export function aggregateTestSuite(
  discoveredNames: string[],
  outcome: ExecutionOutcome,
  parsed: TestMarkerParseResult
): { status: TestSuiteStatus; cases: TestCaseResult[]; missingTests: string[] } {
  const dupSet = new Set(parsed.duplicateNames);
  const cases: TestCaseResult[] = [];
  const emitted = new Set<string>();
  for (const c of parsed.cases) {
    if (emitted.has(c.name)) continue;
    emitted.add(c.name);
    if (dupSet.has(c.name)) {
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

  for (const name of discoveredNames) {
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

  const anyFailedCase = cases.some((c) => c.status === "failed");
  const passed =
    outcome.status === "success" &&
    !outcome.outputTruncated &&
    parsed.malformedLines.length === 0 &&
    parsed.duplicateNames.length === 0 &&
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
