import { CstNode, LineIndex, parse } from "@mdl-tools/syntax";
import { MdlRuntimeRunner, RunningSession } from "./runner";
import {
  ExecutionMode,
  RuntimeConfig,
  TestCaseInfo,
  TestCaseResult,
  TestSuiteResult,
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

export function parseTestMarkers(stdout: string): TestCaseResult[] {
  const cases: TestCaseResult[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const passMatch = /^MDL-TEST-PASS\s+(.+)$/.exec(line);
    if (passMatch) {
      cases.push({ name: passMatch[1].trim(), status: "passed" });
      continue;
    }
    const failMatch = /^MDL-TEST-FAIL\s+([^:]+):\s*(.*)$/.exec(line);
    if (failMatch) {
      cases.push({
        name: failMatch[1].trim(),
        status: "failed",
        message: failMatch[2].trim(),
      });
      continue;
    }
    const skipMatch = /^MDL-TEST-SKIP\s+(.+)$/.exec(line);
    if (skipMatch) {
      cases.push({ name: skipMatch[1].trim(), status: "skipped" });
    }
  }
  return cases;
}

export interface RunTestsRequest {
  filePath: string;
  workingDirectory: string;
  mode: ExecutionMode;
  runtime?: RuntimeConfig;
  env?: Record<string, string>;
  timeoutMs?: number;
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
  const cases = parseTestMarkers(outcome.stdout);
  return {
    filePath: req.filePath,
    outcome,
    cases,
  };
}
