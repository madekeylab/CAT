// 채널별 발행기. 각 발행기는 publish({ account, secret, result, media }) → { externalId, url } 를 돌려준다.
// media.urls() 는 결과물 카드 이미지를 렌더링하고 공개 URL 목록을 돌려준다.
//
// 근거 문서 (2026-12 확인):
//  - Instagram API with Instagram Login: graph.instagram.com/v27.0, /{ig-id}/media → status_code → /media_publish
//  - Threads API: graph.threads.com/v1.0, /{user-id}/threads → status → /threads_publish (텍스트 500자)
//  - WordPress REST API: POST /wp-json/wp/v2/posts, 애플리케이션 비밀번호 Basic 인증
//  - 네이버 블로그·티스토리는 글쓰기 공개 API가 없어(티스토리 2024-02 종료) 수동 발행 도우미로 처리

export const IG_VERSION = process.env.IG_API_VERSION || "v27.0";
export const THREADS_VERSION = process.env.THREADS_API_VERSION || "v1.0";
export const IG_HOST = "https://graph.instagram.com";
export const THREADS_HOST = "https://graph.threads.com";

export const LIVE_PLATFORMS = ["instagram", "threads", "wordpress"];
export const MANUAL_PLATFORMS = ["naver_blog"];

export class PublishError extends Error {
  constructor(message, { reauth = false } = {}) {
    super(message);
    this.reauth = reauth; // 토큰 만료 등으로 계정을 다시 연결해야 함
  }
}

const sleepReal = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 텍스트 구성 ----------

export function hashtagText(tags = [], max = 30) {
  return tags.slice(0, max).map((t) => `#${String(t).replace(/^#/, "").replace(/\s+/g, "")}`).join(" ");
}

// Threads 는 이모지 등 BMP 밖 문자를 UTF-8 바이트 수로 센다.
export function threadsLength(s) {
  let n = 0;
  for (const ch of String(s)) n += ch.codePointAt(0) > 0xffff ? Buffer.byteLength(ch) : 1;
  return n;
}

export function truncateBy(s, max, measure = (x) => [...x].length) {
  s = String(s ?? "");
  if (measure(s) <= max) return s;
  const chars = [...s];
  while (chars.length && measure(chars.join("") + "…") > max) chars.pop();
  return chars.join("").trimEnd() + "…";
}

export function instagramCaption(result) {
  const tags = hashtagText(result.hashtags, 30); // Instagram: 해시태그 최대 30개
  return truncateBy([result.caption, tags].filter(Boolean).join("\n\n"), 2200);
}

export function threadsText(result) {
  // Threads 는 게시물당 주제 태그 1개만 연결되므로 첫 해시태그만 붙인다
  const tag = result.hashtags?.[0] ? `#${String(result.hashtags[0]).replace(/\s+/g, "")}` : "";
  const main = result.format?.type === "text" && result.body ? result.body : result.caption;
  const tail = tag ? `\n\n${tag}` : "";
  return truncateBy(main, 500 - threadsLength(tail), threadsLength) + tail;
}

const html = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const paras = (s) => String(s ?? "").split(/\n{2,}/).map((p) => `<p>${html(p).replace(/\n/g, "<br>")}</p>`).join("\n");

export function blogHtml(result, imageUrls = []) {
  const parts = [];
  const fmt = result.format?.type;
  if (fmt === "carousel" && result.slides?.length) {
    result.slides.forEach((s, i) => {
      if (imageUrls[i]) parts.push(`<figure><img src="${html(imageUrls[i])}" alt="${html(s.heading)}"></figure>`);
      parts.push(`<h2>${html(s.heading)}</h2>`, paras(s.text));
    });
    parts.push(paras(result.caption));
  } else if (fmt === "video" && result.scenes?.length) {
    parts.push(paras(result.caption), "<h2>영상 구성</h2><ol>");
    for (const s of result.scenes) parts.push(`<li><strong>${html(s.visual)}</strong> (${s.seconds}초)<br>${html(s.narration)}</li>`);
    parts.push("</ol>");
  } else {
    if (imageUrls[0]) parts.push(`<figure><img src="${html(imageUrls[0])}" alt="${html(result.title)}"></figure>`);
    parts.push(paras(result.body || result.caption));
  }
  if (result.hashtags?.length) parts.push(`<p>${html(hashtagText(result.hashtags, 30))}</p>`);
  if (result.sources?.length) {
    parts.push("<p>출처</p><ul>" + result.sources.map((u) => `<li><a href="${html(u)}">${html(u)}</a></li>`).join("") + "</ul>");
  }
  return parts.join("\n");
}

// ---------- Graph API 공통 ----------

async function graphCall(fetchImpl, method, url, { params = {}, bearer, form = false } = {}) {
  const u = new URL(url);
  const opts = { method, headers: {} };
  if (bearer) opts.headers.authorization = `Bearer ${bearer}`;
  if (method === "GET") {
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
  } else if (form) {
    opts.headers["content-type"] = "application/x-www-form-urlencoded";
    opts.body = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
  } else {
    opts.headers["content-type"] = "application/json";
    opts.body = JSON.stringify(params);
  }
  let res;
  try {
    res = await fetchImpl(u, { ...opts, signal: AbortSignal.timeout(30000) });
  } catch (e) {
    throw new PublishError(`플랫폼 서버에 연결하지 못했어요 (${e.message}).`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error || data.error_message) {
    const err = data.error || {};
    const msg = err.error_user_msg || err.message || data.error_message || `HTTP ${res.status}`;
    // 190: 토큰 만료/무효 (Graph API 공통 OAuthException 코드)
    const reauth = res.status === 401 || err.code === 190 || err.type === "OAuthException" && /token/i.test(msg);
    throw new PublishError(msg, { reauth });
  }
  return data;
}

async function waitForContainer(call, id, field, { sleep, firstWaitMs, intervalMs, tries }) {
  if (firstWaitMs) await sleep(firstWaitMs);
  for (let i = 0; i < tries; i++) {
    const data = await call("GET", id, { fields: field === "status" ? "status,error_message" : field });
    const s = data[field];
    if (s === "FINISHED" || s === "PUBLISHED") return;
    if (s === "ERROR" || s === "EXPIRED") throw new PublishError(`미디어 처리 실패 (${s}${data.error_message ? `: ${data.error_message}` : ""})`);
    await sleep(intervalMs);
  }
  throw new PublishError("미디어 처리가 너무 오래 걸려요. 잠시 후 다시 시도해 주세요.");
}

function requireImages(result, platform) {
  if (result.format?.type === "video") {
    throw new PublishError(`영상 형식은 아직 ${platform}에 발행할 수 없어요. 실제 영상 파일 생성이 필요해요.`);
  }
}

// ---------- 발행기 ----------

export function createPublishers({ fetchImpl = fetch, sleep = sleepReal, timing = {} } = {}) {
  const t = {
    igFirstWaitMs: 0, igIntervalMs: 3000, igTries: 40,
    thFirstWaitMs: 30000, thIntervalMs: 15000, thTries: 20, // Threads 권장: 게시 전 약 30초 대기
    ...timing,
  };

  const instagram = {
    async publish({ account, secret, result, media }) {
      requireImages(result, "Instagram");
      const base = `${IG_HOST}/${IG_VERSION}`;
      const call = (method, path, params) => graphCall(fetchImpl, method, `${base}/${path}`, { params, bearer: secret.accessToken });
      const urls = (await media.urls()).slice(0, 20); // 캐러셀 최대 20장
      const caption = instagramCaption(result);
      let containerId;
      if (urls.length >= 2) {
        const children = [];
        for (const image_url of urls) children.push((await call("POST", `${account.externalId}/media`, { image_url, is_carousel_item: true })).id);
        for (const c of children) await waitForContainer(call, c, "status_code", { sleep, firstWaitMs: t.igFirstWaitMs, intervalMs: t.igIntervalMs, tries: t.igTries });
        containerId = (await call("POST", `${account.externalId}/media`, { media_type: "CAROUSEL", children: children.join(","), caption })).id;
      } else {
        containerId = (await call("POST", `${account.externalId}/media`, { image_url: urls[0], caption })).id;
      }
      await waitForContainer(call, containerId, "status_code", { sleep, firstWaitMs: t.igFirstWaitMs, intervalMs: t.igIntervalMs, tries: t.igTries });
      const published = await call("POST", `${account.externalId}/media_publish`, { creation_id: containerId });
      let url = null;
      try {
        url = (await call("GET", published.id, { fields: "permalink" })).permalink || null;
      } catch {
        /* 링크 조회 실패는 발행 성공에 영향 없음 */
      }
      return { externalId: published.id, url };
    },
  };

  const threads = {
    async publish({ account, secret, result, media }) {
      requireImages(result, "Threads");
      const base = `${THREADS_HOST}/${THREADS_VERSION}`;
      const call = (method, path, params) =>
        graphCall(fetchImpl, method, `${base}/${path}`, { params: { ...params, access_token: secret.accessToken }, form: true });
      const text = threadsText(result);
      const wait = (id) => waitForContainer(call, id, "status", { sleep, firstWaitMs: t.thFirstWaitMs, intervalMs: t.thIntervalMs, tries: t.thTries });
      let containerId;
      if (result.format?.type === "text") {
        containerId = (await call("POST", `${account.externalId}/threads`, { media_type: "TEXT", text })).id;
      } else {
        const urls = (await media.urls()).slice(0, 20);
        if (urls.length >= 2) {
          const children = [];
          for (const image_url of urls) children.push((await call("POST", `${account.externalId}/threads`, { media_type: "IMAGE", image_url, is_carousel_item: true })).id);
          containerId = (await call("POST", `${account.externalId}/threads`, { media_type: "CAROUSEL", children: children.join(","), text })).id;
        } else {
          containerId = (await call("POST", `${account.externalId}/threads`, { media_type: "IMAGE", image_url: urls[0], text })).id;
        }
      }
      await wait(containerId);
      const published = await call("POST", `${account.externalId}/threads_publish`, { creation_id: containerId });
      let url = null;
      try {
        url = (await call("GET", published.id, { fields: "permalink" })).permalink || null;
      } catch {
        /* 링크 조회 실패는 발행 성공에 영향 없음 */
      }
      return { externalId: published.id, url };
    },
  };

  const wordpress = {
    async publish({ account, secret, result, media }) {
      const urls = result.format?.type === "video" ? [] : await media.urls();
      const endpoint = new URL("wp-json/wp/v2/posts", account.siteUrl.endsWith("/") ? account.siteUrl : account.siteUrl + "/");
      let res;
      try {
        res = await fetchImpl(endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Basic " + Buffer.from(`${secret.username}:${secret.appPassword}`).toString("base64"),
          },
          body: JSON.stringify({ title: result.title, content: blogHtml(result, urls), status: "publish" }),
          signal: AbortSignal.timeout(30000),
        });
      } catch (e) {
        throw new PublishError(`블로그 서버에 연결하지 못했어요 (${e.message}).`);
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new PublishError(data.message || `블로그 발행 실패 (HTTP ${res.status})`, { reauth: res.status === 401 || res.status === 403 });
      }
      return { externalId: String(data.id), url: data.link || null };
    },
  };

  // 네이버 블로그: 공개 글쓰기 API가 없어 발행용 본문을 준비만 하고 사용자가 붙여넣는다.
  const naver_blog = {
    async publish({ result, media }) {
      const urls = result.format?.type === "video" ? [] : await media.urls();
      return { manual: true, html: blogHtml(result, urls) };
    },
  };

  return { instagram, threads, wordpress, naver_blog };
}
