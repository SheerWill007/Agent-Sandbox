import { logger } from "./logger.js";
import { ensureHostNetworkSetup, recoverUsedSlots } from "./vm/networking.js";
import { sweepOrphanedResources } from "./vm/orphan-sweep.js";
import { loadTemplateRegistry, listTemplates } from "./vm/templates.js";

/**
 * Prepares the host for running VMs. Each step is independent: a failure in one
 * is logged and must not prevent the others from running.
 *
 * `reclaim` removes VMs and namespaces left by a previous run. Only the main
 * server may do this; the stdio MCP process must not touch another process's VMs.
 */
export function prepareHost({ reclaim }: { reclaim: boolean }): void {
  const step = (name: string, fn: () => void) => {
    try {
      fn();
    } catch (err) {
      logger.error({ err, step: name }, "host preparation step failed; VMs may not work correctly");
    }
  };

  if (reclaim) step("orphan-sweep", sweepOrphanedResources);
  step("host-network", () => ensureHostNetworkSetup({ removeStale: reclaim }));
  // Must follow stale-namespace removal, or slots of deleted namespaces leak.
  step("slot-recovery", recoverUsedSlots);
  step("templates", loadTemplateRegistry);

  const templates = listTemplates().map((t) => t.name);
  if (templates.length === 0) {
    logger.error("no VM templates found; build one with templates/build.sh");
  } else {
    logger.info({ templates }, `${templates.length} template(s) loaded`);
  }
}
