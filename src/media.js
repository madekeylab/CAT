// 결과물을 발행용 이미지(JPEG 1080x1350, 4:5)로 렌더링한다.
// Instagram 은 공개 URL 의 JPEG 만 받으므로 카드뉴스·이미지·텍스트 형식 모두 이미지 카드를 만든다.
// 서버에 한글 글꼴이 있어야 한다 (예: apt-get install fonts-noto-cjk).
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

export const W = 1080;
export const H = 1350;
const FONT = "Noto Sans KR, Noto Sans CJK KR, Apple SD Gothic Neo, Malgun Gothic, WenQuanYi Zen Hei, sans-serif";
const THEMES = {
  cover: ["#e8553a", "#b8361f"],
  body: ["#2b2724", "#4a3a33"],
  cta: ["#23413a", "#1a2e2a"],
};

const xml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);

// 대략적인 글자 폭(글꼴 크기 대비): 한글·전각 1.0, 그 외 0.56
function charWidth(ch) {
  return /[ᄀ-ᇿ　-鿿가-힯＀-￯]/.test(ch) ? 1 : 0.56;
}

// 주어진 폭에 맞게 줄바꿈. 공백 단위로 나누고, 너무 긴 단어는 글자 단위로 자른다.
export function wrap(text, fontSize, maxWidth, maxLines) {
  const limit = maxWidth / fontSize;
  const lines = [];
  for (const para of String(text ?? "").split(/\n+/)) {
    let line = "";
    let width = 0;
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const ww = [...word].reduce((s, c) => s + charWidth(c), 0);
      const sep = line ? 0.3 : 0;
      if (width + sep + ww <= limit) {
        line += (line ? " " : "") + word;
        width += sep + ww;
        continue;
      }
      if (line) lines.push(line);
      line = "";
      width = 0;
      for (const ch of word) {
        const cw = charWidth(ch);
        if (width + cw > limit) {
          lines.push(line);
          line = "";
          width = 0;
        }
        line += ch;
        width += cw;
      }
    }
    if (line) lines.push(line);
  }
  if (lines.length > maxLines) {
    const cut = lines.slice(0, maxLines);
    cut[maxLines - 1] = cut[maxLines - 1].replace(/.{0,1}$/, "") + "…";
    return cut;
  }
  return lines;
}

export function cardSvg({ kind = "body", heading = "", text = "", index = 1, total = 1, brand = "" }) {
  const [c1, c2] = THEMES[kind] || THEMES.body;
  const pad = 96;
  const headSize = kind === "cover" ? 84 : 64;
  const textSize = 40;
  const headLines = wrap(heading, headSize, W - pad * 2, kind === "cover" ? 5 : 4);
  const textLines = wrap(text, textSize, W - pad * 2, kind === "cover" ? 4 : 9);
  const headH = headLines.length * headSize * 1.3;
  const textH = textLines.length * textSize * 1.55;
  const blockH = headH + (textLines.length ? 48 + textH : 0);
  // 표지는 세로 가운데, 나머지는 아래쪽 정렬
  let y = kind === "cover" ? (H - blockH) / 2 : H - pad - 60 - blockH;
  const out = [];
  for (const l of headLines) {
    y += headSize * 1.3;
    out.push(`<text x="${pad}" y="${y}" font-size="${headSize}" font-weight="700" fill="#fff">${xml(l)}</text>`);
  }
  if (textLines.length) y += 48;
  for (const l of textLines) {
    y += textSize * 1.55;
    out.push(`<text x="${pad}" y="${y}" font-size="${textSize}" fill="#fff" fill-opacity="0.9">${xml(l)}</text>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" font-family="${FONT}">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs>
  <rect width="${W}" height="${H}" fill="url(#g)"/>
  ${total > 1 ? `<text x="${pad}" y="${pad + 20}" font-size="30" font-weight="700" fill="#fff" fill-opacity="0.7" letter-spacing="3">${index} / ${total}</text>` : ""}
  ${out.join("\n  ")}
  ${brand ? `<text x="${W - pad}" y="${H - pad + 20}" font-size="28" font-weight="700" fill="#fff" fill-opacity="0.65" text-anchor="end">${xml(brand)}</text>` : ""}
</svg>`;
}

// 결과물 → 카드 목록
export function cardsFor(result, brand = "") {
  if (result.format?.type === "carousel" && result.slides?.length) {
    const n = result.slides.length;
    return result.slides.map((s, i) => ({
      kind: i === 0 ? "cover" : i === n - 1 ? "cta" : "body",
      heading: s.heading,
      text: s.text,
      index: i + 1,
      total: n,
      brand,
    }));
  }
  const firstLine = String(result.caption || result.body || "").split("\n").find((l) => l.trim()) || "";
  return [{ kind: "cover", heading: result.title, text: firstLine, index: 1, total: 1, brand }];
}

export class MediaStore {
  constructor(dir) {
    this.dir = dir;
  }

  file(resultId, i) {
    if (!/^res_[0-9a-f]+$/.test(resultId) || !Number.isInteger(i) || i < 0 || i > 20) return null;
    return path.join(this.dir, resultId, `${i}.jpg`);
  }

  // 렌더링해서 저장하고 파일 이름 목록을 돌려준다(이미 있으면 다시 만들지 않음)
  async render(result, brand = "") {
    const cards = cardsFor(result, brand);
    fs.mkdirSync(path.join(this.dir, result.id), { recursive: true });
    const names = [];
    for (let i = 0; i < cards.length; i++) {
      const f = this.file(result.id, i);
      if (!fs.existsSync(f)) {
        await sharp(Buffer.from(cardSvg(cards[i]))).jpeg({ quality: 90, mozjpeg: true }).toFile(f);
      }
      names.push(`${i}.jpg`);
    }
    return names;
  }

  // 수정된 결과물은 이미지를 다시 그리도록 캐시를 지운다
  invalidate(resultId) {
    const d = path.join(this.dir, resultId);
    if (/^res_[0-9a-f]+$/.test(resultId)) fs.rmSync(d, { recursive: true, force: true });
  }
}
