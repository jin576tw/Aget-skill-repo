import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const fake = fileURLToPath(new URL("./fixtures/fake-playwright.mjs", import.meta.url));
process.env.PLAYWRIGHT_CORE = pathToFileURL(fake).href;
process.env.CHROME_PATH = "/fake/chrome";
const { state } = await import(pathToFileURL(fake).href);
const { startSession, precheck, mask } = await import("../skills/sit-verify/scripts/sit-guard.mjs");

const BASE = "https://sit.example.test";

function request(method, url, data = null) {
  return { method: () => method, url: () => url, postData: () => data };
}

// Drives the guard's route handler and reports which action it took.
async function route(method, url, { data = null, upstream = 200, fetchError = false } = {}) {
  const req = request(method, url, data);
  const out = { req, action: null, fetched: false };
  await state.route({
    request: () => req,
    continue: async () => { out.action = "continue"; },
    abort: async () => { out.action = "abort"; },
    fulfill: async (o) => { out.action = o.response ? "forward" : `fulfill:${o.status}`; },
    fetch: async (opts) => {
      out.fetched = true;
      assert.equal(opts.maxRedirects, 0, "allowed requests must not follow redirects");
      if (fetchError) throw new Error("network down");
      return { status: () => upstream };
    },
  });
  return out;
}

async function session() {
  return startSession({
    base: BASE,
    allowPost: [{ path: "/api/query", check: (b) => b?.readonly === true }, { path: /^\/api\/search$/ }],
    denyGet: ["/api/logout"],
  });
}

test("blocks writes that are not allow-listed and keeps the request out of the network", async () => {
  const { log } = await session();
  for (const m of ["POST", "PUT", "PATCH", "DELETE"]) {
    const r = await route(m, `${BASE}/api/orders`);
    assert.equal(r.action, "fulfill:403", m);
    assert.equal(r.fetched, false, m);
  }
  assert.equal(log.blocked.length, 4);
  assert.deepEqual(log.allowedPosts, []);
});

test("allow-listed POST passes only when its body check succeeds", async () => {
  const { log } = await session();
  assert.equal((await route("POST", `${BASE}/api/query`, { data: '{"readonly":true}' })).action, "forward");
  assert.equal((await route("POST", `${BASE}/api/query`, { data: '{"readonly":false}' })).action, "fulfill:403");
  assert.equal((await route("POST", `${BASE}/api/query`, { data: "not json" })).action, "fulfill:403");
  assert.equal((await route("POST", `${BASE}/api/search`)).action, "forward");
  assert.equal((await route("PUT", `${BASE}/api/search`)).action, "fulfill:403", "allowPost covers POST only");
  assert.deepEqual(log.allowedPosts, ["POST /api/query", "POST /api/search"]);
});

test("denyGet blocks side-effecting GETs while ordinary GETs are forwarded", async () => {
  await session();
  assert.equal((await route("GET", `${BASE}/api/logout`)).action, "fulfill:403");
  assert.equal((await route("GET", `${BASE}/api/orders`)).action, "forward");
});

test("an allowed request answered with a redirect is denied", async () => {
  const { log } = await session();
  const r = await route("GET", `${BASE}/api/orders`, { upstream: 302 });
  assert.equal(r.action, "fulfill:403");
  assert.match(log.blocked.at(-1), /redirect 302/);
});

test("other origins are aborted and logged without their host; data URLs pass", async () => {
  const { log } = await session();
  assert.equal((await route("GET", "https://elsewhere.example/x")).action, "abort");
  assert.deepEqual(log.foreign, ["GET <OTHER_HOST>/x"]);
  assert.equal((await route("GET", "data:text/plain,hi")).action, "continue");
});

test("upstream fetch failure aborts and is recorded as unsure", async () => {
  const { log } = await session();
  assert.equal((await route("GET", `${BASE}/api/orders`, { fetchError: true })).action, "abort");
  assert.deepEqual(log.unsure, ["GET /api/orders fetch-error"]);
});

test("audit marks unhandled write requests as leaked", async () => {
  const { log } = await session();
  const handled = await route("POST", `${BASE}/api/orders`);
  state.events.requestfinished(handled.req);
  state.events.requestfinished(request("POST", `${BASE}/api/bypass`));
  state.events.requestfinished(request("GET", `${BASE}/api/orders`));
  assert.deepEqual(log.leaked, ["POST /api/bypass"]);
});

test("WebSockets are closed and logged as blocked", async () => {
  const { log } = await session();
  let closed = false;
  state.ws({ url: () => `wss://sit.example.test/socket`, close: () => { closed = true; } });
  assert.equal(closed, true);
  assert.deepEqual(log.blocked, ["WS wss://<SIT_HOST>/socket"]);
});

test("mask hides host, tokens, JWTs and known secrets", () => {
  const out = mask(`${BASE}/a?accessToken=abc Bearer xyz eyJa.eyJb.c user1`, BASE, ["user1"]);
  assert.equal(out, "https://<SIT_HOST>/a?accessToken=*** Bearer *** <JWT> ***");
});

test("precheck keeps the token non-enumerable and fails closed", async (t) => {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const ok = JSON.parse(body).user === "good";
      res.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
      res.end(ok ? JSON.stringify({ data: { accessToken: "secret-token" } }) : "{}");
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const good = await precheck(base, "/login", { user: "good" });
  assert.deepEqual(good, { ok: true, status: 200, hasToken: true });
  assert.equal(good.token, "secret-token");
  assert.doesNotMatch(JSON.stringify(good), /secret-token/);

  const bad = await precheck(base, "/login", { user: "bad" });
  assert.deepEqual(bad, { ok: false, status: 401, hasToken: false });
  assert.equal(bad.token, null);
});
