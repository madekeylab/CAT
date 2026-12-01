// 콘텐츠 자동화의 규칙: 검증, 비용, 샘플 → 활성화, 실행(리서치 → 제작 → 전달), 스케줄러.
import crypto from "node:crypto";
import { newId } from "./store.js";
import { normalizeSchedule, nextRunAfter } from "./schedule.js";
import * as gen from "./generator.js";

export const SOURCE_TYPES = ["ai", "keyword", "url", "assets"];
export const FORMAT_TYPES = ["text", "image", "carousel", "video"];
export const DELIVERY_MODES = ["auto_publish", "scheduled", "email"];
export const PLATFORMS = ["instagram", "threads", "wordpress", "naver_blog", "x", "facebook", "youtube", "tiktok", "linkedin"];
const MAX_FAILURES = 3; // 연속 실패가 이만큼 쌓이면 자동으로 일시중지
const QUEUE_DELAY_MS = 2 * 60 * 60 * 1000; // 예약함에 넣은 결과는 2시간 뒤 발행

// 실제 연동 없이 모든 채널을 모의 발행 (테스트·로컬 개발용 기본값)
export const simulatedChannel = { publish: async () => ({ simulated: true }) };

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// 회차당 크레딧
export function costPerRun(a) {
  let c = { text: 2, image: 4, carousel: 3 + (a.format?.slides || 0), video: 20 }[a.format?.type] ?? 2;
  if (a.source?.type === "keyword") c += 2;
  if (a.source?.type === "url") c += 1;
  return c;
}

export function runsPerMonth(a) {
  const { days, times } = normalizeSchedule(a.schedule);
  return Math.round((days.length * times.length * 30) / 7);
}

// 샘플을 다시 만들어야 하는 설정만 해시에 넣는다(일정·전달 방식 변경은 샘플을 무효로 하지 않음).
export function configHash(a) {
  const key = JSON.stringify([a.request, a.source, a.format]);
  return crypto.createHash("sha1").update(key).digest("hex").slice(0, 12);
}

export function validateInput(input, db) {
  const name = String(input.name ?? "").trim();
  const request = String(input.request ?? "").trim();
  if (!request) throw new HttpError(400, "어떤 콘텐츠를 만들지 요청 내용을 적어 주세요.");
  if (request.length > 2000) throw new HttpError(400, "요청 내용은 2000자 이내로 적어 주세요.");

  const sourceType = input.source?.type ?? "ai";
  if (!SOURCE_TYPES.includes(sourceType)) throw new HttpError(400, "소재 출처가 올바르지 않아요.");
  const sourceValue = String(input.source?.value ?? "").trim();
  if (sourceType === "keyword" && !sourceValue) throw new HttpError(400, "웹 검색 키워드를 입력해 주세요.");
  if (sourceType === "url") {
    try {
      const u = new URL(sourceValue);
      if (!/^https?:$/.test(u.protocol)) throw new Error();
    } catch {
      throw new HttpError(400, "사이트 주소(https://…)를 정확히 입력해 주세요.");
    }
  }

  const formatType = input.format?.type ?? "carousel";
  if (!FORMAT_TYPES.includes(formatType)) throw new HttpError(400, "콘텐츠 형식이 올바르지 않아요.");
  const slides = formatType === "carousel" ? Math.min(10, Math.max(3, Number(input.format?.slides) || 5)) : 0;

  const schedule = normalizeSchedule(input.schedule);
  if (!schedule.days.length) throw new HttpError(400, "요일을 하나 이상 골라 주세요.");
  if (!schedule.times.length) throw new HttpError(400, "생성 시간을 하나 이상 골라 주세요.");

  const mode = input.delivery?.mode ?? "scheduled";
  if (!DELIVERY_MODES.includes(mode)) throw new HttpError(400, "전달 방식이 올바르지 않아요.");
  const email = String(input.delivery?.email ?? "").trim();
  if (mode === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "받을 이메일 주소를 확인해 주세요.");

  const accountIds = [...new Set(input.accountIds ?? [])].filter((id) => db.accounts.some((acc) => acc.id === id));
  if (mode !== "email" && !accountIds.length) throw new HttpError(400, "발행할 SNS 계정을 하나 이상 골라 주세요. (계정이 없다면 '메일로 받기'를 고르세요)");

  return {
    name: name || request.slice(0, 30),
    description: String(input.description ?? "").trim().slice(0, 300),
    request,
    source: { type: sourceType, value: sourceType === "ai" || sourceType === "assets" ? "" : sourceValue },
    format: { type: formatType, slides },
    schedule,
    delivery: { mode, email: mode === "email" ? email : "" },
    accountIds,
  };
}

export class Engine {
  // channel: { publish(account, result) → { externalId, url } | { simulated } | { manual, html }, refreshTokens?(accounts, now) }
  constructor(store, { now = () => new Date(), channel = simulatedChannel } = {}) {
    this.store = store;
    this.now = now;
    this.channel = channel;
    this.lastTokenCheck = 0;
    this.running = new Set(); // 실행 중인 automation id
    // 서버가 실행 도중 꺼졌다면 '실행 중' 상태가 남지 않게 정리
    for (const a of store.db.automations) {
      if (a.sample?.status === "running") a.sample = { ...a.sample, status: "failed", error: "서버 재시작으로 중단됐어요." };
    }
    for (const r of store.db.runs) {
      if (r.status === "running") Object.assign(r, { status: "failed", error: "서버 재시작으로 중단됐어요." });
    }
    store.save();
  }

  get db() {
    return this.store.db;
  }

  view(a) {
    const hash = configHash(a);
    const sampleReady = a.sample?.status === "ready" && a.sample.configHash === hash;
    return {
      ...a,
      cost: { perRun: costPerRun(a), runsPerMonth: runsPerMonth(a), perMonth: costPerRun(a) * runsPerMonth(a) },
      sampleReady,
      sampleOutdated: a.sample?.status === "ready" && a.sample.configHash !== hash,
      running: this.running.has(a.id),
    };
  }

  activeCount() {
    return this.db.automations.filter((a) => a.status === "active").length;
  }

  get(id) {
    const a = this.store.find("automations", id);
    if (!a) throw new HttpError(404, "콘텐츠 자동화를 찾을 수 없어요.");
    return a;
  }

  create(input) {
    const data = validateInput(input, this.db);
    const t = this.now().toISOString();
    const a = {
      id: newId("auto"),
      ...data,
      status: "draft",
      sample: { status: "none" },
      nextRunAt: null,
      lastRun: null,
      failures: 0,
      runCount: 0,
      createdAt: t,
      updatedAt: t,
    };
    return this.store.insert("automations", a);
  }

  update(id, input) {
    const a = this.get(id);
    if (a.sample?.status === "running") throw new HttpError(409, "샘플 생성이 끝나면 설정을 수정할 수 있어요.");
    Object.assign(a, validateInput({ ...a, ...input }, this.db), { updatedAt: this.now().toISOString() });
    if (a.status === "active") {
      if (configHash(a) !== a.sample?.configHash) {
        // 콘텐츠 설정이 바뀌면 새 샘플을 확인하기 전까지 멈춘다
        a.status = "paused";
        a.nextRunAt = null;
      } else {
        a.nextRunAt = nextRunAfter(a.schedule, this.now());
      }
    }
    this.store.save();
    return a;
  }

  delete(id) {
    this.get(id);
    this.db.results = this.db.results.filter((r) => !(r.automationId === id && r.delivery.status === "queued"));
    return this.store.remove("automations", id);
  }

  activate(id) {
    const a = this.get(id);
    const v = this.view(a);
    if (!v.sampleReady) throw new HttpError(409, "현재 설정으로 샘플을 생성하고 결과를 확인한 후 자동화를 시작해 주세요.");
    if (a.status !== "active") {
      const limit = this.db.workspace.plan.activeLimit;
      if (this.activeCount() >= limit) {
        throw new HttpError(409, `활성 자동화 한도에 도달했어요. 현재 플랜에서는 ${limit}개까지 활성화할 수 있어요. 하나를 일시중지해 주세요.`);
      }
    }
    a.status = "active";
    a.failures = 0;
    a.nextRunAt = nextRunAfter(a.schedule, this.now());
    this.store.save();
    return a;
  }

  pause(id) {
    const a = this.get(id);
    a.status = "paused";
    a.nextRunAt = null;
    this.store.save();
    return a;
  }

  // 샘플: 발행하지 않는 실제 결과물. 크레딧을 쓰지만 워크스페이스의 첫 샘플은 무료.
  startSample(id, extraRequest = "") {
    const a = this.get(id);
    if (this.running.has(id)) throw new HttpError(409, "이미 실행 중이에요.");
    const free = this.db.workspace.firstSampleFree;
    const cost = free ? 0 : costPerRun(a);
    this.ensureCredits(cost);
    a.sample = { status: "running", configHash: configHash(a), startedAt: this.now().toISOString() };
    this.store.save();
    const promise = this.execute(a, { kind: "sample", cost, extraRequest }).then((run) => {
      if (run.status === "succeeded") {
        a.sample = { status: "ready", configHash: a.sample.configHash, runId: run.id, resultIds: run.resultIds, at: run.finishedAt };
        if (free) this.db.workspace.firstSampleFree = false;
      } else {
        a.sample = { status: "failed", configHash: a.sample.configHash, runId: run.id, error: run.error };
      }
      this.store.save();
      return run;
    });
    return { automation: a, promise };
  }

  runNow(id, extraRequest = "") {
    const a = this.get(id);
    if (!this.view(a).sampleReady) throw new HttpError(409, "샘플을 확인하고 시작해야 실행할 수 있어요.");
    if (this.running.has(id)) throw new HttpError(409, "이미 실행 중이에요.");
    const cost = costPerRun(a);
    this.ensureCredits(cost);
    const promise = this.execute(a, { kind: "manual", cost, extraRequest });
    return { automation: a, promise };
  }

  ensureCredits(cost) {
    if (this.db.workspace.credits < cost) {
      throw new HttpError(402, `크레딧이 부족해요. 필요 ${cost} · 잔액 ${this.db.workspace.credits}`);
    }
  }

  // 한 회차 실행: research → generate → deliver. 실패해도 예외를 던지지 않고 run 기록을 남긴다.
  async execute(a, { kind, cost, extraRequest = "" }) {
    this.running.add(a.id);
    const run = {
      id: newId("run"),
      automationId: a.id,
      kind,
      status: "running",
      startedAt: this.now().toISOString(),
      finishedAt: null,
      steps: [
        { key: "research", status: "pending", detail: "" },
        { key: "generate", status: "pending", detail: "" },
        { key: "deliver", status: "pending", detail: "" },
      ],
      resultIds: [],
      cost: 0,
      error: null,
    };
    this.store.insert("runs", run);
    const step = (key, status, detail = "") => {
      Object.assign(run.steps.find((s) => s.key === key), { status, detail, at: this.now().toISOString() });
      this.store.save();
    };
    let current = "research";
    try {
      step("research", "running");
      const found = await gen.research(a, { assets: this.db.assets, runIndex: a.runCount });
      step("research", "done", found.summary);

      current = "generate";
      step("generate", "running");
      const channels = this.db.accounts.filter((acc) => a.accountIds.includes(acc.id));
      const recentTitles = this.db.results
        .filter((r) => r.automationId === a.id)
        .slice(-10)
        .map((r) => r.title);
      const content = await gen.generate(a, found, { extraRequest, channels, recentTitles, runIndex: a.runCount });
      this.db.workspace.credits -= cost;
      run.cost = cost;
      step("generate", "done", `${gen.FORMAT_LABELS[a.format.type]}${a.format.type === "carousel" ? ` ${content.slides.length}장` : ""} · ${cost}크레딧`);

      current = "deliver";
      step("deliver", "running");
      const result = {
        id: newId("res"),
        automationId: a.id,
        runId: run.id,
        isSample: kind === "sample",
        format: { ...a.format },
        ...content,
        sources: found.sources,
        channels: channels.map((c) => ({ id: c.id, platform: c.platform, handle: c.handle })),
        delivery: { mode: a.delivery.mode, status: "draft" },
        createdAt: this.now().toISOString(),
      };
      this.store.insert("results", result);
      run.resultIds.push(result.id);
      if (kind === "sample") {
        step("deliver", "done", "샘플이라 어디에도 발행하지 않았어요.");
      } else {
        const { ok, detail } = await this.deliver(a, result);
        step("deliver", ok ? "done" : "failed", detail);
        if (!ok) throw new Error(detail);
      }

      run.status = "succeeded";
      if (kind !== "sample") a.runCount += 1;
      a.failures = 0;
    } catch (err) {
      run.status = "failed";
      run.error = err?.message || String(err);
      step(current, "failed", run.error);
      if (kind !== "sample") {
        a.failures = (a.failures || 0) + 1;
        if (a.failures >= MAX_FAILURES && a.status === "active") {
          a.status = "paused";
          a.nextRunAt = null;
          a.pausedReason = `연속 ${MAX_FAILURES}회 실패로 일시중지됐어요.`;
        }
      }
    } finally {
      run.finishedAt = this.now().toISOString();
      if (kind !== "sample") a.lastRun = { at: run.finishedAt, status: run.status, runId: run.id, error: run.error };
      this.running.delete(a.id);
      this.store.save();
    }
    return run;
  }

  // 전달. 반환: { ok, detail }
  async deliver(a, result) {
    const t = this.now();
    if (a.delivery.mode === "auto_publish") {
      result.delivery = { mode: "auto_publish", status: "publishing" };
      return this.publishToChannels(result);
    }
    if (a.delivery.mode === "scheduled") {
      const at = new Date(t.getTime() + QUEUE_DELAY_MS).toISOString();
      result.delivery = { mode: "scheduled", status: "queued", scheduledAt: at };
      return { ok: true, detail: "예약함에 넣었어요. 발행 전 수정하거나 취소할 수 있어요." };
    }
    this.store.insert("outbox", {
      id: newId("mail"),
      to: a.delivery.email,
      subject: `[CAT] ${result.title}`,
      resultId: result.id,
      sentAt: t.toISOString(),
    });
    result.delivery = { mode: "email", status: "emailed", emailedAt: t.toISOString(), to: a.delivery.email };
    return { ok: true, detail: `${a.delivery.email}(으)로 보냈어요.` };
  }

  // 결과물을 연결된 채널마다 발행하고 채널별 결과를 result.delivery.channels 에 남긴다.
  // only: 다시 시도할 계정 id 목록(없으면 전체)
  async publishToChannels(result, only = null) {
    const prev = new Map((result.delivery.channels || []).map((c) => [c.accountId, c]));
    const targets = result.channels.filter((c) => !only || only.includes(c.id));
    result.delivery = { ...result.delivery, status: "publishing" };
    this.store.save();
    for (const ch of targets) {
      const account = this.store.find("accounts", ch.id);
      let entry = { accountId: ch.id, platform: ch.platform, handle: ch.handle, at: this.now().toISOString() };
      try {
        if (!account) throw new Error("연결이 해제된 계정이에요.");
        const out = await this.channel.publish(account, result);
        if (out.simulated) entry = { ...entry, status: "simulated" };
        else if (out.manual) entry = { ...entry, status: "manual", html: out.html };
        else entry = { ...entry, status: "published", externalId: out.externalId, url: out.url };
      } catch (err) {
        entry = { ...entry, status: "failed", error: err?.message || String(err) };
        if (err?.reauth && account) {
          account.status = "reauth";
          entry.error += " (계정을 다시 연결해 주세요)";
        }
      }
      prev.set(ch.id, entry);
      this.store.save();
    }
    const channels = result.channels.map((c) => prev.get(c.id)).filter(Boolean);
    const failed = channels.filter((c) => c.status === "failed");
    const status = !channels.length ? "failed" : !failed.length ? "published" : failed.length === channels.length ? "failed" : "partial";
    result.delivery = { ...result.delivery, status, channels, publishedAt: status === "failed" ? result.delivery.publishedAt : this.now().toISOString() };
    this.store.save();
    const label = { published: "발행", simulated: "테스트 계정이라 모의 발행", manual: "붙여넣기 준비", failed: "실패" };
    const detail = channels.map((c) => `${c.platform} @${c.handle}: ${label[c.status]}${c.error ? ` (${c.error})` : ""}`).join(" · ") || "발행할 채널이 없어요.";
    return { ok: status !== "failed", detail };
  }

  async publishResult(id) {
    const r = this.store.find("results", id);
    if (!r) throw new HttpError(404, "결과물을 찾을 수 없어요.");
    if (r.delivery.status !== "queued") throw new HttpError(409, "예약함에 있는 결과물만 발행할 수 있어요.");
    await this.publishToChannels(r);
    return r;
  }

  // 실패한 채널만 다시 발행
  async retryResult(id) {
    const r = this.store.find("results", id);
    if (!r) throw new HttpError(404, "결과물을 찾을 수 없어요.");
    if (!["failed", "partial"].includes(r.delivery.status)) throw new HttpError(409, "실패한 발행만 다시 시도할 수 있어요.");
    const failedIds = (r.delivery.channels || []).filter((c) => c.status === "failed").map((c) => c.accountId);
    await this.publishToChannels(r, failedIds.length ? failedIds : null);
    return r;
  }

  cancelResult(id) {
    const r = this.store.find("results", id);
    if (!r) throw new HttpError(404, "결과물을 찾을 수 없어요.");
    if (r.delivery.status !== "queued") throw new HttpError(409, "예약함에 있는 결과물만 취소할 수 있어요.");
    r.delivery = { ...r.delivery, status: "canceled", canceledAt: this.now().toISOString() };
    this.store.save();
    return r;
  }

  editResult(id, input) {
    const r = this.store.find("results", id);
    if (!r) throw new HttpError(404, "결과물을 찾을 수 없어요.");
    if (r.delivery.status === "published") throw new HttpError(409, "이미 발행된 결과물은 수정할 수 없어요.");
    if (typeof input.title === "string") r.title = input.title.slice(0, 200);
    if (typeof input.caption === "string") r.caption = input.caption.slice(0, 5000);
    if (Array.isArray(input.hashtags)) r.hashtags = input.hashtags.map((h) => String(h).replace(/^#/, "").trim()).filter(Boolean).slice(0, 30);
    this.channel.invalidate?.(r.id); // 카드 이미지를 새 내용으로 다시 그리도록
    this.store.save();
    return r;
  }

  // 스케줄러 한 번: 실행할 때가 된 자동화를 돌리고, 예약함의 발행 시각이 지난 결과를 발행한다.
  async tick() {
    const now = this.now();
    const jobs = [];
    for (const a of this.db.automations) {
      if (a.status !== "active" || !a.nextRunAt || new Date(a.nextRunAt) > now) continue;
      if (this.running.has(a.id)) continue;
      a.nextRunAt = nextRunAfter(a.schedule, now);
      const cost = costPerRun(a);
      if (this.db.workspace.credits < cost) {
        const t = now.toISOString();
        this.store.insert("runs", {
          id: newId("run"), automationId: a.id, kind: "scheduled", status: "skipped", startedAt: t, finishedAt: t,
          steps: [], resultIds: [], cost: 0, error: `크레딧 부족으로 건너뛰었어요 (필요 ${cost}).`,
        });
        a.failures = (a.failures || 0) + 1;
        a.lastRun = { at: t, status: "skipped", error: "크레딧 부족" };
        if (a.failures >= MAX_FAILURES) {
          a.status = "paused";
          a.nextRunAt = null;
          a.pausedReason = "크레딧 부족이 반복되어 일시중지됐어요.";
        }
        continue;
      }
      jobs.push(this.execute(a, { kind: "scheduled", cost }));
    }
    for (const r of this.db.results) {
      if (r.delivery.status === "queued" && new Date(r.delivery.scheduledAt) <= now) {
        jobs.push(this.publishToChannels(r)); // 상태가 곧바로 publishing 으로 바뀌어 중복 발행되지 않는다
      }
    }
    if (this.channel.refreshTokens && now - this.lastTokenCheck >= 60 * 60 * 1000) {
      this.lastTokenCheck = now.getTime();
      jobs.push(this.channel.refreshTokens(this.db.accounts, now).then(() => this.store.save()));
    }
    this.store.save();
    return Promise.all(jobs);
  }
}
