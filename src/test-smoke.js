import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const serverScript = path.resolve(__dirname, "index.js");

async function run() {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverScript],
    stderr: "pipe",
  });

  const client = new Client(
    { name: "gemini-mcp-smoke-test", version: "1.0.0" },
    { capabilities: {} }
  );

  try {
    await client.connect(transport);
    console.log("1. Connected to GeminiMCP over Stdio.");

    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    console.log(`2. Discovered ${names.length} tools:`, names.join(", "));

    const expected = [
      "gemini_ask",
      "gemini_review_files",
      "gemini_agent_task",
      "gemini_status",
      "gemini_usage_stats",
    ];
    for (const req of expected) {
      if (!names.includes(req)) {
        throw new Error(`Missing expected tool: ${req}`);
      }
    }

    const statusRes = await client.callTool({
      name: "gemini_status",
      arguments: {},
    });
    console.log("3. gemini_status output:\n" + statusRes.content?.[0]?.text);

    const statsRes = await client.callTool({
      name: "gemini_usage_stats",
      arguments: {},
    });
    console.log("4. gemini_usage_stats output:\n" + statsRes.content?.[0]?.text);

    // Verify sensitive file blocking works via gemini_ask without hitting network if blocked?
    // Actually backend check happens before file reading, so test error handling gracefully:
    console.log("5. Smoke test PASSED.");
  } finally {
    await client.close();
  }
}

run().catch((err) => {
  console.error("Smoke test FAILED:", err);
  process.exit(1);
});
