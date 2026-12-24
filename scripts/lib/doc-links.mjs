import fs from "node:fs";
import path from "node:path";

// True only when every path segment under root exists with the exact same case,
// so links that work on case-insensitive file systems (macOS, Windows) are still caught.
export function existsExact(root, target) {
  const rel = path.relative(root, target);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return fs.existsSync(target);
  let dir = root;
  for (const part of rel.split(path.sep).filter(Boolean)) {
    if (part === ".") continue;
    let names;
    try { names = fs.readdirSync(dir); } catch { return false; }
    if (!names.includes(part)) return false;
    dir = path.join(dir, part);
  }
  return true;
}

// Plain-text *.md file names mentioned outside Markdown links and inline code.
export function bareMarkdownRefs(prose) {
  const text = prose.replace(/\[[^\]]*\]\([^)]*\)/g, " ").replace(/`[^`\n]*`/g, " ");
  return [...new Set([...text.matchAll(/(?<![\w/.-])([\w-]+\.md)\b/g)].map((m) => m[1]))];
}

// Case-insensitive sibling match for a file name that does not exist with exact case.
export function caseMismatch(dir, name) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return null; }
  if (names.includes(name)) return null;
  return names.find((n) => n.toLowerCase() === name.toLowerCase()) ?? null;
}

// Counts the README headline claims, e.g. "36 個 skills、5 個 Agents".
export function readmeCounts(readme) {
  const m = /(\d+)\s*個\s*skills[^\n]*?(\d+)\s*個\s*Agents/i.exec(readme);
  return m ? { skills: Number(m[1]), agents: Number(m[2]) } : null;
}
