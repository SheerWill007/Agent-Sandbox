import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawn, type ChildProcess } from "child_process";
import crypto from "crypto";
import fs from "fs";
import net from "net";
import os from "os";
import path from "path";
import { readVsockResponse } from "./protocol.js";

// Runs the real in-VM agent as a local process, with its fixed guest paths
// pointed at a temporary directory.
describe("guest runtime", () => {
  let tmp: string;
  let agent: ChildProcess;
  let socket: net.Socket;

  beforeAll(async () => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "guest-")));
    const workspace = path.join(tmp, "workspace");
    fs.mkdirSync(workspace);
    const address =
      process.platform === "win32"
        ? `\\\\.\\pipe\\guest-${crypto.randomUUID()}`
        : path.join(tmp, "runtime.sock");

    const source = fs
      .readFileSync(path.resolve("minimal-rootfs/runtime/runtime.js"), "utf-8")
      .replace('"/workspace"', JSON.stringify(workspace))
      .replace('"/tmp/runtime.sock"', JSON.stringify(address));
    const script = path.join(tmp, "runtime.cjs");
    fs.writeFileSync(script, source);

    agent = spawn(process.execPath, [script], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise<void>((resolve) => agent.stdout!.once("data", () => resolve()));
    socket = net.createConnection({ path: address });
    await new Promise<void>((resolve) => socket.once("connect", () => resolve()));
  });

  afterAll(() => {
    socket?.destroy();
    agent?.kill();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  async function send(message: Record<string, unknown>) {
    const id = crypto.randomUUID();
    const chunks: string[] = [];
    socket.write(JSON.stringify({ id, ...message }) + "\n");
    const reply = await readVsockResponse(socket, 10000, (c) => chunks.push(c.data), id);
    return { reply, output: chunks.join("") };
  }

  it("runs a command and preserves split multi-byte output", async () => {
    const code =
      "const b=Buffer.from('🌍');process.stdout.write(b.subarray(0,2));" +
      "setTimeout(()=>process.stdout.write(b.subarray(2)),100)";
    const { reply, output } = await send({
      type: "execute",
      command: process.execPath,
      args: ["-e", code],
    });
    expect(reply.data.exitCode).toBe(0);
    expect(output).toBe("🌍");
  });

  it("writes, reads and lists files", async () => {
    const content = Buffer.from("data").toString("base64");
    const written = await send({ type: "write_file", path: "dir/a.txt", content, mode: 0o755 });
    expect(written.reply.data.bytesWritten).toBe(4);
    if (process.platform !== "win32") {
      const { mode } = fs.statSync(path.join(tmp, "workspace", "dir/a.txt"));
      expect(mode & 0o777).toBe(0o755);
    }

    const read = await send({ type: "read_file", path: "dir/a.txt" });
    expect(read.reply.data).toEqual({ content, size: 4 });

    const list = await send({ type: "list_files", recursive: true });
    expect(list.reply.data.files.map((f: any) => f.path)).toContain(path.join("dir", "a.txt"));
  });

  it("rejects paths outside the workspace", async () => {
    const { reply } = await send({ type: "read_file", path: "../runtime.cjs" });
    expect(reply).toMatchObject({ type: "error", error: "Path traversal detected" });
  });

  it("reports a missing command as an error", async () => {
    const { reply } = await send({ type: "execute", command: "no-such-command-xyz" });
    expect(reply.type).toBe("error");
    expect(reply.error).toContain("ENOENT");
  });
});
