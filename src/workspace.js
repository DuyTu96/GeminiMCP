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

export function resolveFilePath(fileRef, workspaceDir, config) {
  const candidate =
    path.isAbsolute(fileRef) || !workspaceDir
      ? path.resolve(fileRef)
      : path.resolve(workspaceDir, fileRef);
  return assertAllowedPath(candidate, config, workspaceDir);
}

export async function readTextFileSafe(filePath, config, options = {}) {
  const { workspaceDir = null, startLine = 1, maxLines = 400 } = options;
  const resolved = resolveFilePath(filePath, workspaceDir, config);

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
  const truncatedByBytes = stat.size > config.maxFileBytes;
  const truncatedByLines = safeStart - 1 + safeMax < allLines.length;

  return {
    path: resolved,
    totalBytes: stat.size,
    totalLines: allLines.length,
    startLine: safeStart,
    endLine: safeStart - 1 + slice.length,
    truncated: truncatedByBytes || truncatedByLines,
    content: slice.join("\n"),
  };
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

  return {
    rootDir,
    entries,
    truncated,
  };
}

export async function searchTextInWorkspace(workspaceDir, query, config, options = {}) {
  const {
    maxMatches = 50,
    caseSensitive = false,
    extensions = null,
    maxFilesScanned = 400,
  } = options;

  const rootDir = assertAllowedPath(workspaceDir, config);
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
      const hay = caseSensitive ? line : line.toLowerCase();
      if (hay.includes(needle)) {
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
    query,
    filesScanned,
    matches,
    truncated: matches.length >= maxMatches,
  };
}

export async function collectFilesContext(filePaths, config, workspaceDir = null) {
  const sections = [];
  const skipped = [];
  let totalBytes = 0;

  for (const ref of filePaths) {
    if (totalBytes >= config.maxTotalBytes) {
      skipped.push({ file: ref, reason: "Reached MAX_TOTAL_BYTES limit" });
      continue;
    }

    try {
      const fileData = await readTextFileSafe(ref, config, {
        workspaceDir,
        startLine: 1,
        maxLines: 1500,
      });

      const chunkBytes = Buffer.byteLength(fileData.content, "utf8");
      if (totalBytes + chunkBytes > config.maxTotalBytes) {
        const remaining = config.maxTotalBytes - totalBytes;
        const partial = Buffer.from(fileData.content, "utf8")
          .subarray(0, Math.max(0, remaining))
          .toString("utf8");
        totalBytes += Buffer.byteLength(partial, "utf8");
        sections.push(
          `### File: ${fileData.path} (truncated due to MAX_TOTAL_BYTES)\n\`\`\`\n${partial}\n\`\`\``
        );
        skipped.push({
          file: ref,
          reason: "Partially truncated at MAX_TOTAL_BYTES",
        });
        break;
      }

      totalBytes += chunkBytes;
      const note = fileData.truncated
        ? ` (showing lines ${fileData.startLine}-${fileData.endLine} of ${fileData.totalLines})`
        : "";
      sections.push(`### File: ${fileData.path}${note}\n\`\`\`\n${fileData.content}\n\`\`\``);
    } catch (err) {
      skipped.push({
        file: ref,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    contextText: sections.join("\n\n"),
    includedCount: sections.length,
    totalBytes,
    skipped,
  };
}
