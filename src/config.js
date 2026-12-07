import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const PROJECT_ROOT = path.resolve(__dirname, "..");
const ENV_FILE_PATH = path.join(PROJECT_ROOT, ".env");

// Snapshot env vars passed explicitly by the host process (e.g. mcp_config.json)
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

  // Non-empty values from host process env take precedence over .env,
  // while changes in .env hot-reload immediately when not overridden in mcp_config.json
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

function parseRoots(value) {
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

  const apiKey = (env.GEMINI_API_KEY || env.GOOGLE_API_KEY || "").trim();

  const rawBackend = (env.GEMINI_BACKEND || "auto").trim().toLowerCase();
  const backend = ["auto", "api", "cli"].includes(rawBackend) ? rawBackend : "auto";

  return {
    backend,
    apiKey,
    defaultModel: (env.GEMINI_DEFAULT_MODEL || "gemini-4-hydrogen").trim(),
    allowedRoots: parseRoots(env.ALLOWED_ROOTS),
    maxFileBytes: parsePositiveInt(env.MAX_FILE_BYTES, 200_000),
    maxTotalBytes: parsePositiveInt(env.MAX_TOTAL_BYTES, 600_000),
    maxAgentSteps: parsePositiveInt(env.MAX_AGENT_STEPS, 10),
    cliCommand: (env.GEMINI_CLI_COMMAND || "gemini").trim(),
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
