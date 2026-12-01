// Instagram(Business Login for Instagram)·Threads OAuth: 인증 URL → code 교환 → 장기 토큰(60일) → 프로필 조회.
// 장기 토큰은 발급 24시간 뒤부터 갱신할 수 있고, 갱신하면 다시 60일 유효하다.
import crypto from "node:crypto";
import { IG_HOST, IG_VERSION, THREADS_HOST, THREADS_VERSION } from "./publishers.js";

export const OAUTH = {
  instagram: {
    label: "Instagram",
    appIdEnv: "INSTAGRAM_APP_ID",
    secretEnv: "INSTAGRAM_APP_SECRET",
    authorizeUrl: "https://www.instagram.com/oauth/authorize",
    scope: "instagram_business_basic,instagram_business_content_publish",
    tokenUrl: "https://api.instagram.com/oauth/access_token",
    longLived: { url: `${IG_HOST}/access_token`, grant: "ig_exchange_token" },
    refresh: { url: `${IG_HOST}/refresh_access_token`, grant: "ig_refresh_token" },
    me: { url: `${IG_HOST}/${IG_VERSION}/me`, fields: "user_id,username", idField: "user_id" },
  },
  threads: {
    label: "Threads",
    appIdEnv: "THREADS_APP_ID",
    secretEnv: "THREADS_APP_SECRET",
    authorizeUrl: "https://threads.com/oauth/authorize",
    scope: "threads_basic,threads_content_publish",
    tokenUrl: `${THREADS_HOST}/oauth/access_token`,
    longLived: { url: `${THREADS_HOST}/access_token`, grant: "th_exchange_token" },
    refresh: { url: `${THREADS_HOST}/refresh_access_token`, grant: "th_refresh_token" },
    me: { url: `${THREADS_HOST}/${THREADS_VERSION}/me`, fields: "id,username", idField: "id" },
  },
};

export function publicBaseUrl() {
  // Render 는 서비스 공개 주소를 RENDER_EXTERNAL_URL 로 넣어 준다
  const raw = process.env.PUBLIC_BASE_URL || process.env.RENDER_EXTERNAL_URL;
  if (!raw) return null;
  return raw.replace(/\/+$/, "");
}

export function oauthConfigured(platform) {
  const c = OAUTH[platform];
  return Boolean(c && process.env[c.appIdEnv] && process.env[c.secretEnv] && publicBaseUrl());
}

export function redirectUri(platform) {
  return `${publicBaseUrl()}/oauth/${platform}/callback`;
}

// CSRF 방지용 state (10분 유효, 1회용)
export class StateStore {
  constructor() {
    this.map = new Map();
  }
  issue(platform) {
    const s = crypto.randomBytes(16).toString("hex");
    this.map.set(s, { platform, exp: Date.now() + 10 * 60 * 1000 });
    return s;
  }
  consume(s, platform) {
    const v = this.map.get(s);
    this.map.delete(s);
    for (const [k, x] of this.map) if (x.exp < Date.now()) this.map.delete(k);
    return Boolean(v && v.platform === platform && v.exp >= Date.now());
  }
}

export function authorizeUrl(platform, state) {
  const c = OAUTH[platform];
  const u = new URL(c.authorizeUrl);
  u.searchParams.set("client_id", process.env[c.appIdEnv]);
  u.searchParams.set("redirect_uri", redirectUri(platform));
  u.searchParams.set("scope", c.scope);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("state", state);
  return u.toString();
}

async function json(res, what) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error || data.error_message) {
    const msg = data.error?.message || data.error_message || data.error_description || `HTTP ${res.status}`;
    throw new Error(`${what} 실패: ${msg}`);
  }
  return data;
}

// code → 장기 토큰 + 프로필
export async function exchangeCode(platform, code, fetchImpl = fetch) {
  const c = OAUTH[platform];
  const body = new URLSearchParams({
    client_id: process.env[c.appIdEnv],
    client_secret: process.env[c.secretEnv],
    grant_type: "authorization_code",
    redirect_uri: redirectUri(platform),
    code: String(code).replace(/#_$/, ""),
  });
  const short = await json(await fetchImpl(c.tokenUrl, { method: "POST", body }), "토큰 발급");
  // Instagram 은 { data: [ { access_token, user_id } ] } 형태로 줄 수 있다
  const shortToken = short.access_token || short.data?.[0]?.access_token;
  if (!shortToken) throw new Error("토큰 발급 실패: 응답에 access_token 이 없어요.");

  const ll = new URL(c.longLived.url);
  ll.searchParams.set("grant_type", c.longLived.grant);
  ll.searchParams.set("client_secret", process.env[c.secretEnv]);
  ll.searchParams.set("access_token", shortToken);
  const long = await json(await fetchImpl(ll), "장기 토큰 교환");

  const me = new URL(c.me.url);
  me.searchParams.set("fields", c.me.fields);
  me.searchParams.set("access_token", long.access_token);
  const profile = await json(await fetchImpl(me), "프로필 조회");

  return {
    accessToken: long.access_token,
    expiresAt: new Date(Date.now() + (Number(long.expires_in) || 60 * 86400) * 1000).toISOString(),
    externalId: String(profile[c.me.idField] || profile.id || short.user_id || short.data?.[0]?.user_id),
    username: profile.username || "",
  };
}

export async function refreshToken(platform, accessToken, fetchImpl = fetch) {
  const c = OAUTH[platform];
  const u = new URL(c.refresh.url);
  u.searchParams.set("grant_type", c.refresh.grant);
  u.searchParams.set("access_token", accessToken);
  const data = await json(await fetchImpl(u), "토큰 갱신");
  return {
    accessToken: data.access_token,
    expiresAt: new Date(Date.now() + (Number(data.expires_in) || 60 * 86400) * 1000).toISOString(),
  };
}
