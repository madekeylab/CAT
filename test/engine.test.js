import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
process.env.CAT_DEMO = "1";
const { Store } = await import("../src/store.js");
const { Engine, costPerRun } = await import("../src/engine.js");

let store, engine, clock;
beforeEach(() => {
  store = new Store(null); // 메모리 전용
  clock = new Date("2026-12-01T00:30:00Z"); // 09:30 KST
  engine = new Engine(store, { now: () => clock });
  store.insert("accounts", { id: "acc_1", platform: "instagram", handle: "cat" });
});

const base = (over = {}) => ({
  request: "신메뉴 소개 카드뉴스",
  source: { type: "ai" },
  format: { type: "carousel", slides: 5 },
  schedule: { days: [0, 1, 2, 3, 4, 5, 6], times: ["10:00"] },
  delivery: { mode: "scheduled" },
  accountIds: ["acc_1"],
  ...over,
});

async function readyAutomation(over) {
  const a = engine.create(base(over));
  await engine.startSample(a.id).promise;
  return a;
}

test("입력 검증", () => {
  assert.throws(() => engine.create(base({ request: " " })), /요청 내용/);
  assert.throws(() => engine.create(base({ source: { type: "keyword", value: "" } })), /키워드/);
  assert.throws(() => engine.create(base({ source: { type: "url", value: "ftp://x" } })), /사이트 주소/);
  assert.throws(() => engine.create(base({ accountIds: [] })), /SNS 계정/);
  assert.throws(() => engine.create(base({ delivery: { mode: "email", email: "nope" } })), /이메일/);
  const a = engine.create(base({ format: { type: "carousel", slides: 99 } }));
  assert.equal(a.format.slides, 10);
  assert.equal(a.status, "draft");
});

test("샘플을 확인하기 전에는 시작할 수 없다", () => {
  const a = engine.create(base());
  assert.throws(() => engine.activate(a.id), /샘플/);
});

test("첫 샘플은 무료, 샘플은 발행하지 않는다", async () => {
  const a = await readyAutomation();
  assert.equal(a.sample.status, "ready");
  assert.equal(store.db.workspace.credits, 300);
  assert.equal(store.db.workspace.firstSampleFree, false);
  const res = store.find("results", a.sample.resultIds[0]);
  assert.equal(res.isSample, true);
  assert.equal(res.delivery.status, "draft");
  assert.equal(res.slides.length, 5);
  // 두 번째 샘플부터는 크레딧 차감
  await engine.startSample(a.id).promise;
  assert.equal(store.db.workspace.credits, 300 - costPerRun(a));
});

test("시작하면 다음 실행 시각이 잡히고 스케줄러가 실행한다", async () => {
  const a = await readyAutomation();
  engine.activate(a.id);
  assert.equal(a.nextRunAt, "2026-12-01T01:00:00.000Z");
  clock = new Date("2026-12-01T01:00:30Z");
  await engine.tick();
  assert.equal(a.lastRun.status, "succeeded");
  assert.equal(a.nextRunAt, "2026-12-02T01:00:00.000Z");
  const queued = store.db.results.filter((r) => r.delivery.status === "queued");
  assert.equal(queued.length, 1);
  // 예약함 결과는 2시간 뒤 자동 발행
  clock = new Date("2026-12-01T03:01:00Z");
  await engine.tick();
  assert.equal(queued[0].delivery.status, "published");
});

test("활성 한도", async () => {
  for (let i = 0; i < 3; i++) engine.activate((await readyAutomation()).id);
  const d = await readyAutomation();
  assert.throws(() => engine.activate(d.id), /한도/);
  engine.pause(store.db.automations[0].id);
  engine.activate(d.id);
});

test("콘텐츠 설정을 바꾸면 일시중지되고 새 샘플이 필요하다. 일정 변경은 괜찮다", async () => {
  const a = await readyAutomation();
  engine.activate(a.id);
  engine.update(a.id, { schedule: { days: [1], times: ["12:00"] } });
  assert.equal(a.status, "active");
  engine.update(a.id, { request: "다른 요청" });
  assert.equal(a.status, "paused");
  assert.equal(engine.view(a).sampleOutdated, true);
  assert.throws(() => engine.activate(a.id), /샘플/);
});

test("전달 방식: 자동 발행과 메일", async () => {
  const pub = await readyAutomation({ delivery: { mode: "auto_publish" } });
  await engine.runNow(pub.id).promise;
  assert.equal(store.db.results.at(-1).delivery.status, "published");
  const mail = await readyAutomation({ delivery: { mode: "email", email: "me@example.com" }, accountIds: [] });
  await engine.runNow(mail.id).promise;
  assert.equal(store.db.results.at(-1).delivery.status, "emailed");
  assert.equal(store.db.outbox.at(-1).to, "me@example.com");
});

test("크레딧이 부족하면 건너뛰고, 반복되면 일시중지", async () => {
  const a = await readyAutomation();
  engine.activate(a.id);
  store.db.workspace.credits = 0;
  assert.throws(() => engine.runNow(a.id), /크레딧/);
  for (let i = 0; i < 3; i++) {
    clock = new Date(new Date(a.nextRunAt).getTime() + 1000);
    await engine.tick();
  }
  assert.equal(a.status, "paused");
  assert.match(a.pausedReason, /크레딧/);
});

test("내 에셋이 없으면 리서치 단계에서 실패로 기록", async () => {
  const a = engine.create(base({ source: { type: "assets" } }));
  const run = await engine.startSample(a.id).promise;
  assert.equal(run.status, "failed");
  assert.equal(run.steps[0].status, "failed");
  assert.equal(a.sample.status, "failed");
  store.insert("assets", { id: "as1", title: "유자 라떼", body: "겨울 한정" });
  const run2 = await engine.startSample(a.id).promise;
  assert.equal(run2.status, "succeeded");
  assert.match(run2.steps[0].detail, /유자 라떼/);
});
