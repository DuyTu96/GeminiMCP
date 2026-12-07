import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const PROJECT_ROOT = path.resolve(__dirname, "..");
const ENV_FILE_PATH = path.join(PROJECT_ROOT, ".env");

// Snapshot explicit host env vars at startup so .env edits hot-reload cleanly
const INITIAL_PROCESS_ENV = { ...process.env };

function readMergedEnv() {
  let fileEnv = {};
  try {
    if (fs.existsSync(ENV_FILE_PATH)) {
      fileEnv = dotenv.parse(fs.readFileSync(ENV_FILE_PATH, "utf8"));
    }
  } catch {
    fileEnv = {};
  }

  const merged = { ...fileEnv };
  for (const [key, val] of Object.entries(INITIAL_PROCESS_ENV)) {
    if (val !== undefined && String(val).trim() !== "") {
      merged[key] = val;
    }
  }
  return merged;
}

function parsePositiveInt(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseBool(value, fallback = false) {
  if (value === undefined || value === null || String(value).trim() === "") {
    return fallback;
  }
  const normalized = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return fallback;
}

function parsePathList(value) {
  if (!value || !String(value).trim()) return [];
  const sep = process.platform === "win32" ? ";" : ":";
  return String(value)
    .split(sep)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((p) => path.resolve(p));
}

export function loadConfig() {
  const env = readMergedEnv();
  const homeDir = os.homedir();

  const defaultMcpConfig = path.join(homeDir, ".gemini", "config", "mcp_config.json");
  const extraSkillsDirs = parsePathList(env.SKILLS_DIRS);
  const defaultSkillsDirs = [
    path.join(homeDir, ".gemini", "config", "skills"),
    path.join(homeDir, ".gemini", "antigravity", "builtin", "skills"),
  ];

  const secretPath = (env.MCP_SECRET_PATH || "")
    .trim()
    .replace(/^\/+|\/+$/g, "");

  return {
    host: (env.HOST || "127.0.0.1").trim(),
    port: parsePositiveInt(env.PORT, 3333),
    authToken: (env.MCP_AUTH_TOKEN || "").trim(),
    secretPath,
    allowedRoots: parsePathList(env.ALLOWED_ROOTS),
    enableWriteTools: parseBool(env.ENABLE_WRITE_TOOLS, true),
    enableShellTools: parseBool(env.ENABLE_SHELL_TOOLS, true),
    enableLocalAgent: parseBool(env.ENABLE_LOCAL_AGENT, true),
    enableMcpBridge: parseBool(env.ENABLE_MCP_BRIDGE, true),
    maxFileBytes: parsePositiveInt(env.MAX_FILE_BYTES, 250_000),
    maxOutputChars: parsePositiveInt(env.MAX_OUTPUT_CHARS, 30_000),
    commandTimeoutMs: parsePositiveInt(env.COMMAND_TIMEOUT_MS, 60_000),
    agentTimeoutMs: parsePositiveInt(env.AGENT_TIMEOUT_MS, 300_000),
    skillsDirs: [...new Set([...extraSkillsDirs, ...defaultSkillsDirs])],
    pluginsRoot: path.join(homeDir, ".gemini", "config", "plugins"),
    downstreamMcpConfig: (env.DOWNSTREAM_MCP_CONFIG || defaultMcpConfig).trim(),
  };
}

export const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  ".next",
  ".nuxt",
  "dist",
  "build",
  "out",
  ".venv",
  "venv",
  "__pycache__",
  ".cache",
  ".turbo",
  "coverage",
  "target",
  "bin",
  "obj",
]);

export const SENSITIVE_FILE_PATTERNS = [
  /^\.env($|\.)/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /\.jks$/i,
  /^id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$/i,
  /credentials.*\.json$/i,
  /service[-_]?account.*\.json$/i,
  /\.npmrc$/i,
  /\.pypirc$/i,
  /\.netrc$/i,
];

export const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".bmp",
  ".ico",
  ".svgz",
  ".pdf",
  ".zip",
  ".tar",
  ".gz",
  ".7z",
  ".rar",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".wasm",
  ".mp3",
  ".mp4",
  ".wav",
  ".avi",
  ".mov",
  ".ttf",
  ".otf",
  ".woff",
  ".woff2",
  ".sqlite",
  ".db",
  ".bin",
  ".dat",
]);
