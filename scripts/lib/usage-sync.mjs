import fs from "node:fs";
import { createHash } from "node:crypto";
import { collectUsage, discoverUsageFiles } from "./usage-meter.mjs";
import { HOSTS } from "./usage-ledger.mjs";

const fingerprint = value => createHash("sha256").update(value).digest("hex");
const parserVersion = fingerprint(fs.readFileSync(new URL("./usage-meter.mjs", import.meta.url)));
const RECONCILE_MS = 24 * 60 * 60 * 1000;
const BACKGROUND_LEASE_MS = 5 * 60 * 1000;
const STATE_KEY = "usage-sync:state";

function readCache(ledger, force) {
  ledger.db.exec(`CREATE TABLE IF NOT EXISTS usage_parse_cache (
    source_id TEXT PRIMARY KEY, signature TEXT NOT NULL, source_json TEXT NOT NULL
  )`);
  const read = ledger.db.prepare("SELECT source_json FROM usage_parse_cache WHERE source_id=? AND signature=?");
  const changed = new Map();
  const seen = new Set();
  let reused = 0;
  return {
    changed, seen,
    get reused() { return reused; },
    get(id, signature) {
      if (force) return null;
      const row = read.get(id, signature);
      if (!row) return null;
      try {
        const source = JSON.parse(row.source_json);
        if (source.coverage?.id !== id) return null;
        seen.add(id);
        reused++;
        return source;
      } catch { return null; }
    },
    set(id, signature, source) {
      seen.add(id);
      changed.set(id, { signature, source });
    },
  };
}

/** Parse only changed sources, then reconcile all normalized observations for deduplication. */
export async function syncUsage(ledger, home, { full = false, background = false, now = new Date() } = {}) {
  const startedAt = now.toISOString();
  if (background) {
    const claimed = ledger.transaction(() => {
      const previous = ledger.setting("usage-sync:background");
      if (previous && now.getTime() - Date.parse(previous) < BACKGROUND_LEASE_MS) return false;
      ledger.saveSetting("usage-sync:background", startedAt);
      return true;
    });
    if (!claimed) return { skipped: "background_throttled" };
  }

  const previous = ledger.setting(STATE_KEY);
  const force = full || previous?.parserVersion !== parserVersion ||
    !previous?.lastFullReconcileAt || now.getTime() - Date.parse(previous.lastFullReconcileAt) >= RECONCILE_MS;
  const cache = readCache(ledger, force);
  const files = discoverUsageFiles(home);
  const collection = await collectUsage({ ...files, cache });
  const fingerprints = Object.create(null);
  const records = collection.records.filter(record => {
    const hash = fingerprint(JSON.stringify(record));
    fingerprints[record.id] = hash;
    return force || previous?.fingerprints?.[record.id] !== hash;
  });

  const imported = ledger.importUsage({ ...collection, records }, { scanStartedAt: startedAt, completeHosts: HOSTS });
  ledger.transaction(() => {
    const latest = ledger.setting(STATE_KEY);
    // A delayed writer must not publish an older source cache or fingerprint baseline.
    if (latest?.lastSyncAt > startedAt) return;
    const save = ledger.db.prepare(`INSERT INTO usage_parse_cache VALUES (?, ?, ?)
      ON CONFLICT(source_id) DO UPDATE SET signature=excluded.signature, source_json=excluded.source_json`);
    for (const [id, item] of cache.changed) save.run(id, item.signature, JSON.stringify(item.source));
    const remove = ledger.db.prepare("DELETE FROM usage_parse_cache WHERE source_id=?");
    for (const { source_id } of ledger.db.prepare("SELECT source_id FROM usage_parse_cache").all())
      if (!cache.seen.has(source_id)) remove.run(source_id);
    ledger.saveSetting(STATE_KEY, {
      parserVersion, lastSyncAt: startedAt,
      lastFullReconcileAt: force ? startedAt : previous.lastFullReconcileAt, fingerprints,
    });
  });
  return { ...imported, fullReconcile: force, reusedSources: cache.reused,
    parsedSources: collection.coverage.sources.length - cache.reused, recordsReconciled: collection.records.length };
}

export function syncStatus(ledger) {
  const state = ledger.setting(STATE_KEY);
  return { lastSyncAt: state?.lastSyncAt ?? null, lastFullReconcileAt: state?.lastFullReconcileAt ?? null };
}

/** Return only the latest whitelisted native rate observation per resolved account. */
export function nativeRateWindows(ledger, resolve) {
  const result = Object.create(null);
  for (const row of ledger.db.prepare("SELECT coverage_json FROM usage_sources WHERE host='codex' ORDER BY id").all()) {
    const coverage = JSON.parse(row.coverage_json);
    const window = coverage.nativeRateWindow;
    if (!window) continue;
    const attribution = resolve({ host: "codex", sessionId: coverage.sessionId, timestamp: window.observedAt });
    const account = attribution.accountId ?? "unknown";
    if (!result[account] || result[account].observedAt < window.observedAt)
      result[account] = window;
  }
  return result;
}
