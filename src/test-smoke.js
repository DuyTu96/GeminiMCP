import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { PROJECT_ROOT } from "./config.js";
import { createHttpMcpServer } from "./http-server.js";

const TEST_TOKEN = "smoke-test-secret-token-12345";

function parseToolJson(result) {
  assert.ok(!result.isError, `Unexpected tool error: ${result.content?.[0]?.text}`);
  return JSON.parse(result.content[0].text);
}

async function run() {
  const httpServer = createHttpMcpServer({
    authToken: TEST_TOKEN,
    secretPath: "",
    allowedRoots: [PROJECT_ROOT],
    enableWriteTools: true,
    enableShellTools: true,
    enableLocalAgent: true,
    enableMcpBridge: true,
  });

  await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const { port } = httpServer.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const mcpUrl = `${baseUrl}/mcp`;
  const tempFile = path.join(PROJECT_ROOT, ".smoke-temp-test.txt");

  const client = new Client(
    { name: "gemini-mcp-hub-smoke-test", version: "2.0.0" },
    { capabilities: {} }
  );

  try {
    // 1. Health check
    const healthResp = await fetch(`${baseUrl}/health`);
    assert.equal(healthResp.status, 200);
    const healthJson = await healthResp.json();
    assert.equal(healthJson.status, "ok");
    console.log("1. GET /health -> 200 OK");

    // 2. Unauthorized request must be rejected with 401
    const unauthResp = await fetch(mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.equal(unauthResp.status, 401);
    console.log("2. Unauthorized POST /mcp -> 401 Blocked");

    // 3. Connect with official StreamableHTTPClientTransport + Bearer token
    const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
      requestInit: {
        headers: { Authorization: `Bearer ${TEST_TOKEN}` },
      },
    });
    await client.connect(transport);
    console.log("3. Connected over Streamable HTTP with Bearer auth.");

    // 4. Verify all 12 tools are exposed
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    const expected = [
      "hub_status",
      "list_dir",
      "read_file",
      "search_text",
      "write_file",
      "edit_file",
      "list_skills",
      "read_skill",
      "list_downstream_mcps",
      "call_downstream_mcp",
      "run_command",
      "delegate_local_agent",
    ];
    for (const req of expected) {
      assert.ok(names.includes(req), `Missing tool: ${req}`);
    }
    console.log(`4. Discovered all ${names.length} tools.`);

    // 5. hub_status
    const status = parseToolJson(await client.callTool({ name: "hub_status", arguments: {} }));
    assert.equal(status.server, "gemini-mcp-hub");
    console.log(
      `5. hub_status OK (skills=${status.skillsDiscovered}, agy=${status.localAgentClis?.agy?.available})`
    );

    // 6. list_dir, read_file, search_text
    const dir = parseToolJson(
      await client.callTool({
        name: "list_dir",
        arguments: { dirPath: PROJECT_ROOT, maxDepth: 2 },
      })
    );
    assert.ok(dir.entries.length > 0);

    const pkg = parseToolJson(
      await client.callTool({
        name: "read_file",
        arguments: { filePath: "package.json", workspaceDir: PROJECT_ROOT, maxLines: 10 },
      })
    );
    assert.ok(pkg.content.includes("gemini-mcp-hub"));

    const search = parseToolJson(
      await client.callTool({
        name: "search_text",
        arguments: { workspaceDir: PROJECT_ROOT, query: "delegate_local_agent" },
      })
    );
    assert.ok(search.matches.length > 0);
    console.log(
      `6. Workspace read/search OK (entries=${dir.entries.length}, matches=${search.matches.length})`
    );

    // 7. write_file & edit_file
    parseToolJson(
      await client.callTool({
        name: "write_file",
        arguments: {
          filePath: tempFile,
          content: "hello gemini hub\nline 2\n",
          overwrite: true,
        },
      })
    );
    parseToolJson(
      await client.callTool({
        name: "edit_file",
        arguments: {
          filePath: tempFile,
          target: "hello gemini hub",
          replacement: "hello world",
        },
      })
    );
    const edited = await fs.readFile(tempFile, "utf8");
    assert.ok(edited.startsWith("hello world"));
    console.log("7. write_file + edit_file OK.");

    // 8. Security guards: sensitive file & path traversal must fail
    const envRes = await client.callTool({
      name: "read_file",
      arguments: { filePath: ".env.example", workspaceDir: PROJECT_ROOT },
    });
    assert.equal(envRes.isError, true);

    const travRes = await client.callTool({
      name: "read_file",
      arguments: { filePath: "..\\outside.txt", workspaceDir: PROJECT_ROOT },
    });
    assert.equal(travRes.isError, true);
    console.log("8. Security guards (sensitive file + path traversal) BLOCKED properly.");

    // 9. list_skills & list_downstream_mcps
    const skills = parseToolJson(await client.callTool({ name: "list_skills", arguments: {} }));
    const mcps = parseToolJson(
      await client.callTool({ name: "list_downstream_mcps", arguments: {} })
    );
    console.log(
      `9. Bridges OK (skills=${skills.count}, downstreamMcps=${mcps.servers.length})`
    );

    // 10. run_command
    const cmdRes = parseToolJson(
      await client.callTool({
        name: "run_command",
        arguments: { command: "node -v", workspaceDir: PROJECT_ROOT },
      })
    );
    assert.equal(cmdRes.exitCode, 0);
    assert.ok(cmdRes.stdout.startsWith("v"));
    console.log(`10. run_command OK (node ${cmdRes.stdout})`);

    console.log("\nALL SMOKE TESTS PASSED!");
  } finally {
    await fs.rm(tempFile, { force: true }).catch(() => {});
    await client.close().catch(() => {});
    await new Promise((resolve) => httpServer.close(resolve));
  }
}

run().catch((err) => {
  console.error("Smoke test FAILED:", err);
  process.exit(1);
});
