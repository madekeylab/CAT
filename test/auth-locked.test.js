import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
process.env.CAT_DEMO = "1";
process.env.NODE_ENV = "production";
delete process.env.CAT_ADMIN_PASSWORD;
const { Store } = await import("../src/store.js");
const { Engine } = await import("../src/engine.js");
const { createApp } = await import("../src/server.js");

const store = new Store(null);
const server = http.createServer(createApp({ store, engine: new Engine(store) }));
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

test("운영 환경에서 비밀번호가 없으면 관리 화면이 잠긴다", async () => {
  const r = await fetch(base + "/api/state");
  assert.equal(r.status, 401);
  assert.match((await r.json()).error, /CAT_ADMIN_PASSWORD/);
  const l = await fetch(base + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "" }) });
  assert.equal(l.status, 503);
});
