import { app } from "./app.js";
import { logger } from "./logger.js";
import { prepareHost } from "./bootstrap.js";
import { installShutdownHandler } from "./shutdown.js";
import { vmResourceConfig } from "./metrics.js";
import { loadResourceConfig } from "./vm/jailer.js";
import { loadEgressPolicy } from "./vm/egress-policy.js";

const PORT = process.env.PORT || 3000;

process.on("uncaughtException", (err) => {
  logger.fatal({ err }, "uncaught exception — shutting down");
  process.exit(1);
});

process.on("unhandledRejection", (reason) => {
  logger.fatal({ err: reason }, "unhandled rejection");
});

// Refuse to start on a malformed egress policy rather than run VMs unfiltered.
loadEgressPolicy();

prepareHost({ reclaim: true });

const config = loadResourceConfig();
vmResourceConfig.set({ resource: "vcpu_count" }, config.vcpuCount);
vmResourceConfig.set({ resource: "mem_size_mib" }, config.memSizeMib);
vmResourceConfig.set({ resource: "cpu_quota_us" }, config.cpuQuotaUs);
vmResourceConfig.set({ resource: "cpu_period_us" }, config.cpuPeriodUs);
vmResourceConfig.set({ resource: "memory_limit_bytes" }, config.memoryLimitBytes);
vmResourceConfig.set({ resource: "no_file_soft_limit" }, config.noFileSoftLimit);
vmResourceConfig.set({ resource: "pids_limit" }, config.pidsLimit);

if (process.env.AUTH_ENABLED === "false") {
  logger.warn("authentication is disabled; anyone who can reach this port can run code");
}

const httpServer = app.listen(PORT, (err?: Error) => {
  // Express 5 reports listen failures (e.g. EADDRINUSE) through this callback.
  if (err) {
    logger.fatal({ err, port: PORT }, "failed to start HTTP server");
    process.exit(1);
  }
  logger.info({ port: PORT }, `server listening on http://localhost:${PORT}`);
});
installShutdownHandler(() => httpServer.close());
