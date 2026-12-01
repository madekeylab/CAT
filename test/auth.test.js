import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
process.env.CAT_DEMO = "1";
process.env.CAT_ADMIN_PASSWORD = "correct horse battery";
process.env.CAT_SECRET_KEY = "test-secret-key-1234567890";
const { Store } = await import("../src/store.js");
const { Engine } = await import("../src/engine.js");
const { createApp } = await import("../src/server.js");
const { issueToken, verifyToken, LoginLimiter } = await import("../src/auth.js");

const store = new Store(null);
const server = http.createServer(createApp({ store, engine: new Engine(store) }));
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());
const login = (password) => fetch(base + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password }) });

test("로그인 전에는 API·OAuth 가 막히고, 상태 확인과 화면 파일은 열려 있다", async () => {
  const r = await fetch(base + "/api/automations");
  assert.equal(r.status, 401);
  assert.equal((await r.json()).needLogin, true);
  const o = await fetch(base + "/oauth/instagram/start", { redirect: "manual" });
  assert.equal(o.headers.get("location"), "/");
  assert.equal((await fetch(base + "/healthz")).status, 200);
  assert.equal((await fetch(base + "/")).status, 200);
  assert.deepEqual(await (await fetch(base + "/api/session")).json(), { authenticated: false, mode: "password" });
});

test("틀린 비밀번호는 401, 맞으면 HttpOnly 세션 쿠키", async () => {
  assert.equal((await login("wrong")).status, 401);
  const ok = await login("correct horse battery");
  assert.equal(ok.status, 200);
  const cookie = ok.headers.get("set-cookie");
  assert.match(cookie, /cat_session=v1\./);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  const session = cookie.split(";")[0];
  const r = await fetch(base + "/api/automations", { headers: { cookie: session } });
  assert.equal(r.status, 200);
  // JSON 이 아닌 상태 변경 요청은 거부(CSRF 방지)
  const form = await fetch(base + "/api/credits", { method: "POST", headers: { cookie: session, "content-type": "application/x-www-form-urlencoded" }, body: "amount=1000" });
  assert.equal(form.status, 415);
  // 로그아웃은 쿠키를 지운다
  const out = await fetch(base + "/api/logout", { method: "POST", headers: { cookie: session, "content-type": "application/json" }, body: "{}" });
  assert.match(out.headers.get("set-cookie"), /Max-Age=0/);
});

test("위조·만료 토큰 거부", () => {
  const t = issueToken();
  assert.equal(verifyToken(t), true);
  assert.equal(verifyToken(t.slice(0, -2) + "xx"), false);
  assert.equal(verifyToken(t.replace(/^v1\.\d+/, "v1.9999999999")), false); // 만료 시각 조작
  assert.equal(verifyToken(issueToken(Date.now() - 31 * 86400 * 1000)), false);
  assert.equal(verifyToken("garbage"), false);
});

test("로그인 시도 제한", () => {
  const l = new LoginLimiter();
  for (let i = 0; i < 10; i++) l.fail("1.2.3.4", 1000);
  assert.equal(l.blocked("1.2.3.4", 2000), true);
  assert.equal(l.blocked("1.2.3.4", 1000 + 16 * 60 * 1000), false);
  assert.equal(l.blocked("5.6.7.8", 2000), false);
});
