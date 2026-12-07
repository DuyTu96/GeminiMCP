import { spawn } from "node:child_process";
import { assertAllowedPath } from "./workspace.js";

const DANGEROUS_COMMAND_PATTERNS = [
  /\brm\s+-rf\s+[\/\\](\s|$)/i,
  /\bformat\s+[a-z]:/i,
  /\bshutdown\b/i,
  /\brestart-computer\b/i,
  /\bstop-computer\b/i,
  /\bdel\s+\/f\s+\/s\s+\/q\s+[a-z]:\\/i,
  /\bremove-item\b.*-recurse.*\b([a-z]:\\|\/)\s*$/i,
];

function truncateText(text, maxChars) {
  if (text.length <= maxChars) return { text, truncated: false };
  return {
    text: text.slice(0, maxChars) + `\n... [truncated at ${maxChars} chars]`,
    truncated: true,
  };
}

function runProcess(command, args, options = {}) {
  const {
    cwd,
    stdinText = null,
    timeoutMs = 60_000,
    shell = false,
    maxOutputChars = 30_000,
  } = options;

  return new Promise((resolve, reject) => {
    const started = Date.now();
    const child = spawn(command, args, {
      cwd,
      shell,
      stdio: [stdinText !== null ? "pipe" : "ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        timedOut = true;
        child.kill();
      }
    }, timeoutMs);

    child.stdout.on("data", (d) => {
      if (stdout.length < maxOutputChars * 2) {
        stdout += d.toString();
      }
    });
    child.stderr.on("data", (d) => {
      if (stderr.length < maxOutputChars * 2) {
        stderr += d.toString();
      }
    });

    child.on("error", (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Failed to spawn "${command}": ${err.message}`));
      }
    });

    child.on("close", (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        const out = truncateText(stdout.trim(), maxOutputChars);
        const errOut = truncateText(stderr.trim(), maxOutputChars);
        resolve({
          exitCode: code,
          timedOut,
          durationMs: Date.now() - started,
          stdout: out.text,
          stderr: errOut.text,
          truncated: out.truncated || errOut.truncated,
        });
      }
    });

    if (stdinText !== null && child.stdin) {
      child.stdin.write(stdinText, "utf8");
      child.stdin.end();
    }
  });
}

async function resolveExecutable(cmd) {
  if (process.platform !== "win32") {
    return { exe: cmd, prefixArgs: [] };
  }
  try {
    const res = await runProcess("where.exe", [cmd], {
      timeoutMs: 3000,
      shell: false,
      maxOutputChars: 500,
    });
    if (res.exitCode !== 0 || !res.stdout) return null;
    const candidates = res.stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const chosen =
      candidates.find((c) => /\.(exe|com)$/i.test(c)) ||
      candidates.find((c) => /\.(cmd|bat)$/i.test(c)) ||
      candidates[0];
    if (!chosen) return null;
    if (/\.(cmd|bat)$/i.test(chosen)) {
      return { exe: "cmd.exe", prefixArgs: ["/d", "/c", chosen] };
    }
    return { exe: chosen, prefixArgs: [] };
  } catch {
    return null;
  }
}

export async function checkCliExists(cmd) {
  try {
    const resolved = await resolveExecutable(cmd);
    if (!resolved) return { available: false, version: null };
    const res = await runProcess(resolved.exe, [...resolved.prefixArgs, "--version"], {
      timeoutMs: 5000,
      shell: false,
      maxOutputChars: 300,
    });
    if (res.exitCode === 0) {
      return {
        available: true,
        version: (res.stdout || res.stderr || "installed").split(/\r?\n/)[0],
      };
    }
    return { available: false, version: null };
  } catch {
    return { available: false, version: null };
  }
}

export async function detectLocalClis() {
  const names = ["agy", "claude", "codex", "gemini"];
  const entries = await Promise.all(
    names.map(async (name) => [name, await checkCliExists(name)])
  );
  return Object.fromEntries(entries);
}

export async function runShellCommand(commandLine, workspaceDir, config, options = {}) {
  if (!config.enableShellTools) {
    throw new Error("Shell tools are disabled (ENABLE_SHELL_TOOLS=false).");
  }

  const safeCwd = assertAllowedPath(workspaceDir, config);
  if (!commandLine || !commandLine.trim()) {
    throw new Error("Command cannot be empty.");
  }

  for (const pattern of DANGEROUS_COMMAND_PATTERNS) {
    if (pattern.test(commandLine)) {
      throw new Error("Blocked potentially destructive shell command.");
    }
  }

  const timeoutMs = Math.min(
    Math.max(1000, Number(options.timeoutMs) || config.commandTimeoutMs),
    300_000
  );

  const isWin = process.platform === "win32";
  const exe = isWin ? "powershell.exe" : "/bin/sh";
  const args = isWin
    ? ["-NoProfile", "-NonInteractive", "-Command", commandLine]
    : ["-c", commandLine];

  const result = await runProcess(exe, args, {
    cwd: safeCwd,
    timeoutMs,
    shell: false,
    maxOutputChars: config.maxOutputChars,
  });

  return {
    cwd: safeCwd,
    command: commandLine,
    ...result,
  };
}

export async function delegateLocalAgent({
  agent,
  prompt,
  workspaceDir,
  mode = "plan",
  model,
  effort,
  timeoutMs,
  config,
}) {
  if (!config.enableLocalAgent) {
    throw new Error("Local agent delegation is disabled (ENABLE_LOCAL_AGENT=false).");
  }

  const safeCwd = assertAllowedPath(workspaceDir, config);
  const resolvedCli = await resolveExecutable(agent);
  const cliCheck = resolvedCli ? await checkCliExists(agent) : { available: false };
  if (!resolvedCli || !cliCheck.available) {
    throw new Error(
      `Local agent CLI "${agent}" is not installed or not in PATH on this machine.`
    );
  }

  const safeTimeout = Math.min(
    Math.max(5000, Number(timeoutMs) || config.agentTimeoutMs),
    600_000
  );

  let args = [];
  let stdinText = null;

  if (agent === "agy") {
    const agyMode =
      mode === "auto" ? "auto" : mode === "accept-edits" ? "accept-edits" : "plan";
    args = ["--print", "--mode", agyMode, "--output-format", "text"];
    if (model) args.push("--model", model);
    if (effort) args.push("--effort", effort);
    stdinText = prompt;
  } else if (agent === "claude") {
    args = ["-p"];
    if (model) args.push("--model", model);
    if (mode === "plan") args.push("--permission-mode", "plan");
    stdinText = prompt;
  } else if (agent === "codex") {
    args = ["exec", "-"];
    if (model) args.push("-m", model);
    stdinText = prompt;
  } else if (agent === "gemini") {
    const geminiMode =
      mode === "auto" ? "yolo" : mode === "accept-edits" ? "auto_edit" : "plan";
    args = ["--approval-mode", geminiMode, "-o", "text", "-p", "Proceed."];
    if (model) args.push("-m", model);
    stdinText = prompt;
  } else {
    throw new Error(`Unsupported agent "${agent}". Supported: agy, claude, codex, gemini.`);
  }

  const result = await runProcess(resolvedCli.exe, [...resolvedCli.prefixArgs, ...args], {
    cwd: safeCwd,
    stdinText,
    timeoutMs: safeTimeout,
    shell: false,
    maxOutputChars: config.maxOutputChars,
  });

  return {
    agent,
    mode,
    cwd: safeCwd,
    ...result,
  };
}
