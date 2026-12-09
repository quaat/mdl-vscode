export const LISTENER_PROTOCOL_VERSION = "1.0";
export const MAX_HEADER_BYTES = 16 * 1024; // 16 KiB
export const MAX_REQUEST_BYTES = 1024 * 1024; // 1 MiB
export const MAX_FRAME_BYTES = 4 * 1024 * 1024; // 4 MiB
export const MAX_PENDING_INPUT_BYTES = 64 * 1024; // 64 KiB
export const MAX_PENDING_CONTROL_REQUESTS = 8;

export type ListenerState =
  | "starting"
  | "ready"
  | "evaluating"
  | "waiting-for-input"
  | "interrupting"
  | "stopping"
  | "stopped"
  | "failed";

const VALID_LISTENER_STATES = new Set<string>([
  "starting",
  "ready",
  "evaluating",
  "waiting-for-input",
  "interrupting",
  "stopping",
  "stopped",
  "failed",
]);

export function isValidListenerState(v: unknown): v is ListenerState {
  return typeof v === "string" && VALID_LISTENER_STATES.has(v);
}

export interface SourceDescriptor {
  uri?: string;
  version?: number;
  sourceName: string;
  startLine?: number;
  startColumn?: number;
  endLine?: number;
  endColumn?: number;
  saved?: boolean;
}

export interface ListenerCapabilities {
  packageVersion?: string;
  racketVersion?: string;
  racketVm?: string;
  protocolVersions: string[];
  persistentSession: boolean;
  supportedLoadModes: string[];
  structuredResults: boolean;
  structuredDiagnostics: boolean;
  interruptSupported: boolean;
  programInputSupported: boolean;
  requestCorrelatedInput?: boolean;
  limits?: Record<string, number>;
}

export interface ListenerEvalEntry {
  value: string;
  type: string;
  truncated?: boolean;
}

export interface ListenerStructuredError {
  stage: string;
  code: string;
  message: string;
  file?: string;
  line?: number;
  column?: number;
}

export interface ListenerEvalResult {
  status: "ok" | "error" | "interrupted" | "unsupported";
  results: ListenerEvalEntry[];
  error?: ListenerStructuredError;
  quit?: boolean;
  completedExpressions?: number;
}

export interface ListenerOutputEvent {
  event: "output";
  stream: "stdout" | "stderr";
  text: string;
  requestId?: string;
}

export interface ListenerWaitingForInputEvent {
  event: "waitingForInput";
  requestId?: string;
}

export interface ListenerStateEvent {
  event: "state";
  state: ListenerState;
}

export interface ListenerResponseMessage {
  id: string;
  ok: boolean;
  result?: Record<string, unknown>;
  error?: {
    code: string;
    message: string;
  };
}

export type ListenerIncomingMessage =
  | ListenerOutputEvent
  | ListenerWaitingForInputEvent
  | ListenerStateEvent
  | ListenerResponseMessage;

export interface FrameParseError {
  code: "INVALID_FRAME" | "FRAME_TOO_LARGE" | "HEADER_TOO_LARGE";
  message: string;
}

export class RequestTooLargeError extends Error {
  constructor(bytes: number, limit: number = MAX_REQUEST_BYTES) {
    super(`Protocol request payload (${bytes} bytes) exceeds ${limit}-byte limit.`);
    this.name = "RequestTooLargeError";
  }
}

export function validateCapabilities(raw: unknown): ListenerCapabilities | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (
    !Array.isArray(obj.protocolVersions) ||
    !obj.protocolVersions.every((v) => typeof v === "string") ||
    typeof obj.persistentSession !== "boolean" ||
    !Array.isArray(obj.supportedLoadModes) ||
    !obj.supportedLoadModes.every((v) => typeof v === "string") ||
    typeof obj.structuredResults !== "boolean" ||
    typeof obj.structuredDiagnostics !== "boolean" ||
    typeof obj.interruptSupported !== "boolean" ||
    typeof obj.programInputSupported !== "boolean"
  ) {
    return null;
  }

  let limits: Record<string, number> | undefined;
  if (obj.limits !== undefined) {
    if (!obj.limits || typeof obj.limits !== "object" || Array.isArray(obj.limits)) {
      return null;
    }
    limits = {};
    for (const [k, v] of Object.entries(obj.limits as Record<string, unknown>)) {
      if (typeof v !== "number" || !Number.isFinite(v)) return null;
      limits[k] = v;
    }
  }

  return {
    packageVersion: typeof obj.packageVersion === "string" ? obj.packageVersion : undefined,
    racketVersion: typeof obj.racketVersion === "string" ? obj.racketVersion : undefined,
    racketVm: typeof obj.racketVm === "string" ? obj.racketVm : undefined,
    protocolVersions: obj.protocolVersions,
    persistentSession: obj.persistentSession,
    supportedLoadModes: obj.supportedLoadModes,
    structuredResults: obj.structuredResults,
    structuredDiagnostics: obj.structuredDiagnostics,
    interruptSupported: obj.interruptSupported,
    programInputSupported: obj.programInputSupported,
    requestCorrelatedInput:
      typeof obj.requestCorrelatedInput === "boolean" ? obj.requestCorrelatedInput : undefined,
    limits,
  };
}

const VALID_EVAL_STATUSES = new Set(["ok", "error", "interrupted", "unsupported"]);

export function validateEvalResult(raw: unknown): ListenerEvalResult | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.status !== "string" || !VALID_EVAL_STATUSES.has(obj.status)) {
    return null;
  }
  if (!Array.isArray(obj.results)) return null;

  const results: ListenerEvalEntry[] = [];
  for (const item of obj.results) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const entry = item as Record<string, unknown>;
    if (typeof entry.value !== "string" || typeof entry.type !== "string") return null;
    if (entry.truncated !== undefined && typeof entry.truncated !== "boolean") return null;
    results.push({
      value: entry.value,
      type: entry.type,
      ...(entry.truncated !== undefined ? { truncated: entry.truncated } : {}),
    });
  }

  let error: ListenerStructuredError | undefined;
  if (obj.error !== undefined) {
    if (!obj.error || typeof obj.error !== "object" || Array.isArray(obj.error)) return null;
    const errObj = obj.error as Record<string, unknown>;
    if (
      typeof errObj.stage !== "string" ||
      typeof errObj.code !== "string" ||
      typeof errObj.message !== "string"
    ) {
      return null;
    }
    if (errObj.file !== undefined && typeof errObj.file !== "string") return null;
    if (errObj.line !== undefined && typeof errObj.line !== "number") return null;
    if (errObj.column !== undefined && typeof errObj.column !== "number") return null;
    error = {
      stage: errObj.stage,
      code: errObj.code,
      message: errObj.message,
      ...(errObj.file !== undefined ? { file: errObj.file } : {}),
      ...(errObj.line !== undefined ? { line: errObj.line } : {}),
      ...(errObj.column !== undefined ? { column: errObj.column } : {}),
    };
  }

  if (obj.quit !== undefined && typeof obj.quit !== "boolean") return null;
  if (
    obj.completedExpressions !== undefined &&
    typeof obj.completedExpressions !== "number"
  ) {
    return null;
  }

  return {
    status: obj.status as ListenerEvalResult["status"],
    results,
    ...(error ? { error } : {}),
    ...(obj.quit !== undefined ? { quit: obj.quit } : {}),
    ...(obj.completedExpressions !== undefined
      ? { completedExpressions: obj.completedExpressions }
      : {}),
  };
}

export function encodeFrame(
  payload: unknown,
  maxRequestBytes: number = MAX_REQUEST_BYTES
): Buffer {
  const json = JSON.stringify(payload);
  const body = Buffer.from(json, "utf8");
  if (body.length > maxRequestBytes) {
    throw new RequestTooLargeError(body.length, maxRequestBytes);
  }
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "utf8");
  return Buffer.concat([header, body]);
}

function findHeaderDelimiter(buf: Buffer): { index: number; sepLen: number } | null {
  const crlfIdx = buf.indexOf("\r\n\r\n");
  const lfIdx = buf.indexOf("\n\n");
  if (crlfIdx !== -1 && (lfIdx === -1 || crlfIdx < lfIdx)) {
    return { index: crlfIdx, sepLen: 4 };
  }
  if (lfIdx !== -1) {
    return { index: lfIdx, sepLen: 2 };
  }
  return null;
}

function parseContentLength(headerText: string): number | null {
  const lines = headerText.split(/\r?\n/);
  let contentLength: number | null = null;
  for (const line of lines) {
    const match = /^Content-Length:\s*([0-9]+)\s*$/i.exec(line);
    if (match) {
      if (contentLength !== null) {
        return null;
      }
      const parsed = Number.parseInt(match[1], 10);
      if (Number.isSafeInteger(parsed) && parsed >= 0) {
        contentLength = parsed;
      } else {
        return null;
      }
    }
  }
  return contentLength;
}

export class FrameParser {
  private buffer: Buffer = Buffer.alloc(0);
  private failed = false;

  constructor(
    private readonly onFrame: (frame: Record<string, unknown>) => void,
    private readonly onError: (error: FrameParseError) => void,
    private readonly maxFrameBytes: number = MAX_FRAME_BYTES,
    private readonly maxHeaderBytes: number = MAX_HEADER_BYTES
  ) {}

  private fail(error: FrameParseError): void {
    this.failed = true;
    this.buffer = Buffer.alloc(0);
    this.onError(error);
  }

  feed(chunk: Buffer): void {
    if (this.failed || chunk.length === 0) return;
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);

    while (!this.failed && this.buffer.length > 0) {
      const delim = findHeaderDelimiter(this.buffer);
      if (!delim) {
        if (this.buffer.length > this.maxHeaderBytes) {
          this.fail({
            code: "HEADER_TOO_LARGE",
            message: `Protocol frame header exceeded ${this.maxHeaderBytes}-byte limit without delimiter.`,
          });
        }
        return;
      }

      if (delim.index > this.maxHeaderBytes) {
        this.fail({
          code: "HEADER_TOO_LARGE",
          message: `Protocol frame header (${delim.index} bytes) exceeds ${this.maxHeaderBytes}-byte limit.`,
        });
        return;
      }

      const headerText = this.buffer.subarray(0, delim.index).toString("utf8");
      const contentLength = parseContentLength(headerText);
      const bodyStart = delim.index + delim.sepLen;

      if (contentLength === null) {
        this.fail({
          code: "INVALID_FRAME",
          message: "Missing or invalid Content-Length header in protocol frame.",
        });
        return;
      }

      if (contentLength > this.maxFrameBytes) {
        this.fail({
          code: "FRAME_TOO_LARGE",
          message: `Protocol frame (${contentLength} bytes) exceeds ${this.maxFrameBytes}-byte limit.`,
        });
        return;
      }

      if (this.buffer.length < bodyStart + contentLength) {
        return;
      }

      const bodySlice = this.buffer.subarray(bodyStart, bodyStart + contentLength);
      this.buffer = this.buffer.subarray(bodyStart + contentLength);

      let parsed: unknown;
      try {
        parsed = JSON.parse(bodySlice.toString("utf8"));
      } catch (err) {
        this.fail({
          code: "INVALID_FRAME",
          message: `Invalid JSON in protocol frame: ${err instanceof Error ? err.message : String(err)}`,
        });
        return;
      }

      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        this.fail({
          code: "INVALID_FRAME",
          message: "Protocol frame JSON payload must be an object.",
        });
        return;
      }

      this.onFrame(parsed as Record<string, unknown>);
    }
  }

  reset(): void {
    this.failed = false;
    this.buffer = Buffer.alloc(0);
  }
}
