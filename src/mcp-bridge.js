import fs from "node:fs/promises";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { PROJECT_ROOT } from "./config.js";

const activeClients = new Map();

function isSelfServer(serverName, entry, config) {
  const lowerName = serverName.toLowerCase();
  if (
    lowerName === "gemini-mcp-hub" ||
    lowerName === "local-bridge-mcp" ||
    lowerName === "gemini-worker"
  ) {
    return true;
  }

  const url = entry?.url || entry?.serverUrl || "";
  if (
    url &&
    (url.includes(`:${config.port}/mcp`) ||
      url.includes(`127.0.0.1:${config.port}`) ||
      url.includes(`localhost:${config.port}`))
  ) {
    return true;
  }

  const argsStr = Array.isArray(entry?.args) ? entry.args.join(" ") : "";
  if (argsStr && path.resolve(argsStr).toLowerCase().includes(PROJECT_ROOT.toLowerCase())) {
    return true;
  }

  return false;
}

export async function loadDownstreamServerConfigs(config) {
  if (!config.enableMcpBridge) {
    return { servers: {}, configPath: config.downstreamMcpConfig, disabled: true };
  }

  try {
    const raw = await fs.readFile(config.downstreamMcpConfig, "utf8");
    if (!raw.trim()) {
      return { servers: {}, configPath: config.downstreamMcpConfig, disabled: false };
    }
    const parsed = JSON.parse(raw);
    const map = parsed.mcpServers || {};
    const filtered = {};

    for (const [name, entry] of Object.entries(map)) {
      if (!entry || typeof entry !== "object") continue;
      if (isSelfServer(name, entry, config)) continue;
      filtered[name] = entry;
    }

    return { servers: filtered, configPath: config.downstreamMcpConfig, disabled: false };
  } catch (err) {
    return {
      servers: {},
      configPath: config.downstreamMcpConfig,
      disabled: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function getOrConnectClient(serverName, entry) {
  if (activeClients.has(serverName)) {
    return activeClients.get(serverName);
  }

  const client = new Client(
    { name: "gemini-mcp-hub-bridge", version: "2.0.0" },
    { capabilities: {} }
  );

  let transport;
  const remoteUrl = entry.url || entry.serverUrl;
  if (remoteUrl) {
    transport = new StreamableHTTPClientTransport(new URL(remoteUrl), {
      requestInit: entry.headers ? { headers: entry.headers } : undefined,
    });
  } else if (entry.command) {
    transport = new StdioClientTransport({
      command: entry.command,
      args: Array.isArray(entry.args) ? entry.args : [],
      env: { ...process.env, ...(entry.env || {}) },
      stderr: "pipe",
    });
  } else {
    throw new Error(`Invalid downstream MCP config for "${serverName}": missing command or url.`);
  }

  await client.connect(transport);
  activeClients.set(serverName, client);
  return client;
}

export async function listDownstreamMcps(config, serverName = null) {
  if (!config.enableMcpBridge) {
    throw new Error("Downstream MCP bridge is disabled (ENABLE_MCP_BRIDGE=false).");
  }

  const { servers, configPath, error } = await loadDownstreamServerConfigs(config);

  if (serverName) {
    const entry = servers[serverName];
    if (!entry) {
      throw new Error(
        `Downstream MCP server "${serverName}" not found in "${configPath}". Available: ${
          Object.keys(servers).join(", ") || "(none)"
        }`
      );
    }
    const client = await getOrConnectClient(serverName, entry);
    const { tools } = await client.listTools();
    return {
      serverName,
      transport: entry.url || entry.serverUrl ? "streamable-http" : "stdio",
      tools: tools.map((t) => ({
        name: t.name,
        description: t.description || "",
        inputSchema: t.inputSchema,
      })),
    };
  }

  return {
    configPath,
    note: error || undefined,
    servers: Object.entries(servers).map(([name, entry]) => ({
      name,
      transport: entry.url || entry.serverUrl ? "streamable-http" : "stdio",
      connected: activeClients.has(name),
    })),
  };
}

export async function callDownstreamMcp(serverName, toolName, args, config) {
  if (!config.enableMcpBridge) {
    throw new Error("Downstream MCP bridge is disabled (ENABLE_MCP_BRIDGE=false).");
  }

  const { servers, configPath } = await loadDownstreamServerConfigs(config);
  const entry = servers[serverName];
  if (!entry) {
    throw new Error(
      `Downstream MCP server "${serverName}" not found in "${configPath}".`
    );
  }

  try {
    const client = await getOrConnectClient(serverName, entry);
    return await client.callTool({
      name: toolName,
      arguments: args && typeof args === "object" ? args : {},
    });
  } catch (err) {
    // Drop cached client on transport error so next call reconnects cleanly
    const cached = activeClients.get(serverName);
    if (cached) {
      activeClients.delete(serverName);
      try {
        await cached.close();
      } catch {
        // ignore close errors
      }
    }
    throw err;
  }
}

export async function closeAllDownstreamClients() {
  for (const [name, client] of activeClients.entries()) {
    activeClients.delete(name);
    try {
      await client.close();
    } catch {
      // ignore
    }
  }
}
