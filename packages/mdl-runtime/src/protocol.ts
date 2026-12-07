export const LISTENER_PROTOCOL_VERSION = "1.0";
export const MAX_REQUEST_BYTES = 1024 * 1024; // 1 MiB
export const MAX_FRAME_BYTES = 4 * 1024 * 1024; // 4 MiB

export type ListenerState =
  | "starting"
  | "ready"
  | "evaluating"
  | "waiting-for-input"
  | "interrupting"
  | "stopping"
  | "stopped"
  | "failed";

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
}

export interface ListenerEvalEntry {
  value: string;
  type: string;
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
  | ListenerStateEvent
  | ListenerResponseMessage;

export interface FrameParseError {
  code: "INVALID_FRAME" | "FRAME_TOO_LARGE";
  message: string;
}

export class RequestTooLargeError extends Error {
  constructor(bytes: number, limit: number = MAX_REQUEST_BYTES) {
    super(`Listener request payload (${bytes} bytes) exceeds ${limit}-byte limit.`);
    this.name = "RequestTooLargeError";
  }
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

  constructor(
    private readonly onFrame: (frame: Record<string, unknown>) => void,
    private readonly onError: (error: FrameParseError) => void,
    private readonly maxFrameBytes: number = MAX_FRAME_BYTES
  ) {}

  feed(chunk: Buffer): void {
    if (chunk.length === 0) return;
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);

    while (this.buffer.length > 0) {
      const delim = findHeaderDelimiter(this.buffer);
      if (!delim) {
        if (this.buffer.length > 16 * 1024) {
          this.buffer = Buffer.alloc(0);
          this.onError({
            code: "INVALID_FRAME",
            message: "Listener frame header exceeded 16 KiB without delimiter.",
          });
        }
        return;
      }

      const headerText = this.buffer.subarray(0, delim.index).toString("utf8");
      const contentLength = parseContentLength(headerText);
      const bodyStart = delim.index + delim.sepLen;

      if (contentLength === null) {
        this.buffer = this.buffer.subarray(bodyStart);
        this.onError({
          code: "INVALID_FRAME",
          message: "Missing or invalid Content-Length header in listener frame.",
        });
        continue;
      }

      if (contentLength > this.maxFrameBytes) {
        this.buffer = Buffer.alloc(0);
        this.onError({
          code: "FRAME_TOO_LARGE",
          message: `Listener frame (${contentLength} bytes) exceeds ${this.maxFrameBytes}-byte limit.`,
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
        this.onError({
          code: "INVALID_FRAME",
          message: `Invalid JSON in listener frame: ${err instanceof Error ? err.message : String(err)}`,
        });
        continue;
      }

      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        this.onError({
          code: "INVALID_FRAME",
          message: "Listener frame JSON payload must be an object.",
        });
        continue;
      }

      this.onFrame(parsed as Record<string, unknown>);
    }
  }

  reset(): void {
    this.buffer = Buffer.alloc(0);
  }
}
