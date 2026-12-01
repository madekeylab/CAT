import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
process.env.CAT_DEMO = "1";
process.env.CAT_SECRET_KEY = "test-secret-key-1234567890";
process.env.THREADS_APP_ID = "th-app";
process.env.THREADS_APP_SECRET = "th-secret";
process.env.PUBLIC_BASE_URL = "https://cat.example.com";
const { Store } = await import("../src/store.js");
const { Engine } = await import("../src/engine.js");
const { MediaStore } = await import("../src/media.js");
const { createApp } = await import("../src/server.js");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cat-srv-"));
const store = new Store(null);
const engine = new Engine(store);
const media = new MediaStore(dir);
const fakeFetch = async (url, opts = {}) => {
  const u = new URL(url);
  const json = (status, body) => new Response(JSON.stringify(body), { status });
  if (u.hostname === "blog.example.com") {
    return opts.headers?.authorization === "Basic " + Buffer.from("me:good pass").toString("base64") ? json(200, { id: 3, slug: "me" }) : json(401, { message: "잘못된 비밀번호" });
  }
  if (u.pathname === "/oauth/access_token") return json(200, { access_token: "short", user_id: "1" });
  if (u.pathname === "/access_token") return json(200, { access_token: "LONG_SECRET_TOKEN", expires_in: 5183944 });
  if (u.pathname.endsWith("/me")) return json(200, { id: "9001", username: "cat_threads" });
  return json(404, {});
};
const server = http.createServer(createApp({ store, engine, media, fetchImpl: fakeFetch }));
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;
after(() => { server.close(); fs.rmSync(dir, { recursive: true }); });

test("Threads OAuth: start → 인증 페이지로, callback 은 state 를 검사하고 계정을 저장", async () => {
  const start = await fetch(base + "/oauth/threads/start", { redirect: "manual" });
  assert.equal(start.status, 302);
  const loc = new URL(start.headers.get("location"));
  assert.equal(loc.origin + loc.pathname, "https://threads.com/oauth/authorize");
  const state = loc.searchParams.get("state");

  const forged = await fetch(base + "/oauth/threads/callback?code=x&state=forged", { redirect: "manual" });
  assert.match(decodeURIComponent(forged.headers.get("location")), /만료/);

  const cb = await fetch(base + `/oauth/threads/callback?code=abc&state=${state}`, { redirect: "manual" });
  assert.match(decodeURIComponent(cb.headers.get("location")), /connected=Threads/);
  const acc = store.db.accounts.find((a) => a.platform === "threads");
  assert.equal(acc.externalId, "9001");
  assert.equal(acc.mode, "live");

  // 상태 API 에는 토큰이 나가지 않는다
  const st = await (await fetch(base + "/api/state")).text();
  assert.doesNotMatch(st, /LONG_SECRET_TOKEN|secret"/);
  assert.match(st, /cat_threads/);
});

test("Instagram 설정이 없으면 연결 시도 시 안내로 돌아온다", async () => {
  const r = await fetch(base + "/oauth/instagram/start", { redirect: "manual" });
  assert.match(decodeURIComponent(r.headers.get("location")), /error=.*Instagram/);
});

test("WordPress 연결은 실제 인증을 확인한다", async () => {
  const post = (body) => fetch(base + "/api/accounts/wordpress", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  assert.equal((await post({ siteUrl: "http://blog.example.com", username: "me", appPassword: "x" })).status, 400);
  const bad = await post({ siteUrl: "https://blog.example.com", username: "me", appPassword: "nope" });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /잘못된 비밀번호/);
  const ok = await post({ siteUrl: "https://blog.example.com/", username: "me", appPassword: "good pass" });
  const acc = await ok.json();
  assert.equal(ok.status, 201);
  assert.equal(acc.mode, "live");
  assert.equal(acc.secret, undefined);
});

test("발행용 이미지 경로", async () => {
  const r = { id: "res_0a1b", title: "제목", caption: "캡션", format: { type: "image" }, slides: [] };
  await media.render(r, "CAT");
  const img = await fetch(base + "/media/res_0a1b/0.jpg");
  assert.equal(img.status, 200);
  assert.equal(img.headers.get("content-type"), "image/jpeg");
  assert.equal((await fetch(base + "/media/res_0a1b/5.jpg")).status, 404);
  assert.equal((await fetch(base + "/media/..%2F..%2Fx/0.jpg")).status, 200); // 형식이 안 맞으면 앱 화면(index.html)으로
});
