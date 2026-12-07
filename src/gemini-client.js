import { spawn } from "node:child_process";
import { GoogleGenAI, Type } from "@google/genai";
import {
  listDirectoryTree,
  readTextFileSafe,
  searchTextInWorkspace,
} from "./workspace.js";

const usageStats = {
  startedAt: new Date().toISOString(),
  totalRequests: 0,
  byBackend: {
    api: 0,
    cli: 0,
  },
  byModel: {},
  tokens: {
    prompt: 0,
    candidates: 0,
    cached: 0,
    thoughts: 0,
    total: 0,
  },
  recentRequests: [],
};

export function getUsageStats() {
  return structuredClone(usageStats);
}

function recordUsage({ backend, model, usageMetadata, durationMs }) {
  usageStats.totalRequests += 1;
  usageStats.byBackend[backend] = (usageStats.byBackend[backend] || 0) + 1;

  const modelKey = model || "default";
  if (!usageStats.byModel[modelKey]) {
    usageStats.byModel[modelKey] = {
      requests: 0,
      promptTokens: 0,
      candidateTokens: 0,
      cachedTokens: 0,
      totalTokens: 0,
    };
  }

  const prompt = usageMetadata?.promptTokenCount || 0;
  const candidates = usageMetadata?.candidatesTokenCount || 0;
  const cached = usageMetadata?.cachedContentTokenCount || 0;
  const thoughts = usageMetadata?.thoughtsTokenCount || 0;
  const total = usageMetadata?.totalTokenCount || prompt + candidates + thoughts;

  usageStats.byModel[modelKey].requests += 1;
  usageStats.byModel[modelKey].promptTokens += prompt;
  usageStats.byModel[modelKey].candidateTokens += candidates;
  usageStats.byModel[modelKey].cachedTokens += cached;
  usageStats.byModel[modelKey].totalTokens += total;

  usageStats.tokens.prompt += prompt;
  usageStats.tokens.candidates += candidates;
  usageStats.tokens.cached += cached;
  usageStats.tokens.thoughts += thoughts;
  usageStats.tokens.total += total;

  const cacheHitRatio = prompt > 0 ? Number(((cached / prompt) * 100).toFixed(1)) : 0;

  usageStats.recentRequests.unshift({
    timestamp: new Date().toISOString(),
    backend,
    model: modelKey,
    durationMs,
    promptTokens: prompt,
    candidateTokens: candidates,
    cachedTokens: cached,
    cacheHitPercent: cacheHitRatio,
    totalTokens: total,
  });

  if (usageStats.recentRequests.length > 25) {
    usageStats.recentRequests.length = 25;
  }

  return {
    promptTokens: prompt,
    candidateTokens: candidates,
    cachedTokens: cached,
    thoughtsTokens: thoughts,
    totalTokens: total,
    cacheHitPercent: cacheHitRatio,
  };
}

export function checkGeminiCliAvailable(cliCommand = "gemini") {
  return new Promise((resolve) => {
    const child = spawn(cliCommand, ["--version"], {
      shell: process.platform === "win32",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        resolve({ available: false, version: null, error: "Timed out" });
      }
    }, 5000);

    child.stdout.on("data", (d) => {
      stdout += d.toString();
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString();
    });

    child.on("error", (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ available: false, version: null, error: err.message });
      }
    });

    child.on("close", (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        if (code === 0) {
          resolve({
            available: true,
            version: (stdout || stderr).trim() || "installed",
            error: null,
          });
        } else {
          resolve({
            available: false,
            version: null,
            error: (stderr || stdout || `Exit code ${code}`).trim(),
          });
        }
      }
    });
  });
}

export async function resolveBackend(requestedBackend, config) {
  const mode = (requestedBackend || config.backend || "auto").toLowerCase();

  if (mode === "api") {
    if (!config.apiKey) {
      throw new Error(
        "Backend 'api' requested, but GEMINI_API_KEY is not set. Add GEMINI_API_KEY to .env or mcp_config.json."
      );
    }
    return "api";
  }

  if (mode === "cli") {
    const cli = await checkGeminiCliAvailable(config.cliCommand);
    if (!cli.available) {
      throw new Error(
        `Backend 'cli' requested, but '${config.cliCommand}' was not found. Install it with: npm install -g @google/gemini-cli`
      );
    }
    return "cli";
  }

  // auto mode
  if (config.apiKey) {
    return "api";
  }

  const cli = await checkGeminiCliAvailable(config.cliCommand);
  if (cli.available) {
    return "cli";
  }

  throw new Error(
    "No Gemini backend available. Either set GEMINI_API_KEY (from https://aistudio.google.com/apikey) in .env / mcp_config.json, OR install Gemini CLI (`npm install -g @google/gemini-cli` and run `gemini` to sign in)."
  );
}

function getApiClient(config) {
  return new GoogleGenAI({ apiKey: config.apiKey });
}

export async function runGeminiApiPrompt({
  prompt,
  model,
  systemInstruction,
  temperature,
  config,
}) {
  const ai = getApiClient(config);
  const targetModel = model || config.defaultModel;
  const started = Date.now();

  const reqConfig = {};
  if (systemInstruction) reqConfig.systemInstruction = systemInstruction;
  if (typeof temperature === "number") reqConfig.temperature = temperature;

  const response = await ai.models.generateContent({
    model: targetModel,
    contents: prompt,
    config: Object.keys(reqConfig).length > 0 ? reqConfig : undefined,
  });

  const durationMs = Date.now() - started;
  const usage = recordUsage({
    backend: "api",
    model: targetModel,
    usageMetadata: response.usageMetadata,
    durationMs,
  });

  return {
    backend: "api",
    model: targetModel,
    text: response.text || "",
    usage,
    durationMs,
  };
}

function parseGeminiCliJsonOutput(rawStdout) {
  const trimmed = rawStdout.trim();
  if (!trimmed) return { text: "", usageMetadata: null, modelUsed: null };

  // Gemini CLI may occasionally emit non-JSON prefix lines before the JSON payload
  const jsonStart = trimmed.indexOf("{");
  const jsonEnd = trimmed.lastIndexOf("}");
  if (jsonStart === -1 || jsonEnd === -1 || jsonEnd <= jsonStart) {
    return { text: trimmed, usageMetadata: null, modelUsed: null };
  }

  try {
    const parsed = JSON.parse(trimmed.slice(jsonStart, jsonEnd + 1));
    const text =
      typeof parsed.response === "string"
        ? parsed.response
        : typeof parsed.text === "string"
          ? parsed.text
          : trimmed;

    let usageMetadata = null;
    let modelUsed = null;

    if (parsed.stats?.models && typeof parsed.stats.models === "object") {
      const entries = Object.entries(parsed.stats.models);
      if (entries.length > 0) {
        modelUsed = entries.map(([name]) => name).join(",");
        usageMetadata = {
          promptTokenCount: 0,
          candidatesTokenCount: 0,
          cachedContentTokenCount: 0,
          thoughtsTokenCount: 0,
          totalTokenCount: 0,
        };
        for (const [, info] of entries) {
          const t = info?.tokens || {};
          usageMetadata.promptTokenCount += t.prompt || t.input || 0;
          usageMetadata.candidatesTokenCount += t.candidates || t.output || 0;
          usageMetadata.cachedContentTokenCount += t.cached || 0;
          usageMetadata.thoughtsTokenCount += t.thoughts || 0;
          usageMetadata.totalTokenCount += t.total || 0;
        }
      }
    }

    return { text, usageMetadata, modelUsed };
  } catch {
    return { text: trimmed, usageMetadata: null, modelUsed: null };
  }
}

export function runGeminiCliPrompt({
  prompt,
  model,
  cwd,
  timeoutMs = 180_000,
  config,
}) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const args = ["--approval-mode", "plan", "-o", "json"];
    if (model) {
      args.push("-m", model);
    }
    // Single-token -p value avoids Windows cmd.exe whitespace splitting; full prompt goes via stdin
    args.push("-p", "Proceed.");

    const child = spawn(config.cliCommand, args, {
      cwd: cwd || process.cwd(),
      shell: process.platform === "win32",
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        reject(new Error(`Gemini CLI timed out after ${timeoutMs}ms`));
      }
    }, timeoutMs);

    child.stdout.on("data", (d) => {
      stdout += d.toString();
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString();
    });

    child.on("error", (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Failed to spawn Gemini CLI: ${err.message}`));
      }
    });

    child.on("close", (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        const durationMs = Date.now() - started;
        if (code !== 0) {
          reject(
            new Error(
              `Gemini CLI exited with code ${code}.\nstderr: ${stderr.trim() || "(empty)"}\nstdout: ${stdout.trim() || "(empty)"}`
            )
          );
          return;
        }

        const parsed = parseGeminiCliJsonOutput(stdout);
        const resolvedModel = model || parsed.modelUsed || "gemini-cli-default";

        const usage = recordUsage({
          backend: "cli",
          model: resolvedModel,
          usageMetadata: parsed.usageMetadata,
          durationMs,
        });

        resolve({
          backend: "cli",
          model: resolvedModel,
          text: parsed.text,
          usage,
          durationMs,
        });
      }
    });

    child.stdin.write(prompt, "utf8");
    child.stdin.end();
  });
}

const READONLY_AGENT_TOOLS = [
  {
    functionDeclarations: [
      {
        name: "list_dir",
        description:
          "List files and subdirectories inside the workspace (relative path, e.g. '.' or 'src').",
        parameters: {
          type: Type.OBJECT,
          properties: {
            relativePath: {
              type: Type.STRING,
              description: "Directory relative to workspace root. Defaults to '.'.",
            },
            maxDepth: {
              type: Type.INTEGER,
              description: "Maximum traversal depth (1 to 4). Defaults to 2.",
            },
          },
        },
      },
      {
        name: "read_file",
        description:
          "Read a text file inside the workspace with optional line window.",
        parameters: {
          type: Type.OBJECT,
          properties: {
            relativePath: {
              type: Type.STRING,
              description: "File path relative to workspace root.",
            },
            startLine: {
              type: Type.INTEGER,
              description: "1-based start line. Defaults to 1.",
            },
            maxLines: {
              type: Type.INTEGER,
              description: "Maximum lines to read (up to 600). Defaults to 250.",
            },
          },
          required: ["relativePath"],
        },
      },
      {
        name: "search_text",
        description:
          "Search for a substring across text files in the workspace.",
        parameters: {
          type: Type.OBJECT,
          properties: {
            query: {
              type: Type.STRING,
              description: "Text query to search for.",
            },
            caseSensitive: {
              type: Type.BOOLEAN,
              description: "Case-sensitive search. Defaults to false.",
            },
          },
          required: ["query"],
        },
      },
    ],
  },
];

export async function runGeminiApiAgentTask({
  task,
  workspaceDir,
  model,
  maxSteps,
  systemInstruction,
  config,
}) {
  const ai = getApiClient(config);
  const targetModel = model || config.defaultModel;
  const stepLimit = Math.max(1, Math.min(maxSteps || config.maxAgentSteps, 20));
  const started = Date.now();

  const defaultSystem = [
    "You are an autonomous read-only code research & planning worker operating inside a local project workspace.",
    "Use the provided tools (list_dir, search_text, read_file) to inspect only the files relevant to the task.",
    "Do NOT invent file contents or line numbers. Cite exact relative file paths and line numbers.",
    "Be thorough yet concise so the parent agent (Antigravity) can act on your findings immediately.",
    systemInstruction || "",
  ]
    .filter(Boolean)
    .join("\n");

  const contents = [
    {
      role: "user",
      parts: [
        {
          text: `Workspace root: ${workspaceDir}\n\nTask:\n${task}`,
        },
      ],
    },
  ];

  const toolTrace = [];
  let aggregatedUsage = {
    promptTokenCount: 0,
    candidatesTokenCount: 0,
    cachedContentTokenCount: 0,
    thoughtsTokenCount: 0,
    totalTokenCount: 0,
  };

  let finalText = "";

  for (let step = 1; step <= stepLimit; step++) {
    const response = await ai.models.generateContent({
      model: targetModel,
      contents,
      config: {
        systemInstruction: defaultSystem,
        tools: READONLY_AGENT_TOOLS,
      },
    });

    if (response.usageMetadata) {
      aggregatedUsage.promptTokenCount += response.usageMetadata.promptTokenCount || 0;
      aggregatedUsage.candidatesTokenCount +=
        response.usageMetadata.candidatesTokenCount || 0;
      aggregatedUsage.cachedContentTokenCount +=
        response.usageMetadata.cachedContentTokenCount || 0;
      aggregatedUsage.thoughtsTokenCount +=
        response.usageMetadata.thoughtsTokenCount || 0;
      aggregatedUsage.totalTokenCount += response.usageMetadata.totalTokenCount || 0;
    }

    const candidateContent = response.candidates?.[0]?.content;
    if (candidateContent) {
      contents.push(candidateContent);
    }

    const calls = response.functionCalls;
    if (!calls || calls.length === 0) {
      finalText = response.text || "";
      break;
    }

    const responseParts = [];
    for (const call of calls) {
      const args = call.args || {};
      let result;
      try {
        if (call.name === "list_dir") {
          const target = args.relativePath
            ? `${workspaceDir}/${args.relativePath}`
            : workspaceDir;
          result = await listDirectoryTree(target, config, {
            workspaceDir,
            maxDepth: Math.max(1, Math.min(Number(args.maxDepth) || 2, 4)),
            maxEntries: 150,
          });
        } else if (call.name === "read_file") {
          result = await readTextFileSafe(String(args.relativePath || ""), config, {
            workspaceDir,
            startLine: Number(args.startLine) || 1,
            maxLines: Math.min(Number(args.maxLines) || 250, 600),
          });
        } else if (call.name === "search_text") {
          result = await searchTextInWorkspace(
            workspaceDir,
            String(args.query || ""),
            config,
            {
              caseSensitive: Boolean(args.caseSensitive),
              maxMatches: 40,
            }
          );
        } else {
          result = { error: `Unknown tool: ${call.name}` };
        }
      } catch (err) {
        result = { error: err instanceof Error ? err.message : String(err) };
      }

      toolTrace.push({
        step,
        tool: call.name,
        args,
        ok: !result?.error,
      });

      responseParts.push({
        functionResponse: {
          name: call.name,
          id: call.id,
          response: { result },
        },
      });
    }

    contents.push({
      role: "user",
      parts: responseParts,
    });

    if (step === stepLimit) {
      // Ask for final synthesis if step limit reached
      contents.push({
        role: "user",
        parts: [
          {
            text: "You have reached the tool step limit. Summarize your findings and answer the task now without calling more tools.",
          },
        ],
      });
      const finalResp = await ai.models.generateContent({
        model: targetModel,
        contents,
        config: { systemInstruction: defaultSystem },
      });
      if (finalResp.usageMetadata) {
        aggregatedUsage.promptTokenCount +=
          finalResp.usageMetadata.promptTokenCount || 0;
        aggregatedUsage.candidatesTokenCount +=
          finalResp.usageMetadata.candidatesTokenCount || 0;
        aggregatedUsage.cachedContentTokenCount +=
          finalResp.usageMetadata.cachedContentTokenCount || 0;
        aggregatedUsage.thoughtsTokenCount +=
          finalResp.usageMetadata.thoughtsTokenCount || 0;
        aggregatedUsage.totalTokenCount +=
          finalResp.usageMetadata.totalTokenCount || 0;
      }
      finalText = finalResp.text || "";
    }
  }

  const durationMs = Date.now() - started;
  const usage = recordUsage({
    backend: "api",
    model: targetModel,
    usageMetadata: aggregatedUsage,
    durationMs,
  });

  return {
    backend: "api",
    model: targetModel,
    text: finalText,
    stepsExecuted: toolTrace.length,
    toolTrace,
    usage,
    durationMs,
  };
}
