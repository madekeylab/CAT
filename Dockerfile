# CAT 콘텐츠 자동화 — 운영용 이미지
FROM node:22-bookworm-slim

# 카드 이미지(SVG → JPEG)에 한글을 그리기 위한 글꼴
RUN apt-get update \
 && apt-get install -y --no-install-recommends fonts-noto-cjk fontconfig \
 && rm -rf /var/lib/apt/lists/* \
 && fc-cache -f

WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY src ./src
COPY public ./public

# 데이터(JSON DB, 카드 이미지)는 디스크에 둔다
ENV DATA_DIR=/data
ENV PORT=3000
EXPOSE 3000
CMD ["node", "src/server.js"]
