#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { loadConfig } from "./config.js";
import {
  checkGeminiCliAvailable,
  getUsageStats,
  resolveBackend,
  runGeminiApiAgentTask,
  runGeminiApiPrompt,
  runGeminiCliPrompt,
} from "./gemini-client.js";
import {
  assertAllowedPath,
  collectFilesContext,
  listDirectoryTree,
} from "./workspace.js";

const server = new McpServer({
  name: "gemini-mcp-worker",
  version: "1.0.0",
});

function formatMetaFooter({ backend, model, durationMs, usage, extra = [] }) {
  const lines = [
    "---",
    `[GeminiMCP] backend=${backend} | model=${model} | duration=${durationMs}ms`,
  ];
  if (usage && usage.totalTokens > 0) {
    lines.push(
      `[Tokens] prompt=${usage.promptTokens} | cached=${usage.cachedTokens} (${usage.cacheHitPercent}%) | output=${usage.candidateTokens} | total=${usage.totalTokens}`
    );
  }
  for (const line of extra) {
    lines.push(line);
  }
  return lines.join("\n");
}

function errorResponse(err) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [{ type: "text", text: `GeminiMCP Error: ${message}` }],
  };
}

// Tool 1: gemini_ask — Direct prompt with optional local file context
server.tool(
  "gemini_ask",
  "Delegate a prompt (optionally attaching local project files) to Gemini API or Gemini CLI worker. Saves parent agent context and quota.",
  {
    prompt: z.string().min(1).describe("The question, instruction, or drafting task for Gemini."),
    files: z
      .array(z.string())
      .optional()
      .describe("Optional list of local file paths (absolute or relative to workspaceDir) to attach as context."),
    workspaceDir: z
      .string()
      .optional()
      .describe("Optional base directory for resolving relative paths in `files`."),
    model: z
      .string()
      .optional()
      .describe("Gemini model name (e.g. 'gemini-4-hydrogen', 'gemini-4-neon', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'). Defaults to GEMINI_DEFAULT_MODEL."),
    systemInstruction: z
      .string()
      .optional()
      .describe("Optional system prompt to guide Gemini's style or role."),
    temperature: z
      .number()
      .min(0)
      .max(2)
      .optional()
      .describe("Optional sampling temperature (0-2, API backend only)."),
    backend: z
      .enum(["auto", "api", "cli"])
      .optional()
      .describe("Override backend: 'auto' (default), 'api' (Gemini API), or 'cli' (Gemini CLI)."),
  },
  async ({ prompt, files, workspaceDir, model, systemInstruction, temperature, backend }) => {
    try {
      const config = loadConfig();
      const activeBackend = await resolveBackend(backend, config);

      let fullPrompt = prompt;
      const extraNotes = [];

      if (files && files.length > 0) {
        if (workspaceDir) assertAllowedPath(workspaceDir, config);
        const collected = await collectFilesContext(files, config, workspaceDir || null);
        if (collected.contextText) {
          fullPrompt = `${prompt}\n\n## Attached Project Files\n\n${collected.contextText}`;
        }
        extraNotes.push(
          `[Files] included=${collected.includedCount} (${collected.totalBytes} bytes)` +
            (collected.skipped.length > 0
              ? ` | skipped=${collected.skipped.map((s) => `${s.file} (${s.reason})`).join("; ")}`
              : "")
        );
      }

      const result =
        activeBackend === "api"
          ? await runGeminiApiPrompt({
              prompt: fullPrompt,
              model,
              systemInstruction,
              temperature,
              config,
            })
          : await runGeminiCliPrompt({
              prompt: systemInstruction
                ? `${systemInstruction}\n\n${fullPrompt}`
                : fullPrompt,
              model,
              cwd: workspaceDir || undefined,
              config,
            });

      const output = `${result.text}\n\n${formatMetaFooter({
        ...result,
        extra: extraNotes,
      })}`;

      return {
        content: [{ type: "text", text: output }],
      };
    } catch (err) {
      return errorResponse(err);
    }
  }
);

// Tool 2: gemini_review_files — Batch review / summarize / audit files in a directory
server.tool(
  "gemini_review_files",
  "Scan a directory or specific files and have Gemini review, summarize, find bugs, or explain architecture without loading all files into the parent agent's context.",
  {
    workspaceDir: z.string().min(1).describe("Absolute path to the project directory."),
    instruction: z
      .string()
      .min(1)
      .describe("What Gemini should do with the files (e.g. 'Find bugs and security issues', 'Summarize module architecture')."),
    files: z
      .array(z.string())
      .optional()
      .describe("Optional specific file paths (relative to workspaceDir). If omitted, scans workspaceDir up to maxFiles."),
    extensions: z
      .array(z.string())
      .optional()
      .describe("Optional file extensions filter when scanning workspaceDir, e.g. ['.ts', '.js', '.py']."),
    maxFiles: z
      .number()
      .int()
      .min(1)
      .max(60)
      .optional()
      .describe("Maximum number of files to collect when scanning workspaceDir (default 20)."),
    model: z.string().optional().describe("Gemini model override."),
    backend: z.enum(["auto", "api", "cli"]).optional().describe("Backend override."),
  },
  async ({ workspaceDir, instruction, files, extensions, maxFiles = 20, model, backend }) => {
    try {
      const config = loadConfig();
      const safeRoot = assertAllowedPath(workspaceDir, config);
      const activeBackend = await resolveBackend(backend, config);

      let targetFiles = files;
      if (!targetFiles || targetFiles.length === 0) {
        const tree = await listDirectoryTree(safeRoot, config, {
          workspaceDir: safeRoot,
          maxDepth: 4,
          maxEntries: maxFiles * 3,
          extensions,
        });
        targetFiles = tree.entries
          .filter((e) => e.type === "file")
          .slice(0, maxFiles)
          .map((e) => e.path);
      }

      if (targetFiles.length === 0) {
        return {
          content: [
            {
              type: "text",
              text: `No matching readable text files found in "${safeRoot}".`,
            },
          ],
        };
      }

      const collected = await collectFilesContext(targetFiles, config, safeRoot);
      const prompt = [
        `Workspace: ${safeRoot}`,
        `Instruction: ${instruction}`,
        "Provide concrete findings with exact file paths and actionable suggestions.",
        "",
        "## Project Files",
        "",
        collected.contextText,
      ].join("\n");

      const result =
        activeBackend === "api"
          ? await runGeminiApiPrompt({
              prompt,
              model,
              systemInstruction:
                "You are a senior software engineer reviewing local project files. Be accurate, structured, and concise.",
              config,
            })
          : await runGeminiCliPrompt({
              prompt,
              model,
              cwd: safeRoot,
              config,
            });

      const extra = [
        `[Reviewed] ${collected.includedCount} files (${collected.totalBytes} bytes)`,
      ];
      if (collected.skipped.length > 0) {
        extra.push(
          `[Skipped] ${collected.skipped.map((s) => `${s.file}: ${s.reason}`).join("; ")}`
        );
      }

      return {
        content: [
          {
            type: "text",
            text: `${result.text}\n\n${formatMetaFooter({ ...result, extra })}`,
          },
        ],
      };
    } catch (err) {
      return errorResponse(err);
    }
  }
);

// Tool 3: gemini_agent_task — Autonomous read-only codebase exploration worker
server.tool(
  "gemini_agent_task",
  "Run a multi-step read-only Gemini worker that explores a project directory (list_dir, search_text, read_file) and returns a complete research report, debugging diagnosis, or implementation plan.",
  {
    workspaceDir: z.string().min(1).describe("Absolute path to the project directory to explore."),
    task: z
      .string()
      .min(1)
      .describe("Clear research, debugging, or planning task for the Gemini worker."),
    model: z.string().optional().describe("Gemini model override (e.g. 'gemini-4-hydrogen', 'gemini-4-neon', 'gemini-3.8-flash', 'gemini-3.5-flash-lite')."),
    maxSteps: z
      .number()
      .int()
      .min(1)
      .max(20)
      .optional()
      .describe("Maximum tool-calling steps in API mode (default from MAX_AGENT_STEPS, usually 10)."),
    systemInstruction: z.string().optional().describe("Optional extra system instruction."),
    backend: z.enum(["auto", "api", "cli"]).optional().describe("Backend override."),
  },
  async ({ workspaceDir, task, model, maxSteps, systemInstruction, backend }) => {
    try {
      const config = loadConfig();
      const safeRoot = assertAllowedPath(workspaceDir, config);
      const activeBackend = await resolveBackend(backend, config);

      if (activeBackend === "api") {
        const result = await runGeminiApiAgentTask({
          task,
          workspaceDir: safeRoot,
          model,
          maxSteps,
          systemInstruction,
          config,
        });

        const traceSummary =
          result.toolTrace.length > 0
            ? `[AgentSteps] ${result.toolTrace.length} calls: ${result.toolTrace
                .map((t) => `${t.tool}(${JSON.stringify(t.args)})`)
                .join(" -> ")}`
            : "[AgentSteps] 0 tool calls";

        return {
          content: [
            {
              type: "text",
              text: `${result.text}\n\n${formatMetaFooter({
                ...result,
                extra: [traceSummary],
              })}`,
            },
          ],
        };
      }

      // CLI backend runs inside safeRoot
      const cliPrompt = [
        systemInstruction ? `${systemInstruction}\n` : "",
        `You are inspecting the workspace at: ${safeRoot}`,
        "Do not modify files; only inspect and answer the task clearly with exact file paths.",
        "",
        `Task:\n${task}`,
      ].join("\n");

      const result = await runGeminiCliPrompt({
        prompt: cliPrompt,
        model,
        cwd: safeRoot,
        config,
      });

      return {
        content: [
          {
            type: "text",
            text: `${result.text}\n\n${formatMetaFooter(result)}`,
          },
        ],
      };
    } catch (err) {
      return errorResponse(err);
    }
  }
);

// Tool 4: gemini_status — Inspect backend readiness, config & recommended models
server.tool(
  "gemini_status",
  "Check GeminiMCP configuration, available backends (Gemini API key vs Gemini CLI), allowed roots, and recommended models.",
  {},
  async () => {
    try {
      const config = loadConfig();
      const cliInfo = await checkGeminiCliAvailable(config.cliCommand);

      const status = {
        configuredBackend: config.backend,
        defaultModel: config.defaultModel,
        apiBackendReady: Boolean(config.apiKey),
        cliBackendReady: cliInfo.available,
        cliVersion: cliInfo.version,
        allowedRoots: config.allowedRoots.length > 0 ? config.allowedRoots : ["(unrestricted, sensitive files blocked)"],
        limits: {
          maxFileBytes: config.maxFileBytes,
          maxTotalBytes: config.maxTotalBytes,
          maxAgentSteps: config.maxAgentSteps,
        },
        recommendedModels: [
          "gemini-4-hydrogen (mặc định — suy luận sâu, mạnh cho phân tích/review/debug phức tạp)",
          "gemini-4-neon / gemini-4-carbon / gemini-4-argon (dòng Gemini 4 hiệu năng cao)",
          "gemini-3.8-flash / gemini-3.5-flash (cân bằng tốc độ và chất lượng code)",
          "gemini-3.5-flash-lite / gemini-3.1-flash-lite (rất nhanh, gọn nhẹ cho tóm tắt/đọc nhanh)",
          "gemini-3.1-pro-preview (dòng Pro suy luận tốt)",
        ],
      };

      return {
        content: [{ type: "text", text: JSON.stringify(status, null, 2) }],
      };
    } catch (err) {
      return errorResponse(err);
    }
  }
);

// Tool 5: gemini_usage_stats — Token & cache hit meter for this MCP session
server.tool(
  "gemini_usage_stats",
  "View token consumption, cache hit percentage, and recent requests handled by GeminiMCP during this session.",
  {},
  async () => {
    const stats = getUsageStats();
    return {
      content: [{ type: "text", text: JSON.stringify(stats, null, 2) }],
    };
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("[GeminiMCP] Server running on stdio transport.");
}

main().catch((err) => {
  console.error("[GeminiMCP] Fatal error:", err);
  process.exit(1);
});
