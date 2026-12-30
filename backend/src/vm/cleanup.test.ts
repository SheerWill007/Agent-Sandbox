import { describe, it, expect, vi, beforeEach } from "vitest";
import { cleanupVm } from "./cleanup.js";
import { EventEmitter } from "events";
import fs from "fs";
import path from "path";
import { vmCount } from "../metrics.js";
import type { Vm } from "./vm-manager.js";

function makeProcess() {
  const proc: any = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null });
  proc.kill = vi.fn(() => {
    setImmediate(() => proc.emit("exit", null, "SIGTERM"));
    return true;
  });
  return proc;
}

function makeVm(overrides = {}): Vm {
  return {
    id: "test",
    state: "ready",
    firecrackerProcess: makeProcess(),
    apiSock: "/tmp/test-api.sock",
    vsock: "/tmp/test-vsock.sock",
    ...overrides,
  };
}

describe("cleanupVm", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("kills the process and removes sockets", async () => {
    vi.spyOn(fs, "existsSync").mockReturnValue(true);
    vi.spyOn(fs, "unlinkSync").mockImplementation(() => { });

    const vm = makeVm();
    await cleanupVm("session-1", vm);

    expect(vm.firecrackerProcess.kill).toHaveBeenCalled();
    expect(fs.unlinkSync).toHaveBeenCalledTimes(2);
  });

  it("skips if already cleaned", async () => {
    const vm = makeVm({ cleaned: true });
    await cleanupVm("session-1", vm);
    expect(vm.firecrackerProcess.kill).not.toHaveBeenCalled();
  });

  it("removes its jail directory when present", async () => {
    vi.spyOn(fs, "existsSync").mockReturnValue(false);
    const removeSpy = vi.spyOn(fs, "rmSync").mockImplementation(() => undefined);

    await cleanupVm("session-1", makeVm({
      jailDir: "/var/lib/agent-sandbox/jailer/firecracker/test",
    }));

    expect(removeSpy).toHaveBeenCalledWith(
      path.resolve("/var/lib/agent-sandbox/jailer/firecracker/test"),
      { recursive: true, force: true },
    );
  });

  it("does not signal a process that already exited", async () => {
    vi.spyOn(fs, "existsSync").mockReturnValue(false);
    const vm = makeVm();
    (vm.firecrackerProcess as any).exitCode = 1;
    await cleanupVm("session-1", vm);
    expect(vm.firecrackerProcess.kill).not.toHaveBeenCalled();
    expect(vm.cleaned).toBe(true);
  });

  it("returns the ready gauge to its previous value even when the VM died", async () => {
    vi.spyOn(fs, "existsSync").mockReturnValue(false);
    const ready = async () =>
      (await vmCount.get()).values.find((v) => v.labels.state === "ready")?.value ?? 0;
    const before = await ready();

    vmCount.inc({ state: "ready" });
    await cleanupVm("session-1", makeVm({ state: "dead" }));

    expect(await ready()).toBe(before);
  });

  it("deduplicates concurrent cleanup calls on the same VM", async () => {
    vi.spyOn(fs, "existsSync").mockReturnValue(false);
    const vm = makeVm();

    await Promise.all([
      cleanupVm("session-1", vm),
      cleanupVm("session-1", vm),
    ]);

    expect(vm.firecrackerProcess.kill).toHaveBeenCalledTimes(1);
    expect(vm.cleaned).toBe(true);
  });
});
