import { test } from "node:test";
import assert from "node:assert/strict";
import { nextRunAfter, normalizeSchedule, describeSchedule } from "../src/schedule.js";

test("다음 실행은 KST 기준 같은 날 다음 시간", () => {
  // 2026-12-01 09:30 KST = 00:30 UTC (화요일)
  const from = new Date("2026-12-01T00:30:00Z");
  assert.equal(nextRunAfter({ days: [0, 1, 2, 3, 4, 5, 6], times: ["10:00", "18:00"] }, from), "2026-12-01T01:00:00.000Z");
});

test("오늘 시간이 지났으면 다음 해당 요일로", () => {
  // 화요일 22:00 KST, 월요일만 → 다음 주 월요일 10:00 KST
  const from = new Date("2026-12-01T13:00:00Z");
  assert.equal(nextRunAfter({ days: [1], times: ["10:00"] }, from), "2026-12-07T01:00:00.000Z");
});

test("정확히 실행 시각이면 다음 슬롯을 준다", () => {
  const from = new Date("2026-12-01T01:00:00Z"); // 10:00 KST
  assert.equal(nextRunAfter({ days: [2], times: ["10:00", "12:00"] }, from), "2026-12-01T03:00:00.000Z");
});

test("빈 일정은 null", () => {
  assert.equal(nextRunAfter({ days: [], times: ["10:00"] }), null);
});

test("정규화와 설명", () => {
  assert.deepEqual(normalizeSchedule({ days: [3, 1, 1, 9], times: ["9:05", "bad", "21:00"] }), { days: [1, 3], times: ["09:05", "21:00"] });
  assert.equal(describeSchedule({ days: [0, 1, 2, 3, 4, 5, 6], times: ["10:00"] }), "매일 10:00");
  assert.equal(describeSchedule({ days: [1, 2, 3, 4, 5], times: ["12:00", "18:00"] }), "평일 12:00·18:00");
  assert.equal(describeSchedule({ days: [1, 3], times: ["10:00"] }), "매주 월·수 10:00");
});
