import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
process.env.CAT_DEMO = "1";
const { Store } = await import("../src/store.js");
const { Engine } = await import("../src/engine.js");
const { createApp } = await import("../src/server.js");

const store = new Store(null);
const engine = new Engine(store);
const server = http.createServer(createApp({ store, engine }));
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

const call = async (method, path, body) => {
  const res = await fetch(base + path, { method, headers: method === "GET" ? {} : { "content-type": "application/json" }, body: method === "GET" ? undefined : JSON.stringify(body || {}) });
  return { status: res.status, data: await res.json() };
};

test("API 흐름: 계정 → 자동화 → 샘플 → 시작 → 지금 만들기 → 예약함 발행", async () => {
  const acc = await call("POST", "/api/accounts", { platform: "threads", handle: "@cat" });
  assert.equal(acc.status, 201);
  const created = await call("POST", "/api/automations", {
    request: "매일 고양이 상식 텍스트 글", source: { type: "keyword", value: "고양이 건강" },
    format: { type: "text" }, schedule: { days: [1, 2, 3, 4, 5], times: ["12:00"] },
    delivery: { mode: "scheduled" }, accountIds: [acc.data.id],
  });
  assert.equal(created.status, 201);
  const id = created.data.id;
  assert.equal(created.data.scheduleText, "평일 12:00");
  assert.equal((await call("POST", `/api/automations/${id}/activate`)).status, 409);

  await call("POST", `/api/automations/${id}/sample`, {});
  let detail;
  for (let i = 0; i < 50; i++) {
    detail = (await call("GET", `/api/automations/${id}`)).data;
    if (detail.automation.sample.status !== "running") break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(detail.automation.sampleReady, true);
  assert.equal(detail.sampleResults.length, 1);
  assert.equal((await call("POST", `/api/automations/${id}/activate`)).data.status, "active");

  await call("POST", `/api/automations/${id}/run`, {});
  await new Promise((r) => setTimeout(r, 100));
  const queue = await call("GET", "/api/results?status=queued");
  assert.equal(queue.data.length, 1);
  const pub = await call("POST", `/api/results/${queue.data[0].id}/publish`);
  assert.equal(pub.data.delivery.status, "published");
  assert.equal((await call("POST", `/api/results/${queue.data[0].id}/publish`)).status, 409);
});

test("오류 응답과 정적 파일", async () => {
  assert.equal((await call("GET", "/api/nope")).status, 404);
  assert.equal((await call("POST", "/api/automations", { request: "" })).status, 400);
  const html = await fetch(base + "/");
  assert.match(await html.text(), /콘텐츠 자동화/);
  const trav = await fetch(base + "/../package.json");
  assert.doesNotMatch(await trav.text(), /"scripts"/);
});
