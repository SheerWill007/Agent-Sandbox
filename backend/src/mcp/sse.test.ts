import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { AddressInfo } from "net";
import type { Server } from "http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { app } from "../app.js";

// Uses the real transport on both ends; routes.test.ts mocks it.
describe("MCP over SSE", () => {
  let server: Server;
  let url: URL;

  beforeAll(async () => {
    process.env.AUTH_ENABLED = "false";
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => resolve());
    });
    url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`);
  });

  afterAll(() => {
    delete process.env.AUTH_ENABLED;
    server.closeAllConnections();
    server.close();
  });

  it("completes a handshake and calls a tool", async () => {
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(new SSEClientTransport(url));
    const result: any = await client.callTool({ name: "ping", arguments: {} });
    expect(result.content[0].text).toBe("pong");
    await client.close();
  });
});
