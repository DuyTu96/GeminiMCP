import fs from "node:fs/promises";
import path from "node:path";
import {
  BINARY_EXTENSIONS,
  IGNORED_DIRS,
  SENSITIVE_FILE_PATTERNS,
} from "./config.js";

function normalizeForCompare(p) {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function isPathInside(childPath, parentPath) {
  const child = normalizeForCompare(childPath);
  const parent = normalizeForCompare(parentPath);
  if (child === parent) return true;
  const parentWithSep = parent.endsWith(path.sep) ? parent : parent + path.sep;
  return child.startsWith(parentWithSep);
}

export function assertAllowedPath(targetPath, config, workspaceDir = null) {
  if (!targetPath || !String(targetPath).trim()) {
    throw new Error("Path is required.");
  }

  const resolved = path.resolve(targetPath);

  if (config.allowedRoots.length > 0) {
    const ok = config.allowedRoots.some((root) => isPathInside(resolved, root));
    if (!ok) {
      throw new Error(
        `Access denied: "${resolved}" is outside ALLOWED_ROOTS (${config.allowedRoots.join(", ")}).`
      );
    }
  }

  if (workspaceDir) {
    const resolvedWorkspace = path.resolve(workspaceDir);
    if (!isPathInside(resolved, resolvedWorkspace)) {
      throw new Error(
        `Access denied: "${resolved}" escapes workspaceDir "${resolvedWorkspace}".`
      );
    }
  }

  return resolved;
}

export function isSensitiveFile(filePath) {
  const base = path.basename(filePath);
  return SENSITIVE_FILE_PATTERNS.some((re) => re.test(base));
}

export function isLikelyBinary(filePath, buffer = null) {
  const ext = path.extname(filePath).toLowerCase();
  if (BINARY_EXTENSIONS.has(ext)) return true;
  if (buffer) {
    const sampleLen = Math.min(buffer.length, 4096);
    for (let i = 0; i < sampleLen; i++) {
      if (buffer[i] === 0) return true;
    }
  }
  return false;
}

export function resolveSafePath(fileRef, workspaceDir, config) {
  const candidate =
    path.isAbsolute(fileRef) || !workspaceDir
      ? path.resolve(fileRef)
      : path.resolve(workspaceDir, fileRef);
  return assertAllowedPath(candidate, config, workspaceDir);
}

export async function listDirectoryTree(dirPath, config, options = {}) {
  const {
    workspaceDir = null,
    maxDepth = 3,
    maxEntries = 200,
    extensions = null,
  } = options;

  const rootDir = assertAllowedPath(dirPath, config, workspaceDir);
  const extSet =
    Array.isArray(extensions) && extensions.length > 0
      ? new Set(
          extensions.map((e) =>
            e.startsWith(".") ? e.toLowerCase() : `.${e.toLowerCase()}`
          )
        )
      : null;

  const entries = [];
  let truncated = false;

  async function walk(currentDir, depth) {
    if (entries.length >= maxEntries) {
      truncated = true;
      return;
    }

    let items;
    try {
      items = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    items.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    for (const item of items) {
      if (entries.length >= maxEntries) {
        truncated = true;
        return;
      }

      const fullPath = path.join(currentDir, item.name);
      const relPath = path.relative(rootDir, fullPath).replace(/\\/g, "/");

      if (item.isDirectory()) {
        if (IGNORED_DIRS.has(item.name)) continue;
        entries.push({ type: "dir", path: relPath });
        if (depth < maxDepth) {
          await walk(fullPath, depth + 1);
        }
      } else if (item.isFile()) {
        if (isSensitiveFile(fullPath)) continue;
        if (extSet) {
          const ext = path.extname(item.name).toLowerCase();
          if (!extSet.has(ext)) continue;
        }
        entries.push({ type: "file", path: relPath });
      }
    }
  }

  await walk(rootDir, 1);

  return { rootDir, entries, truncated };
}

export async function readTextFileSafe(filePath, config, options = {}) {
  const { workspaceDir = null, startLine = 1, maxLines = 400 } = options;
  const resolved = resolveSafePath(filePath, workspaceDir, config);

  if (isSensitiveFile(resolved)) {
    throw new Error(`Blocked sensitive file: "${path.basename(resolved)}"`);
  }

  const stat = await fs.stat(resolved);
  if (!stat.isFile()) {
    throw new Error(`Not a regular file: "${resolved}"`);
  }

  const readSize = Math.min(stat.size, config.maxFileBytes);
  const handle = await fs.open(resolved, "r");
  let buf;
  try {
    buf = Buffer.alloc(readSize);
    const { bytesRead } = await handle.read(buf, 0, readSize, 0);
    buf = buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }

  if (isLikelyBinary(resolved, buf)) {
    throw new Error(`Skipped binary file: "${resolved}"`);
  }

  const rawText = buf.toString("utf8");
  const allLines = rawText.split(/\r?\n/);
  const safeStart = Math.max(1, Number(startLine) || 1);
  const safeMax = Math.max(1, Math.min(Number(maxLines) || 400, 1500));
  const slice = allLines.slice(safeStart - 1, safeStart - 1 + safeMax);

  return {
    path: resolved,
    totalBytes: stat.size,
    totalLines: allLines.length,
    startLine: safeStart,
    endLine: safeStart - 1 + slice.length,
    truncated: stat.size > config.maxFileBytes || safeStart - 1 + safeMax < allLines.length,
    content: slice.join("\n"),
  };
}

export async function searchTextInWorkspace(workspaceDir, query, config, options = {}) {
  const {
    maxMatches = 60,
    caseSensitive = false,
    isRegex = false,
    extensions = null,
    maxFilesScanned = 500,
  } = options;

  const rootDir = assertAllowedPath(workspaceDir, config);
  const regex = isRegex ? new RegExp(query, caseSensitive ? "g" : "gi") : null;
  const needle = caseSensitive ? query : query.toLowerCase();

  const tree = await listDirectoryTree(rootDir, config, {
    workspaceDir: rootDir,
    maxDepth: 6,
    maxEntries: maxFilesScanned,
    extensions,
  });

  const matches = [];
  let filesScanned = 0;

  for (const entry of tree.entries) {
    if (entry.type !== "file") continue;
    if (matches.length >= maxMatches) break;

    const fullPath = path.join(rootDir, entry.path);
    if (isLikelyBinary(fullPath)) continue;

    filesScanned++;
    let text;
    try {
      const stat = await fs.stat(fullPath);
      if (stat.size > config.maxFileBytes) continue;
      const buf = await fs.readFile(fullPath);
      if (isLikelyBinary(fullPath, buf)) continue;
      text = buf.toString("utf8");
    } catch {
      continue;
    }

    const lines = text.split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      let matched = false;
      if (regex) {
        regex.lastIndex = 0;
        matched = regex.test(line);
      } else {
        matched = (caseSensitive ? line : line.toLowerCase()).includes(needle);
      }

      if (matched) {
        matches.push({
          file: entry.path,
          line: idx + 1,
          preview: line.trim().slice(0, 220),
        });
        if (matches.length >= maxMatches) break;
      }
    }
  }

  return {
    rootDir,
    query,
    filesScanned,
    matches,
    truncated: matches.length >= maxMatches,
  };
}

export async function writeTextFileSafe(filePath, content, config, options = {}) {
  if (!config.enableWriteTools) {
    throw new Error("Write tools are disabled (ENABLE_WRITE_TOOLS=false).");
  }

  const { workspaceDir = null, overwrite = false, append = false } = options;
  if (overwrite && append) {
    throw new Error("Cannot combine overwrite=true with append=true.");
  }

  const resolved = resolveSafePath(filePath, workspaceDir, config);
  if (isSensitiveFile(resolved)) {
    throw new Error(`Blocked writing to sensitive file: "${path.basename(resolved)}"`);
  }

  const bytes = Buffer.byteLength(content, "utf8");
  if (bytes > config.maxFileBytes * 4) {
    throw new Error(`Content too large (${bytes} bytes).`);
  }

  let exists = false;
  try {
    await fs.access(resolved);
    exists = true;
  } catch {
    exists = false;
  }

  if (exists && !overwrite && !append) {
    throw new Error(
      `File already exists: "${resolved}". Set overwrite=true or append=true, or use edit_file.`
    );
  }

  await fs.mkdir(path.dirname(resolved), { recursive: true });

  if (append) {
    await fs.appendFile(resolved, content, "utf8");
  } else {
    await fs.writeFile(resolved, content, "utf8");
  }

  const stat = await fs.stat(resolved);
  return {
    path: resolved,
    mode: append ? "append" : exists ? "overwrite" : "create",
    bytesWritten: bytes,
    totalBytes: stat.size,
  };
}

export async function editTextFileSafe(filePath, target, replacement, config, options = {}) {
  if (!config.enableWriteTools) {
    throw new Error("Write tools are disabled (ENABLE_WRITE_TOOLS=false).");
  }

  const { workspaceDir = null, replaceAll = false } = options;
  const resolved = resolveSafePath(filePath, workspaceDir, config);
  if (isSensitiveFile(resolved)) {
    throw new Error(`Blocked editing sensitive file: "${path.basename(resolved)}"`);
  }

  const stat = await fs.stat(resolved);
  if (!stat.isFile()) {
    throw new Error(`Not a regular file: "${resolved}"`);
  }
  if (stat.size > config.maxFileBytes * 4) {
    throw new Error(`File too large to edit safely (${stat.size} bytes).`);
  }

  const buf = await fs.readFile(resolved);
  if (isLikelyBinary(resolved, buf)) {
    throw new Error(`Cannot edit binary file: "${resolved}"`);
  }

  const original = buf.toString("utf8");
  if (!target) {
    throw new Error("`target` string cannot be empty.");
  }

  const parts = original.split(target);
  const occurrences = parts.length - 1;
  if (occurrences === 0) {
    throw new Error(`Target text not found in "${resolved}".`);
  }
  if (occurrences > 1 && !replaceAll) {
    throw new Error(
      `Target text matched ${occurrences} times in "${resolved}". Provide more surrounding context or set replaceAll=true.`
    );
  }

  const updated = replaceAll
    ? parts.join(replacement)
    : original.replace(target, () => replacement);

  await fs.writeFile(resolved, updated, "utf8");

  return {
    path: resolved,
    replacements: replaceAll ? occurrences : 1,
    totalBytes: Buffer.byteLength(updated, "utf8"),
  };
}
