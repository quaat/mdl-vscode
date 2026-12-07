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

  constructor(private readonly maxSessions: number = DEFAULT_MAX_LISTENER_SESSIONS) {}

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

  async getOrStart(rootDir: string, config?: RuntimeConfig): Promise<MdlListenerSession> {
    const key = canonicalizeListenerRoot(rootDir);
    const existing = this.get(key);
    if (existing) {
      await existing.start();
      return existing;
    }
    if (this.sessions.size >= this.maxSessions) {
      throw new MdlListenerError(
        "MAX_SESSIONS_REACHED",
        `Maximum number of active listener sessions (${this.maxSessions}) reached. Stop an existing listener before starting another.`
      );
    }
    const session = new MdlListenerSession({ rootDir: key, config });
    this.sessions.set(key, session);
    session.onExit(() => {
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
  }

  async reset(rootDir: string, config?: RuntimeConfig): Promise<MdlListenerSession> {
    await this.stop(rootDir);
    return this.getOrStart(rootDir, config);
  }

  async stop(rootDir: string): Promise<void> {
    const key = canonicalizeListenerRoot(rootDir);
    const existing = this.sessions.get(key);
    if (!existing) return;
    this.sessions.delete(key);
    await existing.shutdown();
  }

  listRoots(): string[] {
    return Array.from(this.sessions.keys());
  }

  async disposeAll(): Promise<void> {
    const all = Array.from(this.sessions.values());
    this.sessions.clear();
    await Promise.all(all.map((s) => s.shutdown().catch(() => s.dispose())));
  }
}
