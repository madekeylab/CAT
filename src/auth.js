// 관리자 비밀번호 로그인. 비밀번호는 CAT_ADMIN_PASSWORD, 세션은 HMAC 서명 쿠키(30일).
import crypto from "node:crypto";

export const COOKIE = "cat_session";
const MAX_AGE_S = 30 * 24 * 60 * 60;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILS = 10; // IP 당 15분에 10회 실패하면 잠시 막는다

export function authMode() {
  if (process.env.CAT_ADMIN_PASSWORD) return "password";
  // 운영 환경에서 비밀번호가 없으면 열지 않는다(로컬 개발에서만 열린 상태 허용)
  return process.env.NODE_ENV === "production" ? "locked" : "open";
}

function signingKey() {
  // 비밀번호가 바뀌면 기존 세션이 모두 무효가 되도록 비밀번호도 키에 섞는다
  return crypto.createHash("sha256").update(`cat-session|${process.env.CAT_SECRET_KEY || ""}|${process.env.CAT_ADMIN_PASSWORD || ""}`).digest();
}

function sign(payload) {
  return crypto.createHmac("sha256", signingKey()).update(payload).digest("base64url");
}

export function issueToken(now = Date.now()) {
  const payload = `v1.${Math.floor(now / 1000) + MAX_AGE_S}.${crypto.randomBytes(8).toString("hex")}`;
  return `${payload}.${sign(payload)}`;
}

export function verifyToken(token, now = Date.now()) {
  const parts = String(token || "").split(".");
  if (parts.length !== 4 || parts[0] !== "v1") return false;
  const payload = parts.slice(0, 3).join(".");
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(parts[3]);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return false;
  return Number(parts[1]) * 1000 > now;
}

export function passwordMatches(input) {
  const a = crypto.createHash("sha256").update(String(input ?? "")).digest();
  const b = crypto.createHash("sha256").update(process.env.CAT_ADMIN_PASSWORD || "").digest();
  return Boolean(process.env.CAT_ADMIN_PASSWORD) && crypto.timingSafeEqual(a, b);
}

export function readCookie(req, name = COOKIE) {
  for (const part of String(req.headers.cookie || "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

export function sessionCookie(token, secure) {
  const attrs = [`${COOKIE}=${token}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${token ? MAX_AGE_S : 0}`];
  if (secure) attrs.push("Secure");
  return attrs.join("; ");
}

export function isAuthenticated(req) {
  const mode = authMode();
  if (mode === "open") return true;
  if (mode === "locked") return false;
  return verifyToken(readCookie(req));
}

// 로그인 시도 제한
export class LoginLimiter {
  constructor() {
    this.fails = new Map();
  }
  blocked(ip, now = Date.now()) {
    const list = (this.fails.get(ip) || []).filter((t) => now - t < WINDOW_MS);
    this.fails.set(ip, list);
    return list.length >= MAX_FAILS;
  }
  fail(ip, now = Date.now()) {
    this.fails.set(ip, [...(this.fails.get(ip) || []), now]);
  }
  reset(ip) {
    this.fails.delete(ip);
  }
}
