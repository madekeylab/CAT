// 엔진이 쓰는 실제 발행 채널: 계정 모드에 따라 실제 발행 / 수동 도우미 / 모의 발행을 고른다.
import { createPublishers, LIVE_PLATFORMS, MANUAL_PLATFORMS, PublishError } from "./publishers.js";
import { open, seal } from "./secrets.js";
import { publicBaseUrl, refreshToken } from "./oauth.js";

const DAY = 24 * 60 * 60 * 1000;

export function createChannel({ media, fetchImpl = fetch, sleep, timing, baseUrl = publicBaseUrl, brand = "CAT" } = {}) {
  const publishers = createPublishers({ fetchImpl, sleep, timing });

  function mediaFor(result, { requirePublic }) {
    return {
      async urls() {
        const base = baseUrl();
        if (!base || !/^https:\/\//.test(base)) {
          if (requirePublic) {
            throw new PublishError("이미지를 플랫폼이 가져갈 수 있게 PUBLIC_BASE_URL(https 공개 주소)을 설정해 주세요.");
          }
          return []; // 블로그는 이미지 없이 글만 올린다
        }
        const names = await media.render(result, brand);
        return names.map((n) => `${base}/media/${result.id}/${n}`);
      },
    };
  }

  return {
    async publish(account, result) {
      if (MANUAL_PLATFORMS.includes(account.platform)) {
        return publishers[account.platform].publish({ account, result, media: mediaFor(result, { requirePublic: false }) });
      }
      if (account.mode !== "live" || !LIVE_PLATFORMS.includes(account.platform)) return { simulated: true };
      if (account.status === "reauth") throw new PublishError("계정 인증이 만료됐어요. 설정에서 다시 연결해 주세요.", { reauth: true });
      const secret = open(account.secret);
      return publishers[account.platform].publish({
        account,
        secret,
        result,
        media: mediaFor(result, { requirePublic: account.platform !== "wordpress" }),
      });
    },

    // 만료 20일 이내이고 마지막 갱신 후 24시간이 지난 Instagram·Threads 장기 토큰을 갱신한다.
    async refreshTokens(accounts, now = new Date()) {
      for (const a of accounts) {
        if (a.mode !== "live" || !["instagram", "threads"].includes(a.platform) || a.status === "reauth") continue;
        const expires = new Date(a.tokenExpiresAt).getTime();
        const refreshed = new Date(a.tokenRefreshedAt || a.connectedAt).getTime();
        if (expires - now.getTime() > 20 * DAY || now.getTime() - refreshed < DAY) continue;
        try {
          const secret = open(a.secret);
          const t = await refreshToken(a.platform, secret.accessToken, fetchImpl);
          a.secret = seal({ ...secret, accessToken: t.accessToken });
          a.tokenExpiresAt = t.expiresAt;
          a.tokenRefreshedAt = now.toISOString();
        } catch (e) {
          a.lastRefreshError = e.message;
          if (expires <= now.getTime()) a.status = "reauth";
        }
      }
    },

    invalidate(resultId) {
      media.invalidate(resultId);
    },
  };
}
