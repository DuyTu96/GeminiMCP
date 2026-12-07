#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { closeAllDownstreamClients } from "./mcp-bridge.js";
import { createHubServer } from "./server.js";

async function main() {
  const server = createHubServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("[GeminiMCP Hub] Server running on stdio transport.");

  const shutdown = async () => {
    await closeAllDownstreamClients();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("[GeminiMCP Hub] Fatal error:", err);
  process.exit(1);
});
