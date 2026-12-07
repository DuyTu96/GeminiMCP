import fs from "node:fs/promises";
import path from "node:path";
import { assertAllowedPath, isPathInside } from "./workspace.js";

function parseFrontmatter(markdown) {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return { name: null, description: null };

  const block = match[1];
  const nameMatch = block.match(/^name:\s*(.+)$/m);
  const descMatch = block.match(/^description:\s*(.+)$/m);

  const clean = (val) =>
    val ? val.trim().replace(/^["']|["']$/g, "") : null;

  return {
    name: clean(nameMatch?.[1]),
    description: clean(descMatch?.[1]),
  };
}

async function scanSkillsRoot(baseDir, sourceLabel, results) {
  let entries;
  try {
    entries = await fs.readdir(baseDir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillDir = path.join(baseDir, entry.name);
    const skillFile = path.join(skillDir, "SKILL.md");
    try {
      const text = await fs.readFile(skillFile, "utf8");
      const meta = parseFrontmatter(text);
      results.push({
        name: meta.name || entry.name,
        description: meta.description || "(no description)",
        source: sourceLabel,
        skillDir,
        skillFile,
      });
    } catch {
      // Not a skill directory
    }
  }
}

export async function discoverSkills(config, workspaceDir = null) {
  const found = [];

  // 1. Workspace skills (.agents/skills, .agent/skills)
  if (workspaceDir) {
    const safeWs = assertAllowedPath(workspaceDir, config);
    for (const rel of [".agents/skills", ".agent/skills"]) {
      await scanSkillsRoot(path.join(safeWs, rel), "workspace", found);
    }
  }

  // 2. Configured global/builtin skill roots
  for (const dir of config.skillsDirs) {
    const label = dir.includes("builtin") ? "builtin" : "global";
    await scanSkillsRoot(dir, label, found);
  }

  // 3. Installed plugin skills (~/.gemini/config/plugins/<plugin>/skills/*)
  try {
    const plugins = await fs.readdir(config.pluginsRoot, { withFileTypes: true });
    for (const p of plugins) {
      if (!p.isDirectory()) continue;
      await scanSkillsRoot(
        path.join(config.pluginsRoot, p.name, "skills"),
        `plugin:${p.name}`,
        found
      );
    }
  } catch {
    // No plugins folder
  }

  // Deduplicate by name (higher priority wins: workspace -> global -> plugin -> builtin)
  const seen = new Set();
  const deduped = [];
  for (const item of found) {
    const key = item.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(item);
  }

  return deduped;
}

export async function readSkillContent(skillName, config, options = {}) {
  const { workspaceDir = null, referenceFile = null } = options;
  const skills = await discoverSkills(config, workspaceDir);
  const target = skills.find(
    (s) => s.name.toLowerCase() === String(skillName).trim().toLowerCase()
  );

  if (!target) {
    const available = skills.map((s) => s.name).slice(0, 30).join(", ");
    throw new Error(
      `Skill "${skillName}" not found. Available skills (${skills.length}): ${available}`
    );
  }

  let fileToRead = target.skillFile;
  if (referenceFile) {
    const candidate = path.resolve(target.skillDir, referenceFile);
    if (!isPathInside(candidate, target.skillDir)) {
      throw new Error(`Reference file escapes skill directory: "${referenceFile}"`);
    }
    fileToRead = candidate;
  }

  const content = await fs.readFile(fileToRead, "utf8");
  return {
    name: target.name,
    source: target.source,
    path: fileToRead,
    content: content.slice(0, config.maxFileBytes),
    truncated: content.length > config.maxFileBytes,
  };
}
