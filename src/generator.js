// 리서치(소재 찾기)와 제작(콘텐츠 생성).
// ANTHROPIC_API_KEY 등 Anthropic 자격 증명이 있으면 Claude 를 쓰고,
// 없으면(또는 CAT_DEMO=1 이면) 템플릿 기반 데모 생성기를 쓴다.
import Anthropic from "@anthropic-ai/sdk";

export const MODEL = process.env.CAT_MODEL || "claude-opus-5-5";
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

export function useClaude() {
  if (process.env.CAT_DEMO === "1") return false;
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}

let client = null;
function getClient() {
  if (!client) client = new Anthropic();
  return client;
}

export const FORMAT_LABELS = { text: "텍스트 글", image: "이미지", carousel: "카드뉴스", video: "영상" };

// ---------- 리서치 ----------

function htmlToText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

async function fetchUrlText(url) {
  const u = new URL(url);
  if (!/^https?:$/.test(u.protocol)) throw new Error("http(s) 주소만 사용할 수 있어요.");
  const res = await fetch(u, {
    headers: { "user-agent": "CAT-ContentBot/0.1", accept: "text/html,text/plain" },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`사이트를 불러오지 못했어요 (HTTP ${res.status}).`);
  const body = await res.text();
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(body)?.[1]?.trim() || u.hostname;
  return { title, text: htmlToText(body).slice(0, 20000) };
}

async function webSearchClaude(keyword, request) {
  const messages = [
    {
      role: "user",
      content:
        `SNS 콘텐츠 소재를 찾고 있어요. 검색 키워드: "${keyword}"\n` +
        `콘텐츠 요청: ${request}\n\n` +
        "웹을 검색해서 최근이고 사실 확인이 된 소재 3~5개를 한국어로 정리해 주세요. " +
        "각 항목에 핵심 사실과 출처 URL을 적어 주세요.",
    },
  ];
  const sources = new Set();
  let text = "";
  for (let i = 0; i < 4; i++) {
    const res = await getClient().beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: [FALLBACK_BETA],
      fallbacks: "default",
      output_config: { effort: "low" },
      tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 5 }],
      messages,
    });
    if (res.stop_reason === "refusal") throw new Error("요청이 거절되어 소재를 찾지 못했어요.");
    for (const block of res.content) {
      if (block.type === "text") text += block.text;
      if (block.type === "web_search_tool_result" && Array.isArray(block.content)) {
        for (const r of block.content) if (r.url) sources.add(r.url);
      }
    }
    if (res.stop_reason !== "pause_turn") break;
    messages.push({ role: "assistant", content: res.content });
  }
  return { text: text.trim(), sources: [...sources].slice(0, 10) };
}

// 소재 출처별로 "재료"를 모은다. 반환: { summary, material, sources[] }
export async function research(automation, ctx = {}) {
  const { source = { type: "ai" }, request = "" } = automation;
  switch (source.type) {
    case "url": {
      const page = await fetchUrlText(source.value);
      return {
        summary: `사이트에서 소재 확인: ${page.title}`,
        material: `출처 페이지 제목: ${page.title}\n본문:\n${page.text}`,
        sources: [source.value],
      };
    }
    case "keyword": {
      if (!useClaude()) {
        return {
          summary: `웹 검색: ${source.value} (데모 모드 — 실제 검색 없이 진행)`,
          material: `키워드 "${source.value}"에 대한 일반 지식으로 작성`,
          sources: [],
        };
      }
      const r = await webSearchClaude(source.value, request);
      return { summary: `웹 검색: ${source.value} · 출처 ${r.sources.length}개`, material: r.text, sources: r.sources };
    }
    case "assets": {
      const assets = ctx.assets || [];
      if (!assets.length) throw new Error("내 에셋이 비어 있어요. 설정 > 내 에셋에서 소재를 추가해 주세요.");
      // 실행할 때마다 순서대로 돌아가며 사용
      const asset = assets[(ctx.runIndex || 0) % assets.length];
      return { summary: `내 에셋에서: ${asset.title}`, material: `${asset.title}\n${asset.body}`, sources: [] };
    }
    default:
      return { summary: "AI 창작 (외부 소재 없음)", material: "", sources: [] };
  }
}

// ---------- 제작 ----------

const CONTENT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["title", "caption", "hashtags", "body", "slides", "scenes", "imagePrompt"],
  properties: {
    title: { type: "string", description: "콘텐츠 제목 (40자 이내)" },
    caption: { type: "string", description: "SNS 게시물 캡션" },
    hashtags: { type: "array", items: { type: "string" }, description: "# 없이 해시태그 5~10개" },
    body: { type: "string", description: "텍스트 글 형식일 때 본문. 다른 형식이면 빈 문자열" },
    slides: {
      type: "array",
      description: "카드뉴스 형식일 때 장별 내용. 다른 형식이면 빈 배열",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["heading", "text"],
        properties: { heading: { type: "string" }, text: { type: "string" } },
      },
    },
    scenes: {
      type: "array",
      description: "영상 형식일 때 장면별 스토리보드. 다른 형식이면 빈 배열",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["visual", "narration", "seconds"],
        properties: {
          visual: { type: "string" },
          narration: { type: "string" },
          seconds: { type: "integer" },
        },
      },
    },
    imagePrompt: { type: "string", description: "이미지 형식일 때 이미지 생성 프롬프트(영문). 다른 형식이면 빈 문자열" },
  },
};

function formatInstruction(format) {
  switch (format.type) {
    case "carousel":
      return `카드뉴스 ${format.slides}장. 1장은 시선을 끄는 표지, 마지막 장은 행동 유도(CTA). 각 장 text는 2~3문장 이내.`;
    case "video":
      return "30~45초 분량의 세로형 숏폼 영상 스토리보드. 장면 5~8개, 첫 3초에 강한 훅.";
    case "image":
      return "단일 이미지 게시물. imagePrompt에 이미지 생성용 영문 프롬프트를 쓰고, 캡션은 이미지와 어울리게.";
    default:
      return "텍스트 게시물(스레드·블로그용). body에 600~1200자 본문.";
  }
}

const SYSTEM_PROMPT =
  "당신은 한국어 SNS 콘텐츠 마케터입니다. 브랜드의 요청과 제공된 소재를 바탕으로 " +
  "바로 발행할 수 있는 게시물을 만듭니다. 소재에 없는 수치나 사실을 지어내지 말고, " +
  "자연스러운 한국어로 쓰세요. 요청된 형식에 해당하지 않는 필드는 빈 값으로 둡니다.";

async function generateClaude(automation, found, ctx) {
  const userText =
    `## 콘텐츠 요청\n${automation.request}\n\n` +
    (ctx.extraRequest ? `## 이번 회차 추가 요청\n${ctx.extraRequest}\n\n` : "") +
    `## 형식\n${FORMAT_LABELS[automation.format.type]} — ${formatInstruction(automation.format)}\n\n` +
    `## 발행 채널\n${(ctx.channels || []).map((a) => `${a.platform} @${a.handle}`).join(", ") || "지정 없음"}\n\n` +
    (found.material ? `## 소재\n${found.material}\n\n` : "## 소재\n외부 소재 없이 요청에 맞게 창작하세요.\n\n") +
    (ctx.recentTitles?.length ? `## 최근에 만든 제목 (반복 금지)\n${ctx.recentTitles.join("\n")}\n` : "");

  const res = await getClient().beta.messages.create({
    model: MODEL,
    max_tokens: 16000,
    betas: [FALLBACK_BETA],
    fallbacks: "default",
    system: SYSTEM_PROMPT,
    output_config: { effort: "medium", format: { type: "json_schema", schema: CONTENT_SCHEMA } },
    messages: [{ role: "user", content: userText }],
  });
  if (res.stop_reason === "refusal") throw new Error("요청이 거절되어 콘텐츠를 만들지 못했어요.");
  if (res.stop_reason === "max_tokens") throw new Error("응답이 너무 길어 중간에 끊겼어요.");
  const textBlock = res.content.find((b) => b.type === "text");
  if (!textBlock) throw new Error("모델 응답에 콘텐츠가 없어요.");
  return JSON.parse(textBlock.text);
}

// 데모 생성기: API 없이도 화면 흐름을 끝까지 확인할 수 있도록 결정적인 결과를 만든다.
function generateDemo(automation, found, ctx) {
  const topic = automation.source?.value || automation.name || "오늘의 소식";
  const n = (ctx.runIndex || 0) + 1;
  const title = `${automation.name || "콘텐츠"} #${n} — ${String(topic).slice(0, 24)}`;
  const base = {
    title,
    caption: `${automation.request.slice(0, 120)}\n\n오늘 준비한 이야기를 확인해 보세요. 👇`,
    hashtags: ["CAT", "콘텐츠자동화", "SNS마케팅", String(topic).replace(/\s+/g, "").slice(0, 15)].filter(Boolean),
    body: "",
    slides: [],
    scenes: [],
    imagePrompt: "",
  };
  const fmt = automation.format;
  if (fmt.type === "carousel") {
    base.slides = Array.from({ length: fmt.slides }, (_, i) => {
      if (i === 0) return { heading: title, text: "지금 꼭 알아야 할 포인트를 정리했어요." };
      if (i === fmt.slides - 1) return { heading: "더 알고 싶다면", text: "저장하고 팔로우해 두세요. 다음 소식도 바로 알려드릴게요." };
      return { heading: `포인트 ${i}`, text: `${topic}에 관한 핵심 내용 ${i}. (데모 모드 예시 문장)` };
    });
  } else if (fmt.type === "video") {
    base.scenes = [
      { visual: "강한 훅 자막과 클로즈업", narration: `${topic}, 이거 모르면 손해예요.`, seconds: 3 },
      { visual: "핵심 장면 1", narration: "첫 번째 포인트를 짧게 설명합니다.", seconds: 8 },
      { visual: "핵심 장면 2", narration: "두 번째 포인트로 이어갑니다.", seconds: 8 },
      { visual: "요약 자막", narration: "정리하면 이렇습니다.", seconds: 6 },
      { visual: "로고와 팔로우 버튼", narration: "더 많은 소식은 팔로우!", seconds: 4 },
    ];
  } else if (fmt.type === "image") {
    base.imagePrompt = `Clean flat illustration about "${topic}", soft pastel background, bold Korean headline space, social media post, 1:1`;
  } else {
    base.body = `${title}\n\n${automation.request}\n\n${found.material ? "소재 요약: " + found.material.slice(0, 300) + "\n\n" : ""}(데모 모드에서 만든 예시 본문입니다. ANTHROPIC_API_KEY를 설정하면 Claude가 실제 글을 씁니다.)`;
  }
  return base;
}

export async function generate(automation, found, ctx = {}) {
  const out = useClaude() ? await generateClaude(automation, found, ctx) : generateDemo(automation, found, ctx);
  out.hashtags = (out.hashtags || []).map((h) => String(h).replace(/^#/, "")).filter(Boolean);
  if (automation.format.type === "carousel") out.slides = (out.slides || []).slice(0, automation.format.slides);
  return out;
}
