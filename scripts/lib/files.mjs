import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
export const sha = (value) => createHash("sha256").update(value).digest("hex");
export const fail = (code) => {
  throw new Error(code);
};
export function read(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}
export const digest = (file) => {
  const text = read(file);
  return text === null ? "MISSING" : sha(text);
};
export function safe(root, relative) {
  root = fs.realpathSync(root);
  if (
    typeof relative !== "string" ||
    path.isAbsolute(relative) ||
    relative.includes("\\") ||
    relative.split("/").some((x) => x === ".." || x === "" || x === ".")
  )
    fail("UNSAFE_PATH");
  let current = root;
  for (const part of relative.split("/")) {
    current = path.join(current, part);
    try {
      const s = fs.lstatSync(current);
      if (s.isSymbolicLink()) fail("SYMLINK_REJECTED");
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  return current;
}
export function atomic(file, text, expected) {
  if (digest(file) !== expected) fail("CONCURRENT_UPDATE");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(temp, text, { encoding: "utf8", flag: "wx", mode: 0o600 });
    if (digest(file) !== expected) fail("CONCURRENT_UPDATE");
    fs.renameSync(temp, file);
    if (read(file) !== text) fail("READBACK_FAILED");
  } finally {
    fs.rmSync(temp, { force: true });
  }
}
// Stop hooks append one mechanical journal line. Replacing the whole journal
// here would make a harmless hook depend on remote-file read/hash/write time.
export function append(file, text) {
  if (typeof text !== "string" || !text.length) fail("EMPTY_APPEND");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const bytes = Buffer.from(text, "utf8");
  const fd = fs.openSync(file, "a+", 0o600);
  try {
    const start = fs.fstatSync(fd).size;
    let offset = 0;
    while (offset < bytes.length)
      offset += fs.writeSync(fd, bytes, offset, bytes.length - offset);
    fs.fsyncSync(fd);
    const actual = Buffer.alloc(bytes.length);
    let readBytes = 0;
    while (readBytes < actual.length) {
      const count = fs.readSync(fd, actual, readBytes, actual.length - readBytes, start + readBytes);
      if (!count) fail("READBACK_FAILED");
      readBytes += count;
    }
    if (!actual.equals(bytes)) fail("READBACK_FAILED");
  } finally {
    fs.closeSync(fd);
  }
}

const lockName = ".aget-write.lock";

export function locked(root, fn) {
  root = fs.realpathSync(root);
  const lock = safe(root, lockName);
  try {
    fs.mkdirSync(lock, { mode: 0o700 });
  } catch (e) {
    if (e.code === "EEXIST") fail("WRITE_LOCKED");
    throw e;
  }
  try {
    // Older installed writers use suffixed locks and check the fixed lock before entering.
    if (fs.readdirSync(root).some(name => name.startsWith(lockName + "-"))) fail("WRITE_LOCKED");
    return fn();
  } finally {
    fs.rmdirSync(lock);
  }
}
function workspaceKey(resolved, windows, basename) {
  const normalized = (
    windows ? resolved.replaceAll("/", "\\") : resolved
  ).toLowerCase();
  const slug =
    basename
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "workspace";
  return {
    resolved,
    normalized,
    prefix: slug + "--" + sha(normalized).slice(0, 8),
  };
}
export function workspaceInfo(value, legacy = false) {
  const resolved = fs.realpathSync(value);
  return workspaceKey(
    resolved,
    process.platform === "win32" || legacy,
    path.basename(resolved),
  );
}
// A handover written on another OS records a workspace this machine cannot
// resolve; its key is computed from the recorded string as that OS did.
export function foreignWorkspaceInfo(value) {
  if (typeof value !== "string") return null;
  const windows = /^[A-Za-z]:[\\/]/.test(value);
  if (!windows && !path.posix.isAbsolute(value)) return null;
  if (fs.existsSync(value)) return null;
  const flavor = windows ? path.win32 : path.posix;
  return { ...workspaceKey(value, windows, flavor.basename(value)), foreign: true };
}
export function slug(s) {
  if (typeof s !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s))
    fail("INVALID_TASK_SLUG");
  return s;
}
export function jsonInput() {
  return JSON.parse(fs.readFileSync(0, "utf8").replace(/^﻿/, ""));
}
export function cli(fn) {
  try {
    process.stdout.write(JSON.stringify(fn()) + "\n");
  } catch (e) {
    process.stderr.write(e.message + "\n");
    process.exitCode = 1;
  }
}
