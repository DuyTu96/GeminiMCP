import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { loadConfig } from "./config.js";
import { callDownstreamMcp, listDownstreamMcps } from "./mcp-bridge.js";
import {
  delegateLocalAgent,
  detectLocalClis,
  runShellCommand,
} from "./shell-agent.js";
import { discoverSkills, readSkillContent } from "./skills-bridge.js";
import {
  editTextFileSafe,
  listDirectoryTree,
  readTextFileSafe,
  searchTextInWorkspace,
  writeTextFileSafe,
} from "./workspace.js";

function jsonResult(data) {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
  };
}

function errorResult(err) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [{ type: "text", text: `GeminiMCP Hub Error: ${message}` }],
  };
}

export function createHubServer() {
  const server = new McpServer({
    name: "gemini-mcp-hub",
    version: "2.0.0",
  });

  // 1. hub_status — Overview of allowed roots, toggles, local CLIs, skills & downstream MCPs
  server.tool(
    "hub_status",
    "Check Local MCP Hub status: allowed workspace roots, enabled capabilities, installed local agent CLIs (agy, claude, codex, gemini), skills count, and downstream MCP servers.",
    {
      workspaceDir: z
        .string()
        .optional()
        .describe("Optional workspace directory to include workspace-scoped skills in status."),
    },
    async ({ workspaceDir }) => {
      try {
        const config = loadConfig();
        const [clis, skills, downstream] = await Promise.all([
          detectLocalClis(),
          discoverSkills(config, workspaceDir || null).catch(() => []),
          config.enableMcpBridge
            ? listDownstreamMcps(config).catch((e) => ({
                servers: [],
                error: e.message,
              }))
            : Promise.resolve({ servers: [], disabled: true }),
        ]);

        return jsonResult({
          server: "gemini-mcp-hub",
          version: "2.0.0",
          platform: process.platform,
          allowedRoots:
            config.allowedRoots.length > 0
              ? config.allowedRoots
              : ["(unrestricted — set ALLOWED_ROOTS in .env for safety)"],
          capabilities: {
            readTools: true,
            writeTools: config.enableWriteTools,
            shellTools: config.enableShellTools,
            localAgent: config.enableLocalAgent,
            mcpBridge: config.enableMcpBridge,
          },
          localAgentClis: clis,
          skillsDiscovered: skills.length,
          downstreamMcpServers: downstream.servers || [],
        });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // 2. list_dir
  server.tool(
    "list_dir",
    "List files and subdirectories inside an allowed local directory (auto-skips node_modules, .git, and sensitive files).",
    {
      dirPath: z.string().min(1).describe("Absolute path to the directory to list."),
      maxDepth: z
        .number()
        .int()
        .min(1)
        .max(6)
        .optional()
        .describe("Maximum traversal depth (default 3)."),
      maxEntries: z
        .number()
        .int()
        .min(1)
        .max(500)
        .optional()
        .describe("Maximum number of entries to return (default 200)."),
      extensions: z
        .array(z.string())
        .optional()
        .describe("Optional file extension filter, e.g. ['.ts', '.js', '.py']."),
    },
    async ({ dirPath, maxDepth, maxEntries, extensions }) => {
      try {
        const config = loadConfig();
        const res = await listDirectoryTree(dirPath, config, {
          maxDepth,
          maxEntries,
          extensions,
        });
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // 3. read_file
  server.tool(
    "read_file",
    "Read a local text file safely with optional line range. Sensitive files (.env, *.key, *.pem) and binary files are blocked.",
    {
      filePath: z
        .string()
        .min(1)
        .describe("Absolute path to the file, or relative path when workspaceDir is provided."),
      workspaceDir: z
        .string()
        .optional()
        .describe("Optional base directory for resolving relative filePath."),
      startLine: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe("1-based start line (default 1)."),
      maxLines: z
        .number()
        .int()
        .min(1)
        .max(1500)
        .optional()
        .describe("Maximum lines to read (default 400)."),
    },
    async ({ filePath, workspaceDir, startLine, maxLines }) => {
      try {
        const config = loadConfig();
        const res = await readTextFileSafe(filePath, config, {
          workspaceDir: workspaceDir || null,
          startLine,
          maxLines,
        });
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // 4. search_text
  server.tool(
    "search_text",
    "Search for text or regex across files inside a local project directory.",
    {
      workspaceDir: z.string().min(1).describe("Absolute path to the directory to search."),
      query: z.string().min(1).describe("Substring or regex pattern to search for."),
      isRegex: z.boolean().optional().describe("Treat query as a regex (default false)."),
      caseSensitive: z
        .boolean()
        .optional()
        .describe("Case-sensitive match (default false)."),
      extensions: z
        .array(z.string())
        .optional()
        .describe("Optional file extensions filter, e.g. ['.py', '.js']."),
      maxMatches: z
        .number()
        .int()
        .min(1)
        .max(200)
        .optional()
        .describe("Maximum matches to return (default 60)."),
    },
    async ({ workspaceDir, query, isRegex, caseSensitive, extensions, maxMatches }) => {
      try {
        const config = loadConfig();
        const res = await searchTextInWorkspace(workspaceDir, query, config, {
          isRegex,
          caseSensitive,
          extensions,
          maxMatches,
        });
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // 5. write_file
  server.tool(
    "write_file",
    "Create, overwrite, or append to a text file inside ALLOWED_ROOTS (requires ENABLE_WRITE_TOOLS=true).",
    {
      filePath: z
        .string()
        .min(1)
        .describe("Absolute path to the file, or relative path when workspaceDir is provided."),
      content: z.string().describe("Full text content to write or append."),
      workspaceDir: z
        .string()
        .optional()
        .describe("Optional base directory for resolving relative filePath."),
      overwrite: z
        .boolean()
        .optional()
        .describe("Set true to replace an existing file (default false)."),
      append: z
        .boolean()
        .optional()
        .describe("Set true to append content to the end of the file (default false)."),
    },
    async ({ filePath, content, workspaceDir, overwrite, append }) => {
      try {
        const config = loadConfig();
        const res = await writeTextFileSafe(filePath, content, config, {
          workspaceDir: workspaceDir || null,
          overwrite,
          append,
        });
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // 6. edit_file
  server.tool(
    "edit_file",
    "Edit an existing text file via exact target string replacement (requires ENABLE_WRITE_TOOLS=true).",
    {
      filePath: z
        .string()
        .min(1)
        .describe("Absolute path to the file, or relative path when workspaceDir is provided."),
      target: z
        .string()
        .min(1)
        .describe("Exact existing text snippet to find and replace."),
      replacement: z.string().describe("Replacement text (empty string deletes target)."),
      workspaceDir: z
        .string()
        .optional()
        .describe("Optional base directory for resolving relative filePath."),
      replaceAll: z
        .boolean()
        .optional()
        .describe("Replace all occurrences instead of requiring a unique match (default false)."),
    },
    async ({ filePath, target, replacement, workspaceDir, replaceAll }) => {
      try {
        const config = loadConfig();
        const res = await editTextFileSafe(filePath, target, replacement, config, {
          workspaceDir: workspaceDir || null,
          replaceAll,
        });
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // 7. list_skills
  server.tool(
    "list_skills",
    "List available local Antigravity / agent skills (SKILL.md) from global config, plugins, and optional workspace.",
    {
      workspaceDir: z
        .string()
        .optional()
        .describe("Optional project directory to also scan .agents/skills."),
    },
    async ({ workspaceDir }) => {
      try {
        const config = loadConfig();
        const skills = await discoverSkills(config, workspaceDir || null);
        return jsonResult({
          count: skills.length,
          skills: skills.map((s) => ({
            name: s.name,
            source: s.source,
            description: s.description,
          })),
        });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // 8. read_skill
  server.tool(
    "read_skill",
    "Read the SKILL.md instructions (or a reference file inside the skill directory) for a named local skill.",
    {
      skillName: z.string().min(1).describe("Exact skill name from list_skills."),
      referenceFile: z
        .string()
        .optional()
        .describe("Optional relative path inside the skill folder, e.g. 'docs/rules.md'."),
      workspaceDir: z
        .string()
        .optional()
        .describe("Optional project directory if reading a workspace-scoped skill."),
    },
    async ({ skillName, referenceFile, workspaceDir }) => {
      try {
        const config = loadConfig();
        const res = await readSkillContent(skillName, config, {
          workspaceDir: workspaceDir || null,
          referenceFile: referenceFile || null,
        });
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // 9. list_downstream_mcps
  server.tool(
    "list_downstream_mcps",
    "List other MCP servers configured on this machine, or inspect the tool schemas of a specific downstream MCP server.",
    {
      serverName: z
        .string()
        .optional()
        .describe("Optional server name to connect to and list all its tools and input schemas."),
    },
    async ({ serverName }) => {
      try {
        const config = loadConfig();
        const res = await listDownstreamMcps(config, serverName || null);
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // 10. call_downstream_mcp
  server.tool(
    "call_downstream_mcp",
    "Invoke a tool on another MCP server configured on this machine (bridge/aggregator).",
    {
      serverName: z.string().min(1).describe("Downstream MCP server name from list_downstream_mcps."),
      toolName: z.string().min(1).describe("Tool name exposed by that downstream MCP server."),
      arguments: z
        .record(z.string(), z.any())
        .optional()
        .describe("JSON object of arguments matching the downstream tool's inputSchema."),
    },
    async ({ serverName, toolName, arguments: toolArgs }) => {
      try {
        const config = loadConfig();
        const res = await callDownstreamMcp(serverName, toolName, toolArgs || {}, config);
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // 11. run_command
  server.tool(
    "run_command",
    "Execute a shell command (PowerShell on Windows, sh on Unix) inside an allowed project directory (requires ENABLE_SHELL_TOOLS=true).",
    {
      command: z.string().min(1).describe("Shell command to execute (e.g. 'npm test', 'git status', 'pytest')."),
      workspaceDir: z.string().min(1).describe("Absolute path to the working directory inside ALLOWED_ROOTS."),
      timeoutMs: z
        .number()
        .int()
        .min(1000)
        .max(300000)
        .optional()
        .describe("Timeout in milliseconds (default from COMMAND_TIMEOUT_MS, usually 60000)."),
    },
    async ({ command, workspaceDir, timeoutMs }) => {
      try {
        const config = loadConfig();
        const res = await runShellCommand(command, workspaceDir, config, { timeoutMs });
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // 12. delegate_local_agent
  server.tool(
    "delegate_local_agent",
    "Delegate a complex local coding/debugging/research task to an installed local agent CLI (Antigravity 'agy', Claude Code 'claude', 'codex', or 'gemini') inside an allowed workspace.",
    {
      agent: z
        .enum(["agy", "claude", "codex", "gemini"])
        .describe("Local agent CLI to invoke. Use hub_status first to see which CLIs are installed."),
      prompt: z.string().min(1).describe("Clear task instructions for the local agent."),
      workspaceDir: z.string().min(1).describe("Absolute path to the project directory."),
      mode: z
        .enum(["plan", "accept-edits", "auto"])
        .optional()
        .describe("Execution mode: 'plan' (read-only, default), 'accept-edits' (allow file edits), or 'auto'."),
      model: z.string().optional().describe("Optional model name supported by the chosen CLI."),
      effort: z
        .enum(["low", "medium", "high", "xhigh", "max"])
        .optional()
        .describe("Optional reasoning effort (for agy CLI)."),
      timeoutMs: z
        .number()
        .int()
        .min(5000)
        .max(600000)
        .optional()
        .describe("Optional timeout in ms (default 300000)."),
    },
    async ({ agent, prompt, workspaceDir, mode, model, effort, timeoutMs }) => {
      try {
        const config = loadConfig();
        const res = await delegateLocalAgent({
          agent,
          prompt,
          workspaceDir,
          mode,
          model,
          effort,
          timeoutMs,
          config,
        });
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  return server;
}
