import { Router } from "express";
import crypto from "crypto";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { createMcpServer } from "./server.js";
import { assertOwnership } from "../auth/ownership.js";
import { logger } from "../logger.js";

export const mcpRouter = Router();

interface OwnedTransport {
  transport: SSEServerTransport;
  ownerId?: string | undefined;
}

const transports = new Map<string, OwnedTransport>();

mcpRouter.get("/", async (req, res) => {
  // Generated here, never taken from the client-supplied request ID, so one
  // client cannot replace another's connection.
  const mcpSessionId = crypto.randomUUID();
  const ownerId = req.apiKey?.id;

  const transport = new SSEServerTransport(`/mcp/messages?mcpSessionId=${mcpSessionId}`, res);
  const server = createMcpServer(ownerId);
  transports.set(mcpSessionId, { transport, ownerId });

  res.on("close", () => {
    transports.delete(mcpSessionId);
    server.close().catch((err: unknown) => {
      logger.warn({ err, mcpSessionId }, "failed to close MCP server");
    });
  });

  await server.connect(transport);
});

mcpRouter.post("/messages", async (req, res) => {
  const { mcpSessionId } = req.query;
  const entry =
    typeof mcpSessionId === "string" ? transports.get(mcpSessionId) : undefined;

  if (!entry) {
    res.status(404).json({ error: "Session not found or disconnected" });
    return;
  }

  try {
    assertOwnership({ ownerId: entry.ownerId }, req.apiKey?.id);
  } catch (err: any) {
    res.status(err.statusCode ?? 403).json({ error: err.message });
    return;
  }

  // express.json() has already consumed the stream, so pass the parsed body.
  await entry.transport.handlePostMessage(req, res, req.body);
});
