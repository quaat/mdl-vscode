import { ListenerState } from "@mdl-tools/runtime";
import { isIncompleteMdlInput } from "./formExtractor";

export interface ListenerTerminalCallbacks {
  onWrite: (data: string) => void;
  onClose: (code?: number) => void;
  onEvaluate: (source: string) => void | Promise<void>;
  onSendInput: (data: string, eof: boolean) => void | Promise<void>;
  onInterrupt: () => void | Promise<void>;
  getState: () => ListenerState;
}

function normalizeCrLf(text: string, pendingCr: boolean): { out: string; pendingCr: boolean } {
  let s = text;
  let out = "";
  let cr = pendingCr;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (cr) {
      cr = false;
      if (ch === "\n") {
        out += "\r\n";
        continue;
      }
      out += "\r\n";
    }
    if (ch === "\r") {
      cr = true;
    } else if (ch === "\n") {
      out += "\r\n";
    } else {
      out += ch;
    }
  }
  return { out, pendingCr: cr };
}

export class ListenerTerminalController {
  private inputBuffer = "";
  private pendingCr = false;
  private opened = false;
  private preOpenBuffer = "";
  private closed = false;

  constructor(private readonly callbacks: ListenerTerminalCallbacks) {}

  private emit(data: string): void {
    if (this.closed || data.length === 0) return;
    if (!this.opened) {
      this.preOpenBuffer += data;
      return;
    }
    this.callbacks.onWrite(data);
  }

  open(): void {
    if (this.opened || this.closed) return;
    this.opened = true;
    const buffered = this.preOpenBuffer;
    this.preOpenBuffer = "";
    this.emit("MDL Interactive Listener (M6A)\r\n");
    this.emit(
      "Enter MDL expressions to evaluate. Ctrl+C interrupts; Ctrl+D sends EOF when waiting for input.\r\n"
    );
    if (buffered.length > 0) {
      this.emit(buffered);
    } else {
      this.writePrompt();
    }
  }

  writePrompt(): void {
    if (this.closed) return;
    const prompt = this.inputBuffer.includes("\n") ? ".. " : "MDL> ";
    this.emit(prompt);
  }

  writeOutput(text: string): void {
    if (this.closed || text.length === 0) return;
    const res = normalizeCrLf(text, this.pendingCr);
    this.pendingCr = res.pendingCr;
    if (res.out.length > 0) {
      this.emit(res.out);
    }
  }

  writeLine(line: string): void {
    this.writeOutput(`${line}\n`);
  }

  flushPendingCr(): void {
    if (this.pendingCr && !this.closed) {
      this.pendingCr = false;
      this.emit("\r\n");
    }
  }

  handleInput(data: string): void {
    if (this.closed) return;
    const state = this.callbacks.getState();

    for (let i = 0; i < data.length; i++) {
      const ch = data[i];

      // Ctrl+C
      if (ch === "\x03") {
        this.callbacks.onWrite("^C\r\n");
        this.inputBuffer = "";
        if (state === "evaluating" || state === "waiting-for-input" || state === "interrupting") {
          void this.callbacks.onInterrupt();
        } else {
          this.writePrompt();
        }
        continue;
      }

      // Ctrl+D
      if (ch === "\x04") {
        if (state === "evaluating" || state === "waiting-for-input") {
          void this.callbacks.onSendInput(this.inputBuffer, true);
          this.inputBuffer = "";
        }
        continue;
      }

      // Backspace / DEL
      if (ch === "\x7f" || ch === "\b") {
        const lastNl = this.inputBuffer.lastIndexOf("\n");
        const currentLineLen =
          lastNl === -1 ? this.inputBuffer.length : this.inputBuffer.length - lastNl - 1;
        if (currentLineLen > 0) {
          this.inputBuffer = this.inputBuffer.slice(0, -1);
          this.callbacks.onWrite("\b \b");
        }
        continue;
      }

      // Enter
      if (ch === "\r" || ch === "\n") {
        if (ch === "\r" && data[i + 1] === "\n") {
          i++;
        }
        this.callbacks.onWrite("\r\n");

        if (state === "evaluating" || state === "waiting-for-input") {
          const line = `${this.inputBuffer}\n`;
          this.inputBuffer = "";
          void this.callbacks.onSendInput(line, false);
          continue;
        }

        const candidate = this.inputBuffer;
        if (candidate.trim().length === 0) {
          this.inputBuffer = "";
          this.writePrompt();
          continue;
        }

        if (isIncompleteMdlInput(candidate)) {
          this.inputBuffer = `${candidate}\n`;
          this.writePrompt();
          continue;
        }

        this.inputBuffer = "";
        void this.callbacks.onEvaluate(candidate);
        continue;
      }

      // Printable / tab characters
      if (ch >= " " || ch === "\t") {
        this.inputBuffer += ch;
        this.callbacks.onWrite(ch);
      }
    }
  }

  handleUserClose(): void {
    this.closed = true;
  }

  closeTerminal(code?: number): void {
    if (this.closed) return;
    this.closed = true;
    this.flushPendingCr();
    this.callbacks.onClose(code);
  }
}
