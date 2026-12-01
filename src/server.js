// HTTP 서버: JSON API + public/ 정적 파일. 외부 프레임워크 없이 node:http 만 쓴다.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Store, newId } from "./store.js";
import { Engine, HttpError, PLATFORMS } from "./engine.js";
import { describeSchedule } from "./schedule.js";
import { useClaude, MODEL } from "./generator.js";
import { MediaStore } from "./media.js";
import { createChannel } from "./channel.js";
import { seal, hasSecretKey } from "./secrets.js";
import { authMode, isAuthenticated, passwordMatches, issueToken, sessionCookie, LoginLimiter } from "./auth.js";
import { OAUTH, StateStore, authorizeUrl, exchangeCode, oauthConfigured, publicBaseUrl } from "./oauth.js";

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

// 클라이언트로 보내는 계정 정보에서 토큰·비밀번호를 뺀다
export function publicAccount(a) {
  const { secret, ...rest } = a;
  return { ...rest, mode: a.mode || (a.platform === "naver_blog" ? "manual" : "demo") };
}

export function createApp({ store, engine, media, fetchImpl = fetch }) {
  const db = () => store.db;
  const states = new StateStore();
  const limiter = new LoginLimiter();
  const clientIp = (req) => String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket.remoteAddress || "";
  const isHttps = (req) => req.headers["x-forwarded-proto"] === "https" || /^https:/.test(publicBaseUrl() || "");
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
    accounts: db().accounts.map(publicAccount),
    integrations: {
      instagram: oauthConfigured("instagram"),
      threads: oauthConfigured("threads"),
      secretKey: hasSecretKey(),
      publicBaseUrl: publicBaseUrl(),
    },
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
  route("POST", "/api/results/:id/retry", (p) => engine.retryResult(p.id));
  route("POST", "/api/results/:id/cancel", (p) => engine.cancelResult(p.id));
  route("GET", "/api/outbox", () => [...db().outbox].reverse().slice(0, 100).map((m) => ({ ...m, result: store.find("results", m.resultId) })));

  // 설정: SNS 계정, 내 에셋, 크레딧
  // 테스트(모의 발행) 계정 또는 네이버 블로그(수동 발행 도우미)
  route("POST", "/api/accounts", (p, body) => {
    const platform = String(body.platform || "");
    const handle = String(body.handle || "").trim().replace(/^@/, "");
    if (!PLATFORMS.includes(platform)) throw new HttpError(400, "플랫폼을 골라 주세요.");
    if (!/^[\w.\-가-힣]{1,40}$/.test(handle)) throw new HttpError(400, "계정 이름을 확인해 주세요.");
    const mode = platform === "naver_blog" ? "manual" : "demo";
    return publicAccount(store.insert("accounts", { id: newId("acc"), platform, handle, mode, connectedAt: new Date().toISOString() }));
  });
  // WordPress: 애플리케이션 비밀번호로 연결하고 실제로 인증되는지 확인한다
  route("POST", "/api/accounts/wordpress", async (p, body) => {
    let site;
    try {
      site = new URL(String(body.siteUrl || "").trim());
      if (site.protocol !== "https:") throw new Error();
    } catch {
      throw new HttpError(400, "블로그 주소를 https://로 시작하게 입력해 주세요.");
    }
    const username = String(body.username || "").trim();
    const appPassword = String(body.appPassword || "").trim();
    if (!username || !appPassword) throw new HttpError(400, "사용자 이름과 애플리케이션 비밀번호를 입력해 주세요.");
    if (!hasSecretKey()) throw new HttpError(400, "실제 계정을 연결하려면 서버에 CAT_SECRET_KEY(16자 이상)를 설정해야 해요.");
    const siteUrl = site.toString().replace(/\/+$/, "");
    let me;
    try {
      const res = await fetchImpl(new URL("wp-json/wp/v2/users/me?context=edit", siteUrl + "/"), {
        headers: { authorization: "Basic " + Buffer.from(`${username}:${appPassword}`).toString("base64") },
        signal: AbortSignal.timeout(15000),
      });
      me = await res.json().catch(() => ({}));
      if (!res.ok) throw new HttpError(400, `블로그 인증에 실패했어요: ${me.message || `HTTP ${res.status}`}`);
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(400, `블로그에 연결하지 못했어요 (${e.message}).`);
    }
    const handle = `${site.hostname}${me.slug ? ` (${me.slug})` : ""}`;
    const existing = db().accounts.find((a) => a.platform === "wordpress" && a.siteUrl === siteUrl);
    const doc = { platform: "wordpress", handle, mode: "live", status: "ok", siteUrl, externalId: String(me.id ?? ""), secret: seal({ username, appPassword }), connectedAt: new Date().toISOString() };
    if (existing) {
      Object.assign(existing, doc);
      store.save();
      return publicAccount(existing);
    }
    return publicAccount(store.insert("accounts", { id: newId("acc"), ...doc }));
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

  // Instagram·Threads OAuth
  async function oauth(req, res, url) {
    const [, , platform, step] = url.pathname.split("/");
    const back = (q) => {
      res.writeHead(302, { location: `/#/settings?${new URLSearchParams(q)}` });
      res.end();
    };
    if (!OAUTH[platform] || !["start", "callback"].includes(step)) throw new HttpError(404, "없는 경로예요.");
    if (!oauthConfigured(platform)) return back({ error: `${OAUTH[platform].label} 연동 설정(앱 ID·시크릿·PUBLIC_BASE_URL)이 서버에 없어요.` });
    if (!hasSecretKey()) return back({ error: "서버에 CAT_SECRET_KEY(16자 이상)를 설정해야 계정을 연결할 수 있어요." });
    if (step === "start") {
      res.writeHead(302, { location: authorizeUrl(platform, states.issue(platform)) });
      return res.end();
    }
    if (url.searchParams.get("error")) return back({ error: `${OAUTH[platform].label} 연결이 취소됐어요.` });
    if (!states.consume(url.searchParams.get("state"), platform)) return back({ error: "연결 요청이 만료됐어요. 다시 시도해 주세요." });
    try {
      const t = await exchangeCode(platform, url.searchParams.get("code") || "", fetchImpl);
      const now = new Date().toISOString();
      const doc = {
        platform, handle: t.username || t.externalId, mode: "live", status: "ok", externalId: t.externalId,
        secret: seal({ accessToken: t.accessToken }), tokenExpiresAt: t.expiresAt, tokenRefreshedAt: now, connectedAt: now,
      };
      const existing = db().accounts.find((a) => a.platform === platform && a.externalId === t.externalId);
      if (existing) Object.assign(existing, doc);
      else store.insert("accounts", { id: newId("acc"), ...doc });
      store.save();
      return back({ connected: `${OAUTH[platform].label} @${doc.handle}` });
    } catch (e) {
      return back({ error: e.message });
    }
  }

  return async function handler(req, res) {
    const url = new URL(req.url, "http://localhost");
    try {
      // 발행용 카드 이미지 (Instagram·Threads 가 이 주소에서 이미지를 가져간다)
      const m = /^\/media\/(res_[0-9a-f]+)\/(\d+)\.jpg$/.exec(url.pathname);
      if (m && req.method === "GET") {
        const file = media?.file(m[1], Number(m[2]));
        if (!file || !fs.existsSync(file)) throw new HttpError(404, "이미지가 없어요.");
        res.writeHead(200, { "content-type": "image/jpeg", "cache-control": "public, max-age=86400" });
        return fs.createReadStream(file).pipe(res);
      }
      if (url.pathname === "/healthz") return send(res, 200, { ok: true });

      // ---- 로그인 ----
      if (url.pathname === "/api/session" && req.method === "GET") {
        return send(res, 200, { authenticated: isAuthenticated(req), mode: authMode() });
      }
      if (url.pathname === "/api/login" && req.method === "POST") {
        if (authMode() === "locked") throw new HttpError(503, "서버에 CAT_ADMIN_PASSWORD 가 설정되지 않아 로그인할 수 없어요.");
        const ip = clientIp(req);
        if (limiter.blocked(ip)) throw new HttpError(429, "로그인 시도가 너무 많아요. 15분 뒤에 다시 시도해 주세요.");
        const body = await readJson(req);
        if (authMode() === "password" && !passwordMatches(body.password)) {
          limiter.fail(ip);
          throw new HttpError(401, "비밀번호가 맞지 않아요.");
        }
        limiter.reset(ip);
        res.setHeader("set-cookie", sessionCookie(issueToken(), isHttps(req)));
        return send(res, 200, { authenticated: true });
      }
      if (url.pathname === "/api/logout" && req.method === "POST") {
        res.setHeader("set-cookie", sessionCookie("", isHttps(req)));
        return send(res, 200, { authenticated: false });
      }

      if (url.pathname.startsWith("/oauth/") && req.method === "GET") {
        if (!isAuthenticated(req)) {
          res.writeHead(302, { location: "/" });
          return res.end();
        }
        return await oauth(req, res, url);
      }
      if (url.pathname.startsWith("/api/")) {
        if (!isAuthenticated(req)) {
          return send(res, 401, { error: authMode() === "locked" ? "서버에 관리자 비밀번호(CAT_ADMIN_PASSWORD)가 설정되지 않았어요." : "로그인이 필요해요.", needLogin: true });
        }
        // CSRF 방지: 상태를 바꾸는 요청은 JSON 만 받는다(다른 사이트의 폼 전송은 JSON 을 보낼 수 없음)
        if (req.method !== "GET" && !String(req.headers["content-type"] || "").startsWith("application/json")) {
          throw new HttpError(415, "JSON 요청만 받아요.");
        }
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
  const media = new MediaStore(path.join(path.dirname(dataFile), "media"));
  const engine = new Engine(store, { channel: createChannel({ media }) });
  const port = Number(process.env.PORT) || 3000;
  http.createServer(createApp({ store, engine, media })).listen(port, () => {
    console.log(`CAT 실행 중: http://localhost:${port}  (생성 엔진: ${useClaude() ? `Claude ${MODEL}` : "데모 모드"})`);
  });
  const tick = () => engine.tick().catch((e) => console.error("scheduler", e));
  setInterval(tick, 30_000);
  tick();
}
