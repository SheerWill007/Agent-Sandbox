import { cleanupVm } from "../vm/cleanup.js";
import type { Vm } from "../vm/vm-manager.js";
import { sessionLogger } from "../logger.js";
import {
  execSessionsActive,
  execSessionDurationSeconds,
} from "../metrics.js";
import { removeEntry } from "./manifest.js";
import { assertOwnership } from "../auth/ownership.js";

export interface Session {
  sessionId: string;
  ownerId?: string | undefined;
  createdAt: number;
  lastActivityAt: number;
  state: "creating" | "active" | "destroying";
  template?: string | undefined;
  vm?: Vm | undefined;
  creation?: Promise<Vm> | undefined;
  destruction?: Promise<void> | undefined;
}

const DEFAULT_TTL_MS = 30 * 60 * 1000;

const sessions = new Map<string, Session>();

export function getSession(sessionId: string): Session | undefined {
  return sessions.get(sessionId);
}

export function createSession(sessionId: string, template?: string, ownerId?: string): Session {
  const session: Session = {
    sessionId,
    ownerId,
    createdAt: Date.now(),
    lastActivityAt: Date.now(),
    state: "creating",
    ...(template ? { template } : {}),
  };
  sessions.set(sessionId, session);
  execSessionsActive.inc();
  return session;
}

export function touchSession(sessionId: string): void {
  const session = sessions.get(sessionId);
  if (session) session.lastActivityAt = Date.now();
}

/** Forgets a session that never got a VM, e.g. because VM creation failed. */
export function discardSession(session: Session): void {
  if (sessions.get(session.sessionId) !== session) return;
  sessions.delete(session.sessionId);
  execSessionsActive.dec();
}

export async function destroySession(sessionId: string, ownerId?: string): Promise<boolean> {
  const session = sessions.get(sessionId);
  if (!session) return false;

  assertOwnership(session, ownerId);

  // Concurrent callers share one teardown.
  session.destruction ??= teardown(session);
  await session.destruction;
  return true;
}

async function teardown(session: Session): Promise<void> {
  const { sessionId } = session;
  session.state = "destroying";

  try {
    await session.creation;
  } catch {
    // VM creation already failed; there is no VM to clean up.
  }
  if (session.vm) await cleanupVm(sessionId, session.vm);

  discardSession(session);
  removeEntry(sessionId);
  execSessionDurationSeconds.observe((Date.now() - session.createdAt) / 1000);
  sessionLogger.info({ sessionId }, "session destroyed");
}

export function getAllSessions(): Session[] {
  return [...sessions.values()];
}

/** Idle timeout from SESSION_TTL_MS, defaulting to 30 minutes. */
export function getSessionTtlMs(): number {
  const raw = process.env.SESSION_TTL_MS;
  if (!raw) return DEFAULT_TTL_MS;
  const ttl = Number(raw);
  if (!Number.isFinite(ttl) || ttl <= 0) {
    sessionLogger.warn({ value: raw }, "ignoring invalid SESSION_TTL_MS");
    return DEFAULT_TTL_MS;
  }
  return ttl;
}

export function startSessionReaper(ttlMs: number = getSessionTtlMs()): void {
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [id, session] of sessions) {
      const busy = session.state === "destroying" || session.creation;
      if (!busy && now - session.lastActivityAt > ttlMs) {
        sessionLogger.info(
          { sessionId: id, idleMs: now - session.lastActivityAt },
          "reaping idle session",
        );
        destroySession(id).catch((err) => {
          sessionLogger.error({ sessionId: id, err }, "session reap failed");
        });
      }
    }
  }, Math.min(60_000, ttlMs));
  timer.unref();
}
