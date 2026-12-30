import fs from "fs";
import { once } from "events";
import { vmLogger } from "../logger.js";
import { vmCleanupTotal, vmCount } from "../metrics.js";
import { removeJail } from "./jailer.js";
import { teardownVmNetwork } from "./networking.js";
import { sweepCgroupDirectories } from "./orphan-sweep.js";

import type { Vm } from "./vm-manager.js";

const EXIT_TIMEOUT_MS = 2000;

/** Stops the VM process and waits for it to exit, escalating to SIGKILL. */
async function stopProcess(vm: Vm): Promise<void> {
  const proc = vm.firecrackerProcess;
  if (proc.exitCode !== null || proc.signalCode !== null) return;

  const exited = once(proc, "exit", { signal: AbortSignal.timeout(EXIT_TIMEOUT_MS) });
  proc.kill();
  try {
    await exited;
  } catch {
    vmLogger.warn({ vmId: vm.id }, "VM process did not exit in time, sending SIGKILL");
    proc.kill("SIGKILL");
  }
}

export async function cleanupVm(sessionId: string, vm: Vm): Promise<void> {
  if (vm.cleaned) return;
  if (vm.cleanupPromise) {
    return vm.cleanupPromise;
  }

  vm.cleanupPromise = (async () => {
    vmLogger.info(
      { sessionId, vmId: vm.id },
      "cleaning up VM",
    );

    try {
      await stopProcess(vm);
      vmLogger.debug({ vmId: vm.id }, "firecracker process stopped");
    } catch (err) {
      // Process may already have terminated or exited
      vmLogger.debug({ vmId: vm.id, err }, "process may already have exited");
    }

    try {
      if (fs.existsSync(vm.apiSock)) {
        fs.unlinkSync(vm.apiSock);
        vmLogger.debug({ path: vm.apiSock }, "API socket removed");
      }

      if (fs.existsSync(vm.vsock)) {
        fs.unlinkSync(vm.vsock);
        vmLogger.debug({ path: vm.vsock }, "vsock removed");
      }
    } catch (err) {
      // Sockets may already have been unlinked
      vmLogger.debug({ vmId: vm.id, err }, "socket cleanup non-fatal error");
    }

    try {
      if (vm.jailDir) {
        removeJail(vm.jailDir);
        vmLogger.debug({ path: vm.jailDir }, "jail directory removed");
      }
    } catch (err) {
      vmLogger.warn({ vmId: vm.id, err }, "failed to remove jail directory");
    }

    // The jailer creates a cgroup per VM and never removes it.
    sweepCgroupDirectories(new Set([vm.id]));

    try {
      if (vm.networkInfo) {
        await teardownVmNetwork(vm.networkInfo);
        vmLogger.debug({ nsName: vm.networkInfo.nsName }, "network namespace removed");
      }
    } catch (err) {
      vmLogger.warn({ vmId: vm.id, err }, "failed to teardown VM network");
    }

    vm.cleaned = true;
    vmCleanupTotal.inc();
    // Always "ready": that is the only state incremented for a finished VM.
    vmCount.dec({ state: "ready" });

    vmLogger.info(
      { sessionId, vmId: vm.id },
      "VM cleanup completed",
    );
  })();

  return vm.cleanupPromise;
}
