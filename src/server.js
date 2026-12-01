// HTTP 서버: JSON API + public/ 정적 파일. 외부 프레임워크 없이 node:http 만 쓴다.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Store, newId } from "./store.js";
import { Engine, HttpError, PLATFORMS } from "./engine.js";
import { describeSchedule } from "./schedule.js";
import { useClaude, MODEL } from "./generator.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(here, "..", "public");
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml" };

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > 1_000_000) throw new HttpError(413, "요청이 너무 커요.");
    chunks.push(c);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "JSON 형식이 올바르지 않아요.");
  }
}

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

export function createApp({ store, engine }) {
  const db = () => store.db;
  const routes = [];
  const route = (method, pattern, handler) => {
    const keys = [];
    const re = new RegExp("^" + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), "([^/]+)")) + "$");
    routes.push({ method, re, keys, handler });
  };
  const viewAuto = (a) => ({ ...engine.view(a), scheduleText: describeSchedule(a.schedule) });

  route("GET", "/api/state", () => ({
    workspace: db().workspace,
    activeCount: engine.activeCount(),
    accounts: db().accounts,
    assets: db().assets,
    platforms: PLATFORMS,
    engine: { mode: useClaude() ? "claude" : "demo", model: useClaude() ? MODEL : null },
  }));

  // 콘텐츠 자동화
  route("GET", "/api/automations", () => [...db().automations].reverse().map(viewAuto));
  route("POST", "/api/automations", (p, body) => viewAuto(engine.create(body)));
  route("GET", "/api/automations/:id", (p) => {
    const a = engine.get(p.id);
    return {
      automation: viewAuto(a),
      runs: db().runs.filter((r) => r.automationId === a.id).slice(-30).reverse(),
      sampleResults: (a.sample?.resultIds || []).map((id) => store.find("results", id)).filter(Boolean),
    };
  });
  route("PUT", "/api/automations/:id", (p, body) => viewAuto(engine.update(p.id, body)));
  route("DELETE", "/api/automations/:id", (p) => ({ deleted: engine.delete(p.id) }));
  route("POST", "/api/automations/:id/sample", (p, body) => viewAuto(engine.startSample(p.id, body.extraRequest).automation));
  route("POST", "/api/automations/:id/activate", (p) => viewAuto(engine.activate(p.id)));
  route("POST", "/api/automations/:id/pause", (p) => viewAuto(engine.pause(p.id)));
  route("POST", "/api/automations/:id/run", (p, body) => viewAuto(engine.runNow(p.id, body.extraRequest).automation));

  // 결과물 · 예약함
  route("GET", "/api/results", (p, body, q) => {
    let list = db().results.filter((r) => !r.isSample);
    if (q.get("automationId")) list = list.filter((r) => r.automationId === q.get("automationId"));
    if (q.get("status")) list = list.filter((r) => r.delivery.status === q.get("status"));
    const names = Object.fromEntries(db().automations.map((a) => [a.id, a.name]));
    return list.slice(-100).reverse().map((r) => ({ ...r, automationName: names[r.automationId] || "(삭제된 자동화)" }));
  });
  route("PUT", "/api/results/:id", (p, body) => engine.editResult(p.id, body));
  route("POST", "/api/results/:id/publish", (p) => engine.publishResult(p.id));
  route("POST", "/api/results/:id/cancel", (p) => engine.cancelResult(p.id));
  route("GET", "/api/outbox", () => [...db().outbox].reverse().slice(0, 100).map((m) => ({ ...m, result: store.find("results", m.resultId) })));

  // 설정: SNS 계정, 내 에셋, 크레딧
  route("POST", "/api/accounts", (p, body) => {
    const platform = String(body.platform || "");
    const handle = String(body.handle || "").trim().replace(/^@/, "");
    if (!PLATFORMS.includes(platform)) throw new HttpError(400, "플랫폼을 골라 주세요.");
    if (!/^[\w.\-가-힣]{1,40}$/.test(handle)) throw new HttpError(400, "계정 이름을 확인해 주세요.");
    return store.insert("accounts", { id: newId("acc"), platform, handle, connectedAt: new Date().toISOString() });
  });
  route("DELETE", "/api/accounts/:id", (p) => {
    for (const a of db().automations) a.accountIds = a.accountIds.filter((x) => x !== p.id);
    return { deleted: store.remove("accounts", p.id) };
  });
  route("POST", "/api/assets", (p, body) => {
    const title = String(body.title || "").trim().slice(0, 100);
    const text = String(body.body || "").trim().slice(0, 10000);
    if (!title || !text) throw new HttpError(400, "에셋 제목과 내용을 입력해 주세요.");
    return store.insert("assets", { id: newId("asset"), title, body: text, createdAt: new Date().toISOString() });
  });
  route("DELETE", "/api/assets/:id", (p) => ({ deleted: store.remove("assets", p.id) }));
  route("POST", "/api/credits", (p, body) => {
    const amount = Math.floor(Number(body.amount));
    if (![100, 300, 1000].includes(amount)) throw new HttpError(400, "충전 단위를 골라 주세요.");
    db().workspace.credits += amount; // 데모: 결제 연동 지점
    store.save();
    return db().workspace;
  });

  return async function handler(req, res) {
    const url = new URL(req.url, "http://localhost");
    try {
      if (url.pathname.startsWith("/api/")) {
        for (const r of routes) {
          const m = r.method === req.method && r.re.exec(url.pathname);
          if (!m) continue;
          const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
          const body = req.method === "GET" ? {} : await readJson(req);
          const out = await r.handler(params, body, url.searchParams);
          return send(res, req.method === "POST" ? 201 : 200, out);
        }
        throw new HttpError(404, "없는 API 경로예요.");
      }
      // 정적 파일 (SPA: 모르는 경로는 index.html)
      let file = path.normalize(path.join(PUBLIC_DIR, url.pathname));
      if (!file.startsWith(PUBLIC_DIR)) throw new HttpError(403, "forbidden");
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(PUBLIC_DIR, "index.html");
      res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream" });
      fs.createReadStream(file).pipe(res);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) console.error(err);
      send(res, status, { error: status === 500 ? "서버 오류가 발생했어요." : err.message });
    }
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dataFile = path.resolve(process.env.DATA_DIR || path.join(here, "..", "data"), "db.json");
  const store = new Store(dataFile);
  const engine = new Engine(store);
  const port = Number(process.env.PORT) || 3000;
  http.createServer(createApp({ store, engine })).listen(port, () => {
    console.log(`CAT 실행 중: http://localhost:${port}  (생성 엔진: ${useClaude() ? `Claude ${MODEL}` : "데모 모드"})`);
  });
  const tick = () => engine.tick().catch((e) => console.error("scheduler", e));
  setInterval(tick, 30_000);
  tick();
}
