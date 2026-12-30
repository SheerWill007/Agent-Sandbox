import { readVsockResponse } from "../vm/protocol.js";
import { getVmSocket, acquireVmLock } from "../vm/transport.js";
import { cleanupVm } from "../vm/cleanup.js";
import { getSession, createSession, discardSession, touchSession } from "./session.js";
import { sessionLogger } from "../logger.js";
import {
  execMessageTotal,
  execMessageDurationSeconds,
  execProcessExitCode,
  execWorkspaceBytesWritten,
} from "../metrics.js";
import crypto from "crypto";
import { createVm, type Vm } from "../vm/vm-manager.js";
import { type VmResourceConfig, loadResourceConfig } from "../vm/jailer.js";
import { type EgressPolicy, loadEgressPolicy } from "../vm/egress-policy.js";
import { addEntry } from "./manifest.js";
import { assertOwnership } from "../auth/ownership.js";

// Label values must be bounded: arbitrary command strings would each create a
// new time series.
const KNOWN_COMMANDS = new Set([
  "sh", "bash", "node", "npm", "npx", "pnpm", "python", "python3", "pip",
  "poetry", "go", "git", "curl",
]);

function commandLabel(command: unknown): string {
  const name = String(command).split("/").pop() ?? "";
  return KNOWN_COMMANDS.has(name) ? name : "other";
}

const sessionLocks = new Map<string, Promise<void>>();

export async function acquireSessionLock(sessionId: string): Promise<() => void> {
  while (sessionLocks.has(sessionId)) {
    await sessionLocks.get(sessionId);
  }

  let release: () => void;
  const lockPromise = new Promise<void>((resolve) => {
    release = () => {
      sessionLocks.delete(sessionId);
      resolve();
    };
  });

  sessionLocks.set(sessionId, lockPromise);
  return release!;
}

export async function ensureSession(
  sessionId: string,
  templateName?: string,
  ownerId?: string,
  resources: VmResourceConfig = loadResourceConfig(),
  egressPolicy: EgressPolicy = loadEgressPolicy(),
): Promise<Vm> {
  // Fast path: if session already exists, check ownership and reuse active VM or existing creation promise
  const existing = getSession(sessionId);
  if (existing) {
    assertOwnership(existing, ownerId);
    const usable = !existing.destruction;
    if (usable && existing.vm && existing.vm.state !== "dead" && !existing.vm.cleaned) {
      return existing.vm;
    }
    if (usable && existing.creation) {
      return existing.creation;
    }
  }

  // Acquire lock to synchronize session creation and initial VM provisioning
  const releaseLock = await acquireSessionLock(sessionId);
  try {
    let session = getSession(sessionId);
    // A session being torn down must not hand out its VM; wait, then start fresh.
    if (session?.destruction) {
      await session.destruction;
      session = getSession(sessionId);
    }
    const isNew = !session;
    if (session) {
      assertOwnership(session, ownerId);
    } else {
      session = createSession(sessionId, templateName, ownerId);
    }

    if (session.vm) {
      if (session.vm.state === "dead" || session.vm.cleaned) {
        sessionLogger.warn(
          { sessionId, vmId: session.vm.id },
          "VM is dead or cleaned up, resetting session VM for recreation",
        );
        const deadVm = session.vm;
        session.vm = undefined;
        session.state = "creating";
        await cleanupVm(sessionId, deadVm).catch(() => {});
      } else {
        return session.vm;
      }
    }
    if (session.creation) return session.creation;

    // Requests such as read or list carry no template, so fall back to the one
    // the session was created with (also when replacing a dead VM).
    const template = templateName ?? session.template;
    session.template = template;

    session.creation = createVm(sessionId, template, resources, egressPolicy)
      .then(async (vm) => {
        if (getSession(sessionId) !== session || session.state === "destroying") {
          await cleanupVm(sessionId, vm);
          throw new Error("Session was destroyed while its VM was being created");
        }
        session.vm = vm;
        session.state = "active";
        if (vm.networkInfo && vm.jailDir) {
          addEntry({
            sessionId,
            ownerId: session.ownerId,
            vmId: vm.id,
            createdAt: session.createdAt,
            slot: vm.networkInfo.slot,
            nsName: vm.networkInfo.nsName,
            netns: vm.networkInfo.nsName,
            jailDir: vm.jailDir,
            templateName: template,
            pid: vm.firecrackerProcess?.pid,
          });
        }
        return vm;
      })
      .catch((err) => {
        // Drop sessions that never got a VM, or failed requests would pile up.
        if (isNew && session.state !== "destroying") discardSession(session);
        throw err;
      })
      .finally(() => {
        session.creation = undefined;
      });

    return session.creation;
  } finally {
    releaseLock();
  }
}

export async function sendSessionMessage(
  sessionId: string,
  message: Record<string, any>,
  onStream?: (chunk: any) => void,
  timeout: number = 60000,
  templateName?: string,
  ownerId?: string,
): Promise<any> {
  // Touch only after the ownership check inside ensureSession has passed.
  const vm = await ensureSession(sessionId, templateName, ownerId);
  touchSession(sessionId);

  const id = message.id || crypto.randomUUID();
  const fullMessage = { ...message, id };

  // Acquire per-VM lock to serialize requests on the shared socket
  const releaseLock = await acquireVmLock(vm.id);

  try {
    const socket = await getVmSocket(vm);
    socket.write(JSON.stringify(fullMessage) + "\n");

    sessionLogger.debug(
      { sessionId, messageType: message.type, messageId: id },
      "message sent to VM",
    );

    const startTime = process.hrtime.bigint();
    let status = "success";
    let result;

    try {
      result = await readVsockResponse(socket, timeout, onStream, id);

      if (result.type === "error") {
        const err = new Error(result.error || "VM execution error");
        (err as any).data = result.data;
        throw err;
      }

      if (message.type === "execute" && result.data?.exitCode !== undefined) {
        execProcessExitCode.inc({
          command: commandLabel(message.command),
          exit_code: result.data.exitCode.toString(),
        });
      } else if (message.type === "write_file" && result.data?.bytesWritten) {
        execWorkspaceBytesWritten.inc(result.data.bytesWritten);
      }

      return { ...result, messageId: id };
    } catch (err) {
      status = "error";
      throw err;
    } finally {
      const duration =
        Number(process.hrtime.bigint() - startTime) / 1_000_000_000;
      execMessageDurationSeconds.observe({ type: message.type }, duration);
      execMessageTotal.inc({ type: message.type, status });
    }
  } finally {
    // Count idle time from when the work finished, not when it was requested.
    touchSession(sessionId);
    releaseLock();
  }
}
