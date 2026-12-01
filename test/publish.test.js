import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
process.env.CAT_DEMO = "1";
process.env.CAT_SECRET_KEY = "test-secret-key-1234567890";
process.env.INSTAGRAM_APP_ID = "ig-app";
process.env.INSTAGRAM_APP_SECRET = "ig-secret";
process.env.PUBLIC_BASE_URL = "https://cat.example.com";

const { createPublishers, threadsText, instagramCaption, threadsLength, blogHtml } = await import("../src/publishers.js");
const { createChannel } = await import("../src/channel.js");
const { exchangeCode, authorizeUrl } = await import("../src/oauth.js");
const { seal, open } = await import("../src/secrets.js");
const { MediaStore, wrap } = await import("../src/media.js");
const { Store } = await import("../src/store.js");
const { Engine } = await import("../src/engine.js");

// 요청을 기록하고 정해둔 응답을 돌려주는 가짜 fetch
function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, opts = {}) => {
    const u = new URL(url);
    let body = opts.body;
    if (typeof body === "string" && opts.headers?.["content-type"] === "application/json") body = JSON.parse(body);
    else if (typeof body === "string") body = Object.fromEntries(new URLSearchParams(body));
    else if (body instanceof URLSearchParams) body = Object.fromEntries(body);
    const call = { method: opts.method || "GET", url: u, body, headers: opts.headers || {} };
    calls.push(call);
    const [status, json] = (await handler(call)) || [200, {}];
    return new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
  };
  fn.calls = calls;
  return fn;
}

const noSleep = async () => {};
const carousel = {
  id: "res_abc123", title: "고양이 상식", caption: "오늘의 고양이 상식 🐱", hashtags: ["고양이", "집사", "냥스타그램"],
  format: { type: "carousel", slides: 3 }, slides: [{ heading: "표지", text: "a" }, { heading: "본문", text: "b" }, { heading: "끝", text: "c" }],
  body: "", scenes: [], sources: [],
};
const media3 = { urls: async () => ["https://cat.example.com/media/res_abc123/0.jpg", "https://cat.example.com/media/res_abc123/1.jpg", "https://cat.example.com/media/res_abc123/2.jpg"] };

test("Instagram 캐러셀: 자식 컨테이너 → 상태 확인 → CAROUSEL → media_publish → permalink", async () => {
  let n = 0;
  const f = fakeFetch(({ method, url, body }) => {
    if (method === "POST" && url.pathname.endsWith("/media")) return [200, { id: body.media_type === "CAROUSEL" ? "parent" : `child${++n}` }];
    if (method === "GET" && url.searchParams.get("fields") === "status_code") return [200, { status_code: "FINISHED" }];
    if (url.pathname.endsWith("/media_publish")) return [200, { id: "ig_media_1" }];
    if (url.searchParams.get("fields") === "permalink") return [200, { permalink: "https://www.instagram.com/p/xyz/" }];
  });
  const { instagram } = createPublishers({ fetchImpl: f, sleep: noSleep });
  const out = await instagram.publish({ account: { externalId: "1784" }, secret: { accessToken: "TOKEN" }, result: carousel, media: media3 });
  assert.deepEqual(out, { externalId: "ig_media_1", url: "https://www.instagram.com/p/xyz/" });
  const posts = f.calls.filter((c) => c.method === "POST");
  assert.equal(posts[0].url.toString(), "https://graph.instagram.com/v27.0/1784/media");
  assert.equal(posts[0].body.is_carousel_item, true);
  assert.equal(posts[0].headers.authorization, "Bearer TOKEN");
  const parent = posts.find((c) => c.body.media_type === "CAROUSEL");
  assert.equal(parent.body.children, "child1,child2,child3");
  assert.match(parent.body.caption, /#고양이 #집사 #냥스타그램$/);
  assert.equal(posts.at(-1).body.creation_id, "parent");
});

test("Instagram: 컨테이너 ERROR 면 실패, 토큰 오류(190)는 재연결 필요로 표시", async () => {
  const bad = fakeFetch(({ method }) => (method === "POST" ? [200, { id: "c1" }] : [200, { status_code: "ERROR" }]));
  const ig1 = createPublishers({ fetchImpl: bad, sleep: noSleep }).instagram;
  await assert.rejects(ig1.publish({ account: { externalId: "1" }, secret: { accessToken: "t" }, result: { ...carousel, format: { type: "image" }, slides: [] }, media: { urls: async () => ["https://x/0.jpg"] } }), /미디어 처리 실패/);

  const expired = fakeFetch(() => [400, { error: { message: "Error validating access token", type: "OAuthException", code: 190 } }]);
  const ig2 = createPublishers({ fetchImpl: expired, sleep: noSleep }).instagram;
  await assert.rejects(ig2.publish({ account: { externalId: "1" }, secret: { accessToken: "t" }, result: carousel, media: media3 }), (e) => e.reauth === true);
});

test("영상 형식은 Instagram·Threads 발행 불가로 안내", async () => {
  const { instagram, threads } = createPublishers({ fetchImpl: fakeFetch(() => {}), sleep: noSleep });
  const video = { ...carousel, format: { type: "video" } };
  await assert.rejects(instagram.publish({ account: {}, secret: {}, result: video, media: media3 }), /영상 형식/);
  await assert.rejects(threads.publish({ account: {}, secret: {}, result: video, media: media3 }), /영상 형식/);
});

test("Threads 텍스트: TEXT 컨테이너 → 30초 대기 → status → threads_publish", async () => {
  const waits = [];
  const f = fakeFetch(({ method, url }) => {
    if (url.pathname.endsWith("/threads")) return [200, { id: "tc1" }];
    if (method === "GET" && url.searchParams.get("fields") === "status,error_message") return [200, { status: "FINISHED" }];
    if (url.pathname.endsWith("/threads_publish")) return [200, { id: "th_1" }];
    return [200, { permalink: "https://www.threads.com/@cat/post/1" }];
  });
  const { threads } = createPublishers({ fetchImpl: f, sleep: async (ms) => waits.push(ms) });
  const result = { ...carousel, format: { type: "text" }, body: "본문 ".repeat(300) };
  const out = await threads.publish({ account: { externalId: "99" }, secret: { accessToken: "TT" }, result, media: media3 });
  assert.equal(out.externalId, "th_1");
  const create = f.calls[0];
  assert.equal(create.url.toString(), "https://graph.threads.com/v1.0/99/threads");
  assert.equal(create.body.media_type, "TEXT");
  assert.equal(create.body.access_token, "TT");
  assert.ok(threadsLength(create.body.text) <= 500);
  assert.match(create.body.text, /#고양이$/);
  assert.equal(waits[0], 30000);
});

test("Threads 캐러셀은 IMAGE 자식 + CAROUSEL", async () => {
  let n = 0;
  const f = fakeFetch(({ url, body }) => {
    if (url.pathname.endsWith("/threads")) return [200, { id: body.media_type === "CAROUSEL" ? "car" : `k${++n}` }];
    if (url.searchParams.get("fields")?.startsWith("status")) return [200, { status: "FINISHED" }];
    if (url.pathname.endsWith("/threads_publish")) return [200, { id: "th_2" }];
    return [200, {}];
  });
  const { threads } = createPublishers({ fetchImpl: f, sleep: noSleep });
  await threads.publish({ account: { externalId: "99" }, secret: { accessToken: "TT" }, result: carousel, media: media3 });
  const car = f.calls.find((c) => c.body?.media_type === "CAROUSEL");
  assert.equal(car.body.children, "k1,k2,k3");
  assert.equal(f.calls.filter((c) => c.body?.is_carousel_item === "true").length, 3);
});

test("텍스트 길이 규칙", () => {
  assert.equal(threadsLength("가나다"), 3);
  assert.equal(threadsLength("🐱"), 4); // BMP 밖 문자는 UTF-8 바이트 수
  const long = { ...carousel, caption: "🐱".repeat(300) };
  assert.ok(threadsLength(threadsText(long)) <= 500);
  const ig = instagramCaption({ caption: "x".repeat(3000), hashtags: Array.from({ length: 40 }, (_, i) => `t${i}`) });
  assert.ok([...ig].length <= 2200);
  assert.equal((instagramCaption({ caption: "a", hashtags: Array.from({ length: 40 }, (_, i) => `t${i}`) }).match(/#/g) || []).length, 30);
});

test("WordPress: Basic 인증으로 POST /wp-json/wp/v2/posts", async () => {
  const f = fakeFetch(() => [201, { id: 42, link: "https://blog.example.com/?p=42" }]);
  const { wordpress } = createPublishers({ fetchImpl: f, sleep: noSleep });
  const out = await wordpress.publish({ account: { siteUrl: "https://blog.example.com" }, secret: { username: "me", appPassword: "ab cd" }, result: carousel, media: media3 });
  assert.deepEqual(out, { externalId: "42", url: "https://blog.example.com/?p=42" });
  const c = f.calls[0];
  assert.equal(c.url.toString(), "https://blog.example.com/wp-json/wp/v2/posts");
  assert.equal(c.headers.authorization, "Basic " + Buffer.from("me:ab cd").toString("base64"));
  assert.equal(c.body.status, "publish");
  assert.match(c.body.content, /<img src="https:\/\/cat.example.com\/media\/res_abc123\/1.jpg"/);
  assert.match(c.body.content, /<h2>본문<\/h2>/);
});

test("블로그 HTML 은 본문을 이스케이프한다", () => {
  const h = blogHtml({ ...carousel, format: { type: "text" }, body: "<script>x</script>\n\n둘째 문단" }, []);
  assert.doesNotMatch(h, /<script>/);
  assert.match(h, /<p>둘째 문단<\/p>/);
});

test("OAuth: 인증 URL 과 code → 장기 토큰 → 프로필", async () => {
  const u = new URL(authorizeUrl("instagram", "STATE"));
  assert.equal(u.origin + u.pathname, "https://www.instagram.com/oauth/authorize");
  assert.equal(u.searchParams.get("scope"), "instagram_business_basic,instagram_business_content_publish");
  assert.equal(u.searchParams.get("redirect_uri"), "https://cat.example.com/oauth/instagram/callback");

  const f = fakeFetch(({ url, body }) => {
    if (url.toString() === "https://api.instagram.com/oauth/access_token") {
      assert.equal(body.code, "CODE"); // 끝의 #_ 제거
      return [200, { data: [{ access_token: "short", user_id: "555" }] }];
    }
    if (url.pathname === "/access_token") {
      assert.equal(url.searchParams.get("grant_type"), "ig_exchange_token");
      return [200, { access_token: "long", expires_in: 5183944 }];
    }
    if (url.pathname.endsWith("/me")) return [200, { user_id: "1784", username: "cat_cafe" }];
  });
  const t = await exchangeCode("instagram", "CODE#_", f);
  assert.equal(t.accessToken, "long");
  assert.equal(t.externalId, "1784");
  assert.equal(t.username, "cat_cafe");
});

test("토큰 암호화 왕복", () => {
  const s = seal({ accessToken: "abc" });
  assert.doesNotMatch(s, /abc/);
  assert.deepEqual(open(s), { accessToken: "abc" });
});

test("카드 이미지 렌더링과 줄바꿈", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cat-media-"));
  const m = new MediaStore(dir);
  const names = await m.render(carousel, "CAT");
  assert.deepEqual(names, ["0.jpg", "1.jpg", "2.jpg"]);
  const buf = fs.readFileSync(m.file("res_abc123", 0));
  assert.equal(buf[0], 0xff); // JPEG
  assert.equal(buf[1], 0xd8);
  assert.equal(m.file("../etc", 0), null);
  assert.ok(wrap("가".repeat(100), 40, 400, 3).length === 3);
  fs.rmSync(dir, { recursive: true });
});

// ---------- 엔진 + 채널 통합 ----------
let store, engine, fetchCalls;
beforeEach(() => {
  store = new Store(null);
  fetchCalls = [];
  const media = { render: async () => ["0.jpg"], invalidate() {} };
  let fail = true;
  const f = fakeFetch((c) => {
    fetchCalls.push(c);
    if (c.url.hostname === "blog.example.com") {
      if (fail) { fail = false; return [500, { message: "서버 점검 중" }]; }
      return [201, { id: 7, link: "https://blog.example.com/?p=7" }];
    }
    return [200, {}];
  });
  engine = new Engine(store, { channel: createChannel({ media, fetchImpl: f, sleep: noSleep }) });
  store.insert("accounts", { id: "a_demo", platform: "x", handle: "demo", mode: "demo" });
  store.insert("accounts", { id: "a_wp", platform: "wordpress", handle: "blog", mode: "live", siteUrl: "https://blog.example.com", secret: seal({ username: "u", appPassword: "p" }) });
  store.insert("accounts", { id: "a_nv", platform: "naver_blog", handle: "catblog", mode: "manual" });
});

test("자동 발행: 채널별 결과 기록, 일부 실패 후 실패한 채널만 다시 시도", async () => {
  const a = engine.create({
    request: "블로그 글", format: { type: "text" }, schedule: { days: [1], times: ["10:00"] },
    delivery: { mode: "auto_publish" }, accountIds: ["a_demo", "a_wp", "a_nv"],
  });
  await engine.startSample(a.id).promise;
  const run = await engine.runNow(a.id).promise;
  assert.equal(run.status, "succeeded"); // 일부 채널만 실패하면 회차는 성공, 결과물은 partial
  const r = store.db.results.at(-1);
  assert.equal(r.delivery.status, "partial");
  const byId = Object.fromEntries(r.delivery.channels.map((c) => [c.accountId, c]));
  assert.equal(byId.a_demo.status, "simulated");
  assert.equal(byId.a_nv.status, "manual");
  assert.match(byId.a_nv.html, /<p>/);
  assert.equal(byId.a_wp.status, "failed");
  assert.match(byId.a_wp.error, /서버 점검 중/);

  const wpCallsBefore = fetchCalls.length;
  await engine.retryResult(r.id);
  assert.equal(fetchCalls.length, wpCallsBefore + 1); // 실패한 WordPress 만 다시 호출
  assert.equal(r.delivery.status, "published");
  assert.equal(r.delivery.channels.find((c) => c.accountId === "a_wp").url, "https://blog.example.com/?p=7");
  assert.equal(r.delivery.channels.length, 3);
});
