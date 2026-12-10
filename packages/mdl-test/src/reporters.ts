import {
  NATIVE_TEST_PROTOCOL_VERSION,
  NativeTestOutcome,
  NativeTestSuiteResult,
  RuntimeCapabilities,
} from "@mdl-tools/runtime";

export const JSON_REPORT_SCHEMA_VERSION = 1;
export const MAX_SERIALIZED_REPORT_BYTES = 16 * 1024 * 1024;

export class ReportSizeLimitError extends Error {
  readonly code = "REPORT_SIZE_LIMIT_EXCEEDED";
  constructor(message: string) {
    super(message);
    this.name = "ReportSizeLimitError";
  }
}

export type JsonReportResult =
  | { ok: true; text: string }
  | { ok: false; text: string; exitCode: 3 };

export interface JsonTestReport {
  schemaVersion: number;
  framework: "native" | "legacy-markers";
  suiteId: string;
  workspaceRoot: string;
  protocolVersion?: string;
  runtime?: {
    racketVersion: string;
    vmKind: string;
    packageVersion?: string;
    testSupported?: boolean;
    testProtocolVersions?: string[];
  };
  inventory: Array<{
    file: string;
    name: string;
    registrationIndex?: number;
  }>;
  outcomes: NativeTestOutcome[];
  summary: NativeTestSuiteResult["summary"];
  completeness?: NativeTestSuiteResult["completeness"];
  abortedByCancellation: boolean;
  abortedByInfrastructure: boolean;
  exitCode: number;
}

/**
 * Strip characters forbidden in XML 1.0 (control chars except TAB, LF, CR)
 * and escape XML special characters (`&`, `<`, `>`, `"`, `'`).
 */
export function escapeXmlText(raw: string): string {
  let cleaned = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0d ||
      (code >= 0x20 && code <= 0xd7ff) ||
      (code >= 0xe000 && code <= 0xfffd)
    ) {
      cleaned += raw[i];
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < raw.length) {
      const low = raw.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        cleaned += raw[i] + raw[i + 1];
        i++;
      }
    }
  }
  return cleaned
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function runtimeMeta(caps?: RuntimeCapabilities): JsonTestReport["runtime"] {
  if (!caps) return undefined;
  return {
    racketVersion: caps.racketVersion,
    vmKind: caps.vmKind,
    packageVersion: caps.packageVersion,
    testSupported: caps.testSupported,
    testProtocolVersions: caps.testProtocolVersions,
  };
}

export function formatConsoleReport(result: NativeTestSuiteResult, framework: "native" | "legacy-markers"): string {
  const lines: string[] = [];
  lines.push(`MDL Test Suite (${framework}) — ${result.workspaceRoot}`);
  lines.push("");

  for (const o of result.outcomes) {
    const label = o.status.toUpperCase().padEnd(10);
    const loc = o.source?.line !== undefined ? ` (${o.identity.relativeFile}:${o.source.line})` : ` (${o.identity.relativeFile})`;
    lines.push(`  ${label} ${o.identity.testName}${loc} [${o.durationMs}ms]`);
    if (o.status !== "passed") {
      if (o.message) lines.push(`             message: ${o.message}`);
      if (o.expected !== undefined) {
        lines.push(`             expected${o.expectedTruncated ? " (truncated)" : ""}: ${o.expected}`);
      }
      if (o.actual !== undefined) {
        lines.push(`             actual${o.actualTruncated ? " (truncated)" : ""}: ${o.actual}`);
      }
      if (o.cleanupError) {
        lines.push(`             cleanupError: ${o.cleanupError}`);
      }
      if (o.outputOmitted && !o.stdout && !o.stderr) {
        lines.push("             output: [omitted]");
      }
    }
  }

  const s = result.summary;
  lines.push("");
  lines.push(
    `Summary: total=${s.total}, passed=${s.passed}, failed=${s.failed}, skipped=${s.skipped}, errors=${s.errors}, timeouts=${s.timeouts}, cancelled=${s.cancelled}, missing=${s.missing}, stale=${s.stale}, infra=${s.infrastructureFailures} (${s.durationMs}ms)`
  );
  return lines.join("\n") + "\n";
}

function estimateVariableFieldBytes(result: NativeTestSuiteResult): number {
  let chars = 0;
  for (const o of result.outcomes) {
    chars += o.stdout.length + o.stderr.length;
    chars += o.message?.length ?? 0;
    chars += o.expected?.length ?? 0;
    chars += o.actual?.length ?? 0;
    chars += o.cleanupError?.length ?? 0;
  }
  const c = result.completeness;
  if (c) {
    chars += (c.unreadablePaths.length + c.encodingErrors.length + c.runtimeDiscoveryFailures.length + c.duplicateIdentities.length) * 128;
  }
  return chars * 3;
}

function capStr(s: string | undefined, maxLen: number): string | undefined {
  if (s === undefined) return undefined;
  return s.length <= maxLen ? s : s.slice(0, maxLen);
}

export function formatJsonReportSafe(
  result: NativeTestSuiteResult,
  framework: "native" | "legacy-markers",
  exitCode: number,
  maxBytes: number = MAX_SERIALIZED_REPORT_BYTES
): JsonReportResult {
  const report: JsonTestReport = {
    schemaVersion: JSON_REPORT_SCHEMA_VERSION,
    framework,
    suiteId: result.planId,
    workspaceRoot: result.workspaceRoot,
    protocolVersion: framework === "native" ? NATIVE_TEST_PROTOCOL_VERSION : undefined,
    runtime: runtimeMeta(result.runtime),
    inventory: result.outcomes.map((o) => ({
      file: o.identity.relativeFile,
      name: o.identity.testName,
      registrationIndex: o.registrationIndex,
    })),
    outcomes: result.outcomes,
    summary: result.summary,
    ...(result.completeness ? { completeness: result.completeness } : {}),
    abortedByCancellation: result.abortedByCancellation,
    abortedByInfrastructure: result.abortedByInfrastructure,
    exitCode,
  };

  // Avoid large pretty-printed intermediate allocations when raw fields already approach maxBytes
  if (estimateVariableFieldBytes(result) < maxBytes) {
    const serialized = JSON.stringify(report, null, 2) + "\n";
    if (Buffer.byteLength(serialized, "utf8") <= maxBytes) {
      return { ok: true, text: serialized };
    }
  }

  const compactOutcomes = report.outcomes.map((o) => {
    const outTrunc = o.stdout.length > 1024 || o.stderr.length > 1024;
    const msgTrunc = o.message !== undefined && o.message.length > 2048;
    const expTrunc = o.expected !== undefined && o.expected.length > 2048;
    const actTrunc = o.actual !== undefined && o.actual.length > 2048;
    const clnTrunc = o.cleanupError !== undefined && o.cleanupError.length > 1024;
    const diagTrunc = msgTrunc || expTrunc || actTrunc || clnTrunc;
    return {
      ...o,
      message: capStr(o.message, 2048),
      expected: capStr(o.expected, 2048),
      actual: capStr(o.actual, 2048),
      cleanupError: capStr(o.cleanupError, 1024),
      expectedTruncated: o.expectedTruncated || expTrunc || undefined,
      actualTruncated: o.actualTruncated || actTrunc || undefined,
      ...(diagTrunc ? { diagnosticTruncated: true } : {}),
      stdout: o.stdout.slice(0, 1024),
      stderr: o.stderr.slice(0, 1024),
      outputTruncated: o.outputTruncated || outTrunc,
    };
  });
  const compactJson = JSON.stringify({ ...report, outcomes: compactOutcomes }, null, 2) + "\n";
  if (Buffer.byteLength(compactJson, "utf8") <= maxBytes) {
    return { ok: true, text: compactJson };
  }

  // F-24: Preserve COMPLETE inventory, completeness, identities, outcomes, and summary.
  // Never silently drop inventory or completeness entries; if even compacted JSON exceeds maxBytes,
  // fail explicitly with REPORT_SIZE_LIMIT_EXCEEDED and exit code 3.
  const strippedOutcomes = report.outcomes.map((o) => {
    const msgTrunc = o.message !== undefined && o.message.length > 256;
    const expTrunc = o.expected !== undefined && o.expected.length > 256;
    const actTrunc = o.actual !== undefined && o.actual.length > 256;
    const clnTrunc = o.cleanupError !== undefined && o.cleanupError.length > 256;
    const diagTrunc = msgTrunc || expTrunc || actTrunc || clnTrunc;
    return {
      ...o,
      message: capStr(o.message, 256),
      expected: capStr(o.expected, 256),
      actual: capStr(o.actual, 256),
      cleanupError: capStr(o.cleanupError, 256),
      expectedTruncated: o.expectedTruncated || expTrunc || undefined,
      actualTruncated: o.actualTruncated || actTrunc || undefined,
      ...(diagTrunc ? { diagnosticTruncated: true } : {}),
      stdout: "",
      stderr: "",
      outputTruncated: o.outputTruncated || o.stdout.length > 0 || o.stderr.length > 0,
      ...(o.stdout.length > 0 || o.stderr.length > 0 || o.outputOmitted ? { outputOmitted: true } : {}),
    };
  });
  const strippedJson = JSON.stringify({ ...report, outcomes: strippedOutcomes }) + "\n";
  if (Buffer.byteLength(strippedJson, "utf8") <= maxBytes) {
    return { ok: true, text: strippedJson };
  }

  const errPayload = {
    schemaVersion: JSON_REPORT_SCHEMA_VERSION,
    framework,
    suiteId: capStr(result.planId, 128) ?? "unknown",
    workspaceRoot: capStr(result.workspaceRoot, 256) ?? ".",
    summary: result.summary,
    reportError: {
      code: "REPORT_SIZE_LIMIT_EXCEEDED",
      message: `Serialized test report exceeds ${maxBytes} byte limit across ${result.outcomes.length} outcomes.`,
      maxBytes,
      outcomeCount: result.outcomes.length,
    },
    abortedByCancellation: result.abortedByCancellation,
    abortedByInfrastructure: true,
    exitCode: 3,
  };
  return {
    ok: false,
    text: JSON.stringify(errPayload) + "\n",
    exitCode: 3,
  };
}

export function formatJsonReport(
  result: NativeTestSuiteResult,
  framework: "native" | "legacy-markers",
  exitCode: number,
  maxBytes: number = MAX_SERIALIZED_REPORT_BYTES
): string {
  const res = formatJsonReportSafe(result, framework, exitCode, maxBytes);
  if (!res.ok) {
    throw new ReportSizeLimitError(
      `Serialized test report exceeds ${maxBytes} byte limit across ${result.outcomes.length} outcomes.`
    );
  }
  return res.text;
}

/**
 * ADR-0034 Jenkins JUnit Plugin & dorny/test-reporter (`java-junit`) compatible XML.
 */
export function formatJunitReport(result: NativeTestSuiteResult, framework: "native" | "legacy-markers"): string {
  const s = result.summary;
  const failures = s.failed;
  const errors = s.errors + s.timeouts + s.cancelled + s.missing + s.stale + s.infrastructureFailures;
  const skipped = s.skipped;
  const totalTimeSec = (s.durationMs / 1000).toFixed(3);
  const suiteName = escapeXmlText(`mdl-test (${framework})`);

  const out: string[] = [];
  out.push('<?xml version="1.0" encoding="UTF-8"?>');
  out.push(
    `<testsuites name="${suiteName}" tests="${s.total}" failures="${failures}" errors="${errors}" skipped="${skipped}" time="${totalTimeSec}">`
  );
  out.push(
    `  <testsuite name="${suiteName}" tests="${s.total}" failures="${failures}" errors="${errors}" skipped="${skipped}" time="${totalTimeSec}">`
  );

  for (const o of result.outcomes) {
    const classname = escapeXmlText(o.identity.relativeFile);
    const name = escapeXmlText(o.identity.testName);
    const timeSec = (o.durationMs / 1000).toFixed(3);

    if (o.status === "passed") {
      if (o.stdout || o.stderr) {
        out.push(`    <testcase classname="${classname}" name="${name}" time="${timeSec}">`);
        if (o.stdout) {
          out.push(`      <system-out>${escapeXmlText(o.stdout)}</system-out>`);
        }
        if (o.stderr) {
          out.push(`      <system-err>${escapeXmlText(o.stderr)}</system-err>`);
        }
        out.push("    </testcase>");
      } else {
        out.push(`    <testcase classname="${classname}" name="${name}" time="${timeSec}" />`);
      }
      continue;
    }

    out.push(`    <testcase classname="${classname}" name="${name}" time="${timeSec}">`);
    if (o.status === "skipped") {
      const msg = escapeXmlText(o.message ?? "Skipped");
      out.push(`      <skipped message="${msg}" />`);
    } else if (o.status === "failed") {
      const msg = escapeXmlText(o.message ?? "Assertion failed");
      const detailParts: string[] = [];
      if (o.message) detailParts.push(o.message);
      if (o.expected !== undefined) detailParts.push(`Expected: ${o.expected}`);
      if (o.actual !== undefined) detailParts.push(`Actual: ${o.actual}`);
      if (o.source?.file) {
        detailParts.push(
          `At: ${o.source.file}${o.source.line !== undefined ? `:${o.source.line}` : ""}`
        );
      }
      const body = escapeXmlText(detailParts.join("\n"));
      out.push(`      <failure type="assertion" message="${msg}">${body}</failure>`);
    } else {
      const msg = escapeXmlText(o.message ?? o.status);
      const errType = escapeXmlText(o.status);
      const detailParts: string[] = [];
      if (o.message) detailParts.push(o.message);
      if (o.source?.file) {
        detailParts.push(
          `At: ${o.source.file}${o.source.line !== undefined ? `:${o.source.line}` : ""}`
        );
      }
      if (o.stderr) detailParts.push(`Stderr:\n${o.stderr}`);
      const body = escapeXmlText(detailParts.join("\n"));
      out.push(`      <error type="${errType}" message="${msg}">${body}</error>`);
    }
    if (o.stdout) {
      out.push(`      <system-out>${escapeXmlText(o.stdout)}</system-out>`);
    }
    if (o.stderr) {
      out.push(`      <system-err>${escapeXmlText(o.stderr)}</system-err>`);
    }
    out.push("    </testcase>");
  }

  out.push("  </testsuite>");
  out.push("</testsuites>");
  return out.join("\n") + "\n";
}
