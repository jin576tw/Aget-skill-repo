import { createHash } from "node:crypto";

const CLAUDE_PRICING = "https://platform.claude.com/docs/en/about-claude/pricing";
const OPENAI_PRICING = "https://developers.openai.com/api/docs/pricing";
const OPENAI_CHANGES = "https://developers.openai.com/api/docs/changelog";
const utc = date => `${date}T00:00:00.000Z`;

function claude(model, from, to, input, cached, output, change, options = {}) {
  return {
    host: "claude", model, from: utc(from), to: to ? utc(to) : null,
    input, cached, output, cache5m: input * 1.25, cache1h: input * 2,
    usMultiplier: 1.1,
    sources: [CLAUDE_PRICING, `https://claude.com/changelog/${change}`],
    ...options,
  };
}

function codex(model, from, to, input, cached, output, sources = [OPENAI_CHANGES]) {
  return {
    host: "codex", model, from: utc(from), to: to ? utc(to) : null,
    input, cached, output, longContext: { threshold: 272000, input: 2, output: 1.5 },
    sources: [OPENAI_PRICING, ...sources],
  };
}

// Dates published without a time are treated conservatively: the transition day is unpriced.
// A historical promotion is only carried through the last documented day.
export const PRICE_CATALOG = [
  claude("claude-opus-4-8", "2026-05-29", null, 5, 0.5, 25, "claude-opus-4-8", {
    sources: ["https://platform.claude.com/docs/en/models/opus-4-8/overview", "https://claude.com/changelog/claude-opus-4-8"],
  }),
  claude("claude-opus-5", "2026-07-25", null, 5, 0.5, 25, "claude-opus-5"),
  claude("claude-sonnet-5", "2026-07-01", null, 2, 0.2, 10, "claude-sonnet-5-standard-pricing"),
  claude("claude-opus-5-5", "2026-09-23", null, 4, 0.2, 20, "claude-opus-5-5", { fastMultiplier: 2 }),
  claude("claude-sonnet-5-5", "2026-09-29", "2026-10-07", 2, 0.2, 10, "claude-sonnet-5-5"),
  claude("claude-sonnet-5-5", "2026-10-08", null, 2, 0.1, 10, "sonnet-5-5-cache-read-price-cut"),
  claude("claude-haiku-5-5", "2026-10-08", null, 0.1, 0.01, 0.5, "claude-haiku-5-5", {
    longContext: { threshold: 100000, input: 5, output: 5 },
  }),
  claude("claude-opus-5-6", "2026-12-22", null, 4, 0.2, 20, "claude-opus-5-6-and-sonnet-5-6"),
  claude("claude-sonnet-5-6", "2026-12-22", null, 2, 0.1, 10, "claude-opus-5-6-and-sonnet-5-6"),
  codex("gpt-5.5", "2026-04-25", null, 5, 0.5, 30, [
    "https://openai.com/index/introducing-gpt-5-5/", "https://developers.openai.com/api/docs/models/gpt-5.5",
  ]),
  codex("gpt-5.6-sol", "2026-07-10", "2026-08-21", 5, 0.5, 30),
  codex("gpt-5.6-sol", "2026-08-22", "2026-11-22", 4, 0.4, 20, [
    OPENAI_CHANGES, "https://community.openai.com/t/20-price-reduction-for-gpt-5-6-sol-api-codex-credits-and-chatgpt-work/1391726",
  ]),
  codex("gpt-5.6-sol", "2026-12-23", null, 5, 0.5, 30, ["https://developers.openai.com/api/docs/models/gpt-5.6-sol"]),
  codex("gpt-5.6-terra", "2026-07-10", "2026-07-30", 2.5, 0.25, 15),
  codex("gpt-5.6-terra", "2026-07-31", null, 2, 0.2, 12),
  codex("gpt-5.6-luna", "2026-07-10", "2026-07-30", 1, 0.1, 6),
  codex("gpt-5.6-luna", "2026-07-31", null, 0.2, 0.02, 1.2),
  codex("gpt-6-astra", "2026-09-04", null, 10, 1, 50),
  codex("gpt-6-sol", "2026-09-23", null, 2, 0.2, 10, ["https://openai.com/index/introducing-gpt-6-sol-and-luna/"]),
  codex("gpt-6-luna", "2026-09-23", null, 0.1, 0.01, 0.5, ["https://openai.com/index/introducing-gpt-6-sol-and-luna/"]),
  codex("gpt-6.1-sol", "2026-09-30", null, 2, 0.1, 10, ["https://openai.com/index/introducing-gpt-6-1-sol/"]),
  codex("gpt-6.1-terra", "2026-10-27", null, 1, 0.05, 5, ["https://openai.com/index/introducing-gpt-6-1-terra/"]),
  codex("gpt-6.2-sol", "2026-11-18", null, 2, 0.1, 10, ["https://openai.com/index/introducing-gpt-6-2-astra-sol/"]),
  codex("gpt-6.2-astra", "2026-11-18", null, 8, 0.4, 40, ["https://openai.com/index/introducing-gpt-6-2-astra-sol/"]),
];

const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const priceVersionId = price => hash(price);
export const priceCatalogId = catalog => hash(catalog);
const nonnegative = value => Number.isSafeInteger(value) && value >= 0;

export function canonicalUsageModel(host, model) {
  const codexAliases = { "gpt-5.6": "gpt-5.6-sol", "gpt-5.5-2026-04-23": "gpt-5.5" };
  return host === "codex" ? (Object.hasOwn(codexAliases, model) ? codexAliases[model] : model) : model;
}

export function priceUsage(record, catalog = PRICE_CATALOG) {
  const unknown = reason => ({ equivalentUsd: null, priceVersionId: null, reasons: [reason] });
  if (record.quality?.status !== "known") return unknown("metering_quality_unknown");
  if (!record.timestamp || !Number.isFinite(Date.parse(record.timestamp))) return unknown("missing_timestamp");
  const timestamp = new Date(record.timestamp).toISOString();
  const model = canonicalUsageModel(record.host, record.model);
  const matches = catalog.filter(price => price.host === record.host && price.model === model &&
    timestamp >= price.from && (!price.to || timestamp < price.to));
  if (matches.length !== 1) return unknown(matches.length ? "ambiguous_price_version" : "price_unavailable");
  const price = matches[0];
  const usage = record.usage ?? {};
  let input = usage.inputTokens;
  const cached = usage.cachedInputTokens;
  const output = usage.outputTokens;
  if (![input, cached, output].every(nonnegative)) return unknown("missing_usage_counter");
  let promptLength = input;
  let multiplier = 1;
  let cache5m = 0;
  let cache1h = 0;
  if (record.host === "claude") {
    if (record.provider !== "anthropic") return unknown("unsupported_provider");
    if (record.serviceTier !== "standard") return unknown("unsupported_service_tier");
    if (record.inferenceGeo === "us" && price.usMultiplier) multiplier *= price.usMultiplier;
    else if (record.inferenceGeo !== "global") return unknown("unknown_inference_geography");
    if (record.speed === "fast" && price.fastMultiplier) multiplier *= price.fastMultiplier;
    else if (record.speed !== "standard") return unknown("unknown_speed_pricing");
    cache5m = usage.cacheCreation5mInputTokens;
    cache1h = usage.cacheCreation1hInputTokens;
    if (![cache5m, cache1h, usage.cacheCreationInputTokens].every(nonnegative) ||
      cache5m + cache1h !== usage.cacheCreationInputTokens) return unknown("unknown_cache_creation_ttl");
    promptLength = input + cached + cache5m + cache1h;
  } else if (record.host === "codex") {
    if (record.provider !== "openai") return unknown("unsupported_provider");
    if (cached > input) return unknown("invalid_cached_input");
    // Codex input includes cache reads and output includes reasoning.
    input -= cached;
  } else return unknown("unsupported_host");
  const long = price.longContext && promptLength > price.longContext.threshold;
  const inputMultiplier = long ? price.longContext.input : 1;
  const outputMultiplier = long ? price.longContext.output : 1;
  const baseInputCost = input * price.input + cached * price.cached;
  const cacheCost = record.host === "claude" ? cache5m * price.cache5m + cache1h * price.cache1h : 0;
  const equivalentUsd = ((baseInputCost + cacheCost) * inputMultiplier + output * price.output * outputMultiplier) * multiplier / 1e6;
  if (!Number.isFinite(equivalentUsd) || equivalentUsd < 0) return unknown("invalid_price");
  return { equivalentUsd, priceVersionId: priceVersionId(price), reasons: [] };
}
