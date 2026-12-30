import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createMcpServer } from "./server.js";
import { prepareHost } from "../bootstrap.js";
import { installShutdownHandler } from "../shutdown.js";
import { startSessionReaper } from "../session/session.js";
import { loadEgressPolicy } from "../vm/egress-policy.js";

// Stdio transport: trusted transport boundary (local process execution).
// Authentication is not required because the caller (IDE, CLI) has already
// authenticated by virtue of spawning this process on the host machine.
// ownerId is undefined — all sessions created via stdio are unowned.
async function main() {
  // Keep this process's records apart from the HTTP server's manifest.
  process.env.SESSION_MANIFEST_PATH ??=
    "/var/lib/agent-sandbox/sessions-mcp-stdio.json";

  loadEgressPolicy();
  prepareHost({ reclaim: false });
  startSessionReaper();

  const server = createMcpServer();
  const shutdown = installShutdownHandler();
  // The client closing stdin is how a stdio MCP server is told to exit.
  process.stdin.once("end", () => void shutdown("stdin closed"));

  await server.connect(new StdioServerTransport());
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
