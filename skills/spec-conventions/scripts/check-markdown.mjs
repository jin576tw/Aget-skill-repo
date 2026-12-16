#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const markdownExtension = /\.md$/i;
const fenceLine = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const placeholderOrString = /"(?:\\.|[^"\\])*"|\$\{[^{}\r\n]+\}(?=\s*(?:[,\]}]|$))/g;

function markdownFiles(input) {
  const stat = fs.statSync(input);
  if (stat.isFile() && markdownExtension.test(input)) return [input];
  if (!stat.isDirectory()) throw new Error("Expected a Markdown file or directory");

  return fs.readdirSync(input, { withFileTypes: true })
    .filter((entry) => entry.isFile() && markdownExtension.test(entry.name))
    .map((entry) => path.join(input, entry.name))
    .sort();
}

function checkMarkdown(source, allowPlaceholders, report) {
  const lines = source.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/);
  const counts = { json: 0, mermaid: 0 };
  let fence;

  for (const [index, line] of lines.entries()) {
    const match = fenceLine.exec(line);
    if (!match) continue;

    const [, marker, info] = match;
    if (!fence) {
      if (marker.startsWith("`") && info.includes("`")) continue;
      const [language] = info.trim().toLowerCase().split(/\s+/);
      fence = { marker, language, line: index + 1 };
      continue;
    }

    if (marker[0] !== fence.marker[0] || marker.length < fence.marker.length || info.trim()) continue;

    if (fence.language === "json") {
      counts.json++;
      const body = lines.slice(fence.line, index).join("\n");
      const candidate = allowPlaceholders
        ? body.replace(placeholderOrString, (token) => token.startsWith("$") ? '"PLACEHOLDER"' : token)
        : body;
      try {
        JSON.parse(candidate);
      } catch {
        report(fence.line, "invalid JSON block");
      }
    }
    if (fence.language === "mermaid") counts.mermaid++;
    fence = undefined;
  }

  if (fence?.language === "json" || fence?.language === "mermaid") {
    report(fence.line, `unclosed ${fence.language} fence`);
  }
  return counts;
}

const args = process.argv.slice(2);
const allowPlaceholders = args[0] === "--allow-placeholders";
const inputs = allowPlaceholders ? args.slice(1) : args;
if (!inputs.length) {
  console.error("Usage: node check-markdown.mjs [--allow-placeholders] <file.md|directory> [...]");
  process.exit(2);
}

const files = new Set();
let inputErrors = 0;
for (const input of inputs) {
  try {
    for (const file of markdownFiles(input)) files.add(path.resolve(file));
  } catch {
    inputErrors++;
    console.error(`${input}: cannot open Markdown file or directory`);
  }
}
if (!files.size && !inputErrors) {
  inputErrors++;
  console.error("No Markdown files found");
}

let checked = 0;
let json = 0;
let mermaid = 0;
let issues = 0;
for (const file of files) {
  const displayPath = path.relative(process.cwd(), file);
  let source;
  try {
    source = fs.readFileSync(file, "utf8");
  } catch {
    inputErrors++;
    console.error(`${displayPath}: cannot read Markdown file`);
    continue;
  }

  const counts = checkMarkdown(source, allowPlaceholders, (line, message) => {
    issues++;
    console.error(`${displayPath}:${line}: ${message}`);
  });
  checked++;
  json += counts.json;
  mermaid += counts.mermaid;
}

console.log(`Markdown files: ${checked} | JSON blocks: ${json} | Mermaid blocks: ${mermaid} | Issues: ${issues} | Input errors: ${inputErrors}`);
process.exitCode = inputErrors ? 2 : Number(issues > 0);
