#!/usr/bin/env node
import crypto from "node:crypto";
import http from "node:http";
import { pathToFileURL } from "node:url";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { loadConfig } from "./config.js";
import { closeAllDownstreamClients } from "./mcp-bridge.js";
import { createHubServer } from "./server.js";

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a), "utf8");
  const bufB = Buffer.from(String(b), "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function setCorsHeaders(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Accept, Authorization, X-MCP-Token, Mcp-Session-Id, Last-Event-ID"
  );
  res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id");
}

function isAuthorized(req, urlObj, config) {
  if (!config.authToken) return true;

  const authHeader = req.headers.authorization || "";
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    if (safeEqual(token, config.authToken)) return true;
  }

  const xToken = req.headers["x-mcp-token"];
  if (typeof xToken === "string" && safeEqual(xToken.trim(), config.authToken)) {
    return true;
  }

  const queryToken = urlObj.searchParams.get("token");
  if (queryToken && safeEqual(queryToken.trim(), config.authToken)) {
    return true;
  }

  return false;
}

function getExpectedMcpPath(config) {
  return config.secretPath ? `/mcp/${config.secretPath}` : "/mcp";
}

function sendJson(res, statusCode, payload) {
  if (res.headersSent) return;
  res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

export function createHttpMcpServer(overrides = {}) {
  const httpServer = http.createServer(async (req, res) => {
    setCorsHeaders(res);

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const config = { ...loadConfig(), ...overrides };
    const urlObj = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    const pathname = urlObj.pathname.replace(/\/+$/, "") || "/";

    // Public lightweight health check (no sensitive details)
    if (req.method === "GET" && pathname === "/health") {
      sendJson(res, 200, {
        status: "ok",
        name: "gemini-mcp-hub",
        version: "2.0.0",
        transport: "streamable-http",
      });
      return;
    }

    const expectedPath = getExpectedMcpPath(config);
    if (pathname !== expectedPath) {
      sendJson(res, 404, {
        error: "Not Found",
        hint: config.secretPath
          ? "Use the configured secret MCP endpoint path."
          : "MCP endpoint is available at /mcp",
      });
      return;
    }

    if (!isAuthorized(req, urlObj, config)) {
      res.setHeader("WWW-Authenticate", 'Bearer realm="gemini-mcp-hub"');
      sendJson(res, 401, {
        error: "Unauthorized",
        message: "Valid Bearer token, X-MCP-Token header, or ?token= query parameter required.",
      });
      return;
    }

    // Stateless Streamable HTTP MCP per request (most resilient for cloud/web clients like Gemini Web)
    if (req.method !== "POST") {
      sendJson(res, 405, {
        jsonrpc: "2.0",
        error: { code: -32000, message: "Method not allowed. Use POST for stateless MCP requests." },
        id: null,
      });
      return;
    }

    const mcpServer = createHubServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    res.on("close", () => {
      transport.close().catch(() => {});
      mcpServer.close().catch(() => {});
    });

    try {
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res);
    } catch (err) {
      console.error("[GeminiMCP Hub] Request error:", err);
      sendJson(res, 500, {
        jsonrpc: "2.0",
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : "Internal server error",
        },
        id: null,
      });
    }
  });

  return httpServer;
}

async function startFromCli() {
  const config = loadConfig();
  const httpServer = createHttpMcpServer();
  const mcpPath = getExpectedMcpPath(config);

  httpServer.listen(config.port, config.host, () => {
    const baseUrl = `http://${config.host}:${config.port}`;
    console.error("============================================================");
    console.error(" GeminiMCP Hub v2.0 (Streamable HTTP) is running!");
    console.error(` Local MCP URL : ${baseUrl}${mcpPath}`);
    console.error(` Health Check  : ${baseUrl}/health`);
    console.error(
      ` Auth Token    : ${config.authToken ? "ENABLED (Bearer / X-MCP-Token / ?token=)" : "DISABLED (set MCP_AUTH_TOKEN before tunneling!)"}`
    );
    console.error(
      ` Secret Path   : ${config.secretPath ? `ENABLED (${mcpPath})` : "DISABLED (/mcp)"}`
    );
    console.error(
      ` Allowed Roots : ${config.allowedRoots.length > 0 ? config.allowedRoots.join("; ") : "(UNRESTRICTED)"}`
    );
    console.error(
      ` Toggles       : write=${config.enableWriteTools} | shell=${config.enableShellTools} | agent=${config.enableLocalAgent} | mcpBridge=${config.enableMcpBridge}`
    );
    console.error("------------------------------------------------------------");
    console.error(` Expose via ngrok      : ngrok http ${config.port}`);
    console.error(` Expose via Cloudflare : cloudflared tunnel --url ${baseUrl}`);
    console.error("============================================================");
  });

  const shutdown = async () => {
    console.error("\n[GeminiMCP Hub] Shutting down...");
    await closeAllDownstreamClients();
    httpServer.close(() => process.exit(0));
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  startFromCli().catch((err) => {
    console.error("[GeminiMCP Hub] Fatal error:", err);
    process.exit(1);
  });
}
