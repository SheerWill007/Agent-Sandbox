import { describe, expect, it, vi, beforeEach } from "vitest";
import net from "net";
import { EventEmitter } from "events";
import { connectVsock, getVmSocket, acquireVmLock } from "./transport.js";
import type { Vm } from "./vm-manager.js";

vi.mock("net");

describe("transport", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reuses existing undestroyed socket", async () => {
    const mockSocket: any = { destroyed: false, write: vi.fn() };
    const vm: Vm = {
      id: "vm-1",
      state: "ready",
      firecrackerProcess: {} as any,
      apiSock: "/tmp/api.sock",
      vsock: "/tmp/vsock.sock",
      socket: mockSocket,
    };

    const sock = await getVmSocket(vm);
    expect(sock).toBe(mockSocket);
    expect(net.createConnection).not.toHaveBeenCalled();
  });

  it("deduplicates concurrent getVmSocket calls without leaking sockets", async () => {
    let connectCallback: (() => void) | undefined;
    const mockSocket: any = {
      destroyed: false,
      write: vi.fn(),
      once: vi.fn((event, cb) => {
        if (event === "connect") {
          connectCallback = cb;
        }
      }),
      on: vi.fn(),
      destroy: vi.fn(),
    };

    vi.mocked(net.createConnection).mockReturnValue(mockSocket);

    const vm: Vm = {
      id: "vm-2",
      state: "ready",
      firecrackerProcess: {} as any,
      apiSock: "/tmp/api.sock",
      vsock: "/tmp/vsock.sock",
    };

    // Trigger two concurrent getVmSocket calls before connection completes
    const p1 = getVmSocket(vm);
    const p2 = getVmSocket(vm);

    expect(net.createConnection).toHaveBeenCalledTimes(1);

    // Simulate connection established
    connectCallback?.();

    const [sock1, sock2] = await Promise.all([p1, p2]);
    expect(sock1).toBe(mockSocket);
    expect(sock2).toBe(mockSocket);
    expect(mockSocket.write).toHaveBeenCalledWith("CONNECT 5000\n");
    expect(vm.socket).toBe(mockSocket);
  });

  it("does not reconnect or throw when an idle connection fails later", async () => {
    vi.useFakeTimers();
    try {
      const socket: any = Object.assign(new EventEmitter(), {
        destroyed: false,
        destroy: vi.fn(),
      });
      vi.mocked(net.createConnection).mockReturnValue(socket);

      const connecting = connectVsock("/tmp/vsock.sock");
      socket.emit("connect");
      await connecting;

      expect(() => socket.emit("error", new Error("ECONNRESET"))).not.toThrow();
      expect(() => socket.emit("error", new Error("again"))).not.toThrow();
      await vi.advanceTimersByTimeAsync(1000);

      expect(socket.destroy).toHaveBeenCalled();
      expect(net.createConnection).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("serializes access using acquireVmLock", async () => {
    const lock1 = await acquireVmLock("vm-lock-test");
    let lock2Acquired = false;

    const p = acquireVmLock("vm-lock-test").then((release) => {
      lock2Acquired = true;
      release();
    });

    expect(lock2Acquired).toBe(false);
    lock1();
    await p;
    expect(lock2Acquired).toBe(true);
  });
});
