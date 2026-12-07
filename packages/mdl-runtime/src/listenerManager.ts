import * as fs from "node:fs";
import * as path from "node:path";
import { MdlListenerError, MdlListenerSession } from "./listener";
import { RuntimeConfig } from "./types";

export const DEFAULT_MAX_LISTENER_SESSIONS = 4;

export function canonicalizeListenerRoot(rootDir: string): string {
  const resolved = path.resolve(rootDir);
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

export class MdlListenerManager {
  private readonly sessions = new Map<string, MdlListenerSession>();
  private readonly terminatingSessions = new Set<MdlListenerSession>();
  private readonly rootOps = new Map<string, Promise<unknown>>();

  constructor(private readonly maxSessions: number = DEFAULT_MAX_LISTENER_SESSIONS) {}

  private serializeRootOp<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.rootOps.get(key) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    const marker = next.catch(() => undefined);
    this.rootOps.set(key, marker);
    void marker.finally(() => {
      if (this.rootOps.get(key) === marker) {
        this.rootOps.delete(key);
      }
    });
    return next;
  }

  get(rootDir: string): MdlListenerSession | undefined {
    const key = canonicalizeListenerRoot(rootDir);
    const existing = this.sessions.get(key);
    if (!existing) return undefined;
    const st = existing.getState();
    if (st === "stopped" || st === "failed") {
      this.sessions.delete(key);
      return undefined;
    }
    return existing;
  }

  getActiveAndTerminatingCount(): number {
    return this.sessions.size + this.terminatingSessions.size;
  }

  getOrStart(rootDir: string, config?: RuntimeConfig): Promise<MdlListenerSession> {
    const key = canonicalizeListenerRoot(rootDir);
    return this.serializeRootOp(key, async () => {
      const existing = this.get(key);
      if (existing) {
        await existing.start();
        return existing;
      }
      if (this.getActiveAndTerminatingCount() >= this.maxSessions) {
        throw new MdlListenerError(
          "MAX_SESSIONS_REACHED",
          `Maximum number of active/terminating listener sessions (${this.maxSessions}) reached. Stop an existing listener before starting another.`
        );
      }
      const session = new MdlListenerSession({ rootDir: key, config });
      this.sessions.set(key, session);
      session.onExit(() => {
        this.terminatingSessions.delete(session);
        if (this.sessions.get(key) === session) {
          const st = session.getState();
          if (st === "stopped" || st === "failed") {
            this.sessions.delete(key);
          }
        }
      });
      try {
        await session.start();
        return session;
      } catch (err) {
        if (this.sessions.get(key) === session) {
          this.sessions.delete(key);
        }
        throw err;
      }
    });
  }

  reset(rootDir: string, config?: RuntimeConfig): Promise<MdlListenerSession> {
    const key = canonicalizeListenerRoot(rootDir);
    return this.serializeRootOp(key, async () => {
      await this.stopInternal(key);
      const existing = this.get(key);
      if (existing) {
        await existing.start();
        return existing;
      }
      if (this.getActiveAndTerminatingCount() >= this.maxSessions) {
        throw new MdlListenerError(
          "MAX_SESSIONS_REACHED",
          `Maximum number of active/terminating listener sessions (${this.maxSessions}) reached.`
        );
      }
      const session = new MdlListenerSession({ rootDir: key, config });
      this.sessions.set(key, session);
      session.onExit(() => {
        this.terminatingSessions.delete(session);
        if (this.sessions.get(key) === session) {
          const st = session.getState();
          if (st === "stopped" || st === "failed") {
            this.sessions.delete(key);
          }
        }
      });
      try {
        await session.start();
        return session;
      } catch (err) {
        if (this.sessions.get(key) === session) {
          this.sessions.delete(key);
        }
        throw err;
      }
    });
  }

  stop(rootDir: string): Promise<void> {
    const key = canonicalizeListenerRoot(rootDir);
    return this.serializeRootOp(key, () => this.stopInternal(key));
  }

  private async stopInternal(key: string): Promise<void> {
    const existing = this.sessions.get(key);
    if (!existing) return;
    this.sessions.delete(key);
    this.terminatingSessions.add(existing);
    try {
      await existing.shutdown();
    } finally {
      if (existing.getState() === "stopped" || existing.getState() === "failed") {
        this.terminatingSessions.delete(existing);
      }
    }
  }

  listRoots(): string[] {
    return Array.from(this.sessions.keys());
  }

  async disposeAll(): Promise<void> {
    const keys = Array.from(this.sessions.keys());
    await Promise.all(keys.map((k) => this.stop(k).catch(() => undefined)));
    for (const s of Array.from(this.terminatingSessions)) {
      s.dispose();
      this.terminatingSessions.delete(s);
    }
  }
}
