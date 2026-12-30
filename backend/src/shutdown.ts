import { getAllSessions, destroySession } from "./session/session.js";
import { flushKeys } from "./auth/key-store.js";
import { logger } from "./logger.js";

/**
 * Destroys all sessions on SIGTERM/SIGINT and exits. `stopAccepting` runs first
 * so no new work arrives while VMs are drained. Returns the shutdown function so
 * callers can trigger it for other reasons.
 */
export function installShutdownHandler(
  stopAccepting?: () => void,
): (reason: string) => Promise<void> {
  let inProgress = false;

  const shutdown = async (reason: string) => {
    if (inProgress) return;
    inProgress = true;

    logger.info({ reason }, "graceful shutdown initiated");
    stopAccepting?.();

    const timer = setTimeout(() => {
      logger.error("graceful shutdown timed out after 30s — forcing exit");
      process.exit(1);
    }, 30000);
    timer.unref();

    const sessions = getAllSessions();
    logger.info({ count: sessions.length }, "draining active sessions");

    const results = await Promise.allSettled(
      sessions.map((s) => destroySession(s.sessionId)),
    );

    const failed = results.filter((r) => r.status === "rejected");
    if (failed.length > 0) {
      logger.error({ failedCount: failed.length }, "some sessions failed to drain during shutdown");
    }

    flushKeys();

    logger.info("graceful shutdown complete");
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
  return shutdown;
}
