// CAT 프론트엔드 (빌드 없는 바닐라 JS)
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const SOURCE = {
  ai: { label: "AI 창작", hint: "외부 소재 없이 요청에 맞춰 새로 써요." },
  keyword: { label: "웹 검색", hint: "키워드로 최신 소식을 찾아 소재로 써요." },
  url: { label: "사이트", hint: "지정한 페이지 내용을 읽고 소재로 써요." },
  assets: { label: "내 에셋", hint: "설정에 저장한 메모·자료를 돌아가며 써요." },
};
const FORMAT = {
  carousel: { label: "카드뉴스", hint: "여러 장 슬라이드" },
  text: { label: "텍스트 글", hint: "스레드·블로그용 글" },
  image: { label: "이미지", hint: "한 장 이미지 + 캡션" },
  video: { label: "영상", hint: "숏폼 스토리보드·대본" },
};
const DELIVERY = {
  scheduled: { label: "예약함에 넣기", hint: "2시간 뒤 발행 예정으로 대기. 그 전에 고치거나 취소할 수 있어요." },
  auto_publish: { label: "자동 발행", hint: "검수 없이 바로 선택한 채널에 올려요." },
  email: { label: "메일로 받기", hint: "만든 콘텐츠를 메일로만 받아요." },
};
const PLATFORM_LABEL = { instagram: "Instagram", threads: "Threads", wordpress: "WordPress", naver_blog: "네이버 블로그", x: "X", facebook: "Facebook", youtube: "YouTube", tiktok: "TikTok", linkedin: "LinkedIn", blog: "블로그" };
const MODE_LABEL = { live: ["실제 연결", "active"], manual: ["수동 발행", "accent"], demo: ["테스트", ""] };
const CH_STATUS = { published: ["발행됨", "active"], simulated: ["모의 발행", ""], manual: ["붙여넣기 대기", "accent"], failed: ["실패", "bad"] };
const DAYS = ["일", "월", "화", "수", "목", "금", "토"];
const PRESET_TIMES = ["10:00", "12:00", "18:00", "21:00"];
const STEP_LABEL = { research: "리서치", generate: "제작", deliver: "전달" };
const DELIVERY_STATUS = {
  draft: ["초안", ""],
  queued: ["예약됨", "accent"],
  published: ["발행됨", "active"],
  emailed: ["메일 전송", "active"],
  publishing: ["발행 중", "accent"],
  partial: ["일부 실패", "paused"],
  failed: ["발행 실패", "bad"],
  canceled: ["취소됨", "bad"],
};

let STATE = null;
let AUTOS = [];
let openRuns = new Set();

// ---------- API ----------
async function api(path, opts = {}) {
  const method = opts.method || "GET";
  const res = await fetch(path, {
    method,
    headers: method === "GET" ? {} : { "content-type": "application/json" },
    body: method === "GET" ? undefined : JSON.stringify(opts.body || {}),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.needLogin) {
    showLogin(data.error);
    throw new Error(data.error);
  }
  if (!res.ok) throw new Error(data.error || `요청 실패 (${res.status})`);
  return data;
}

// ---------- 로그인 ----------
let loginShown = false;
function showLogin(message = "") {
  if (loginShown) return;
  loginShown = true;
  if ($("#editor").open) $("#editor").close();
  document.body.classList.add("logged-out");
  const box = document.createElement("div");
  box.className = "login";
  box.innerHTML = `<form class="card login-card" id="login-form">
    <div class="brand"><span class="brand-mark" aria-hidden="true">🐾</span> CAT</div>
    <h1>관리자 로그인</h1>
    <p class="hint">${esc(message && message !== "로그인이 필요해요." ? message : "콘텐츠 자동화를 관리하려면 비밀번호를 입력하세요.")}</p>
    <div class="field"><label for="login-pw">비밀번호</label><input type="password" id="login-pw" autocomplete="current-password" required /></div>
    <button class="btn primary lg">로그인</button>
    <p class="notice bad" id="login-err" hidden></p>
  </form>`;
  document.body.appendChild(box);
  $("#login-pw").focus();
  $("#login-form").onsubmit = async (e) => {
    e.preventDefault();
    const res = await fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: $("#login-pw").value }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      $("#login-err").hidden = false;
      $("#login-err").textContent = data.error || "로그인하지 못했어요.";
      return;
    }
    box.remove();
    loginShown = false;
    document.body.classList.remove("logged-out");
    route();
  };
}

async function logout() {
  await fetch("/api/logout", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  location.hash = "#/";
  showLogin();
}

function toast(msg, bad = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.className = `toast show${bad ? " bad" : ""}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.className = "toast"), 3200);
}

function confirmDialog({ title, body, ok = "확인", danger = false }) {
  const d = $("#confirm");
  d.innerHTML = `<h3>${esc(title)}</h3><p>${body}</p><div class="actions">
    <button class="btn" value="cancel">취소</button>
    <button class="btn ${danger ? "danger" : "primary"}" value="ok">${esc(ok)}</button></div>`;
  return new Promise((resolve) => {
    d.querySelectorAll("button").forEach((b) => (b.onclick = () => { d.close(); resolve(b.value === "ok"); }));
    d.onclose = () => resolve(false);
    d.showModal();
  });
}

// ---------- 시간 표시 ----------
function fmtDate(iso) {
  if (!iso) return "–";
  return new Date(iso).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit" });
}
function fromNow(iso) {
  if (!iso) return "";
  const diff = new Date(iso) - Date.now();
  const abs = Math.abs(diff);
  const m = Math.round(abs / 60000);
  const text = m < 1 ? "곧" : m < 60 ? `${m}분` : m < 60 * 24 ? `${Math.floor(m / 60)}시간 ${m % 60}분` : `${Math.floor(m / 1440)}일 ${Math.floor((m % 1440) / 60)}시간`;
  if (m < 1) return diff > 0 ? "곧" : "방금";
  return diff > 0 ? `${text} 후` : `${text} 전`;
}

// ---------- 공통 렌더 ----------
async function refreshState() {
  STATE = await api("/api/state");
  $("#credits").textContent = STATE.workspace.credits.toLocaleString();
  $("#engine-badge").innerHTML = STATE.engine.mode === "claude" ? `생성 엔진 <b>Claude</b>` : `생성 엔진 <b>데모 모드</b>`;
}
async function refreshQueueCount() {
  const q = await api("/api/results?status=queued");
  const pill = $("#queue-count");
  pill.hidden = !q.length;
  pill.textContent = q.length;
}

function summaryLine(a) {
  const src = a.source.type === "keyword" ? `웹 검색: ${a.source.value}` : a.source.type === "url" ? `사이트에서 ${safeHost(a.source.value)}` : SOURCE[a.source.type].label;
  const fmt = a.format.type === "carousel" ? `카드뉴스 ${a.format.slides}장` : FORMAT[a.format.type].label;
  const dest = a.delivery.mode === "email" ? `메일로 받기` : `${DELIVERY[a.delivery.mode].label} · ${a.accountIds.length}개 채널`;
  return [a.scheduleText, src, fmt, dest];
}
function safeHost(u) { try { return new URL(u).hostname; } catch { return u; } }

function statusBadge(a) {
  if (a.running || a.sample?.status === "running") return `<span class="badge accent"><span class="spin"></span>만드는 중</span>`;
  if (a.status === "active") return `<span class="badge active"><span class="dot"></span>활성</span>`;
  if (a.status === "paused") return `<span class="badge paused">일시중지</span>`;
  return `<span class="badge">샘플 확인 전</span>`;
}

function lastRunText(a) {
  const r = a.lastRun;
  if (!r) return `<span class="muted">아직 실행 기록 없음</span>`;
  if (r.status === "succeeded") return `<span>✅ 최근 콘텐츠 생성 완료 · ${fromNow(r.at)}</span>`;
  if (r.status === "skipped") return `<span style="color:var(--warn)">⏭ 건너뜀 (${esc(r.error)}) · ${fromNow(r.at)}</span>`;
  return `<span style="color:var(--bad)">⚠️ 최근 콘텐츠 생성 실패 · ${fromNow(r.at)}</span>`;
}

// ---------- 페이지: 콘텐츠 자동화 ----------
async function renderAutomations() {
  AUTOS = await api("/api/automations");
  const view = $("#view");
  const limit = STATE.workspace.plan.activeLimit;
  const active = AUTOS.filter((a) => a.status === "active").length;
  const paused = AUTOS.filter((a) => a.status === "paused").length;
  const head = `
    <div class="page-head">
      <div>
        <h1>콘텐츠 자동화</h1>
        <p>원하는 콘텐츠와 일정을 정해두면, CAT가 매일 소재를 찾고 콘텐츠를 만들어 예약 발행하거나 메일로 보내드려요.</p>
      </div>
      <button class="btn primary lg" id="new-auto" ${active >= limit ? 'title="활성 한도에 도달했어도 만들 수는 있어요. 시작하려면 하나를 일시중지하세요."' : ""}>＋ 새 콘텐츠 자동화</button>
    </div>`;
  if (!AUTOS.length) {
    view.innerHTML = head + `
      <div class="card empty">
        <h2>아직 설정한 콘텐츠 자동화가 없어요</h2>
        <p>무엇을, 언제, 어디로 보낼지 한 번만 정해두세요. 샘플을 확인한 뒤에 시작돼요.</p>
        <div class="example">예: 매주 월요일, 우리 매장 신메뉴를 소개하는 카드뉴스를 만들어 메일로 보내줘</div><br/>
        <button class="btn primary" id="new-auto-2">새 콘텐츠 자동화 만들기</button>
      </div>`;
    $("#new-auto").onclick = $("#new-auto-2").onclick = () => openEditor();
    return;
  }
  const nextAll = AUTOS.filter((a) => a.status === "active" && a.nextRunAt).sort((x, y) => x.nextRunAt.localeCompare(y.nextRunAt))[0];
  view.innerHTML = head + `
    <div class="stats">
      <div class="stat ${active >= limit ? "full" : ""}">활성 <b>${active} / ${limit}</b></div>
      <div class="stat">일시중지 <b>${paused}</b></div>
      <div class="stat">다음 생성 <b>${nextAll ? `${fromNow(nextAll.nextRunAt)} · ${esc(nextAll.name)}` : "없음"}</b></div>
    </div>
    ${active >= limit ? `<div class="notice warn" style="margin-bottom:14px">활성 콘텐츠 자동화 한도에 도달했어요. 하나를 일시중지하면 바로 새 자동화를 시작할 수 있어요. (일시중지는 한도에 포함되지 않아요)</div>` : ""}
    <div class="auto-list">${AUTOS.map(autoCard).join("")}</div>`;
  $("#new-auto").onclick = () => openEditor();
  bindAutoCards();
  for (const id of openRuns) loadRuns(id);
}

function autoCard(a) {
  const canToggle = a.sampleReady || a.status === "active";
  return `
  <article class="card auto" data-id="${a.id}">
    <div>
      <div class="auto-head"><h3>${esc(a.name)}</h3>${statusBadge(a)}${a.sampleOutdated ? `<span class="badge paused">설정 변경 · 새 샘플 필요</span>` : ""}</div>
      <div class="auto-meta">${summaryLine(a).map((s) => `<span>${esc(s)}</span>`).join("")}</div>
      <p class="auto-request">${esc(a.request)}</p>
      ${a.pausedReason && a.status === "paused" ? `<div class="notice warn" style="margin-top:10px">${esc(a.pausedReason)}</div>` : ""}
    </div>
    <div class="auto-side">
      <label class="switch" title="${canToggle ? "콘텐츠 자동화 사용" : "샘플을 확인하고 시작해야 켤 수 있어요"}">
        <input type="checkbox" data-act="toggle" ${a.status === "active" ? "checked" : ""} ${canToggle ? "" : "disabled"} aria-label="콘텐츠 자동화 사용" />
        <span class="track"></span>
      </label>
      <small class="hint">회차당 ${a.cost.perRun}크레딧</small>
    </div>
    <div class="auto-status">
      ${a.status === "active" && a.nextRunAt ? `<span>⏱ 다음 생성 <b>${fromNow(a.nextRunAt)}</b> <span class="muted">(${fmtDate(a.nextRunAt)})</span></span>` : ""}
      ${lastRunText(a)}
      <div class="auto-actions">
        ${a.status === "draft" || !a.sampleReady ? `<button class="btn sm primary" data-act="edit">샘플 확인하기</button>` : `<button class="btn sm" data-act="run" ${a.running ? "disabled" : ""}>지금 만들기</button>`}
        <a class="btn sm ghost" href="#/results?automation=${a.id}">결과 보기</a>
        <button class="btn sm ghost" data-act="runs">활동 기록</button>
        <button class="btn sm ghost" data-act="edit">설정 수정</button>
        <button class="btn sm ghost danger" data-act="delete">삭제</button>
      </div>
    </div>
    <div class="runs" data-runs hidden style="grid-column:1/-1"></div>
  </article>`;
}

function bindAutoCards() {
  document.querySelectorAll(".auto").forEach((card) => {
    const id = card.dataset.id;
    const a = AUTOS.find((x) => x.id === id);
    card.querySelectorAll("[data-act]").forEach((el) => {
      const act = el.dataset.act;
      if (act === "toggle") {
        el.onchange = async () => {
          if (el.checked) {
            el.checked = false;
            const ok = await confirmDialog({
              title: "이 콘텐츠 자동화를 시작할까요?",
              body: `${esc(a.scheduleText)}에 콘텐츠를 만들어요. 회차당 ${a.cost.perRun}크레딧 · 월 약 ${a.cost.perMonth.toLocaleString()}크레딧.<br/>크레딧이 부족하면 해당 실행은 건너뛰며, 반복되면 일시중지돼요.`,
              ok: "콘텐츠 자동화 시작",
            });
            if (!ok) return;
            try { await api(`/api/automations/${id}/activate`, { method: "POST" }); toast("콘텐츠 자동화를 시작했어요"); }
            catch (e) { toast(e.message, true); }
          } else {
            try { await api(`/api/automations/${id}/pause`, { method: "POST" }); toast("일시중지했어요"); }
            catch (e) { toast(e.message, true); }
          }
          route();
        };
      } else {
        el.onclick = async () => {
          if (act === "edit") return openEditor(id);
          if (act === "runs") {
            const box = card.querySelector("[data-runs]");
            if (box.hidden) { openRuns.add(id); loadRuns(id); } else { openRuns.delete(id); box.hidden = true; }
            return;
          }
          if (act === "run") {
            const ok = await confirmDialog({ title: "지금 콘텐츠를 만들까요?", body: `예약된 시간과 별개로 지금 실행하며 ${a.cost.perRun}크레딧이 사용됩니다.`, ok: "지금 만들기" });
            if (!ok) return;
            try { await api(`/api/automations/${id}/run`, { method: "POST", body: {} }); toast("콘텐츠 만들기를 시작했어요"); openRuns.add(id); }
            catch (e) { toast(e.message, true); }
            return route();
          }
          if (act === "delete") {
            const ok = await confirmDialog({ title: "이 콘텐츠 자동화를 삭제할까요?", body: "예약함에 대기 중인 결과물도 함께 지워져요. 이미 발행된 결과는 보관함에 남아요.", ok: "삭제", danger: true });
            if (!ok) return;
            await api(`/api/automations/${id}`, { method: "DELETE" });
            toast("삭제했어요");
            return route();
          }
        };
      }
    });
  });
}

async function loadRuns(id) {
  const card = document.querySelector(`.auto[data-id="${id}"]`);
  if (!card) return;
  const box = card.querySelector("[data-runs]");
  const { runs } = await api(`/api/automations/${id}`);
  box.hidden = false;
  box.innerHTML = runs.length ? runs.slice(0, 8).map(runView).join("") : `<p class="hint">아직 활동 기록이 없어요.</p>`;
}

function runView(r) {
  const kind = { sample: "샘플", manual: "지금 만들기", scheduled: "예약 실행" }[r.kind];
  const status = r.status === "succeeded" ? `<span class="badge active">완료</span>` : r.status === "running" ? `<span class="badge accent"><span class="spin"></span>진행 중</span>` : r.status === "skipped" ? `<span class="badge paused">건너뜀</span>` : `<span class="badge bad">실패</span>`;
  return `<div class="run">
    <div class="run-head"><span><b>${kind}</b> · ${fmtDate(r.startedAt)}${r.cost ? ` · ${r.cost}크레딧` : ""}</span>${status}</div>
    ${r.steps.length ? `<div class="steps">${r.steps.map((s) => `<div class="step ${s.status}"><b>${s.status === "running" ? '<span class="spin"></span>' : s.status === "done" ? "✓" : s.status === "failed" ? "✕" : "○"} ${STEP_LABEL[s.key]}</b><small>${esc(s.detail || (s.status === "pending" ? "대기" : ""))}</small></div>`).join("")}</div>` : `<small class="hint">${esc(r.error || "")}</small>`}
  </div>`;
}

// ---------- 편집기 (만들기 / 수정 / 샘플) ----------
let editor = null; // { id, data }

function defaultData() {
  return {
    name: "",
    description: "",
    request: "",
    source: { type: "ai", value: "" },
    format: { type: "carousel", slides: 5 },
    schedule: { days: [0, 1, 2, 3, 4, 5, 6], times: ["10:00"] },
    delivery: { mode: STATE.accounts.length ? "scheduled" : "email", email: "" },
    accountIds: STATE.accounts.map((a) => a.id).slice(0, 1),
  };
}

async function openEditor(id = null) {
  await refreshState();
  let data = defaultData();
  let detail = null;
  if (id) {
    detail = await api(`/api/automations/${id}`);
    const a = detail.automation;
    data = { name: a.name, description: a.description, request: a.request, source: a.source, format: a.format, schedule: a.schedule, delivery: a.delivery, accountIds: a.accountIds };
  }
  editor = { id, data, detail };
  const d = $("#editor");
  d.innerHTML = `<form class="editor-inner" id="editor-form" novalidate>
    <div class="editor-form">
      <div class="editor-top">
        <h2 id="editor-title">${id ? "설정 수정" : "새 콘텐츠 자동화"}</h2>
        <button type="button" class="btn ghost" id="editor-close" aria-label="닫기">✕</button>
      </div>

      <section class="section">
        <div class="section-title"><span class="num">1</span>무엇을 만들까요?</div>
        <div class="field">
          <label for="f-request">콘텐츠 요청</label>
          <textarea id="f-request" name="request" maxlength="2000" placeholder="예: 매주 월요일, 우리 매장 신메뉴를 소개하는 카드뉴스를 만들어줘. 20대 직장인이 타깃이고 말투는 친근하게.">${esc(data.request)}</textarea>
          <span class="hint">목적, 타깃, 말투, 꼭 넣을 내용을 적을수록 결과가 좋아져요.</span>
        </div>
        <div class="row">
          <div class="field"><label for="f-name">이름</label><input type="text" id="f-name" name="name" maxlength="60" value="${esc(data.name)}" placeholder="비워두면 요청에서 자동으로 지어요" /></div>
          <div class="field"><label for="f-desc">메모 <span class="hint">(선택)</span></label><input type="text" id="f-desc" name="description" maxlength="300" value="${esc(data.description)}" placeholder="이 자동화가 하는 일을 적어두세요" /></div>
        </div>
      </section>

      <section class="section">
        <div class="section-title"><span class="num">2</span>소재는 어디서 찾을까요?</div>
        <div class="options">${Object.entries(SOURCE).map(([k, v]) => `
          <label class="option"><input type="radio" name="source" value="${k}" ${data.source.type === k ? "checked" : ""}/><span class="box"><b>${v.label}</b><small>${v.hint}</small></span></label>`).join("")}</div>
        <div class="field" id="source-value-field"></div>
      </section>

      <section class="section">
        <div class="section-title"><span class="num">3</span>어떤 형식으로 만들까요?</div>
        <div class="options">${Object.entries(FORMAT).map(([k, v]) => `
          <label class="option"><input type="radio" name="format" value="${k}" ${data.format.type === k ? "checked" : ""}/><span class="box"><b>${v.label}</b><small>${v.hint}</small></span></label>`).join("")}</div>
        <div class="field" id="slides-field">
          <label for="f-slides">카드 장수</label>
          <select id="f-slides" name="slides">${[3, 4, 5, 6, 7, 8, 10].map((n) => `<option value="${n}" ${data.format.slides === n ? "selected" : ""}>${n}장</option>`).join("")}</select>
        </div>
      </section>

      <section class="section">
        <div class="section-title"><span class="num">4</span>언제 만들까요?</div>
        <div class="field">
          <span class="label">요일</span>
          <div class="chips" id="days">${DAYS.map((t, i) => `<label class="chip"><input type="checkbox" name="day" value="${i}" ${data.schedule.days.includes(i) ? "checked" : ""}/><span>${t}</span></label>`).join("")}</div>
          <div class="chips" style="margin-top:4px">
            <button type="button" class="btn sm ghost" data-days="0,1,2,3,4,5,6">매일</button>
            <button type="button" class="btn sm ghost" data-days="1,2,3,4,5">평일</button>
            <button type="button" class="btn sm ghost" data-days="0,6">주말</button>
          </div>
        </div>
        <div class="field">
          <span class="label">생성 시간 <span class="hint">(한국 시간)</span></span>
          <div class="chips" id="times"></div>
          <div class="time-add"><input type="time" id="f-time" step="300" aria-label="시간 추가" /><button type="button" class="btn sm" id="add-time">시간 추가</button></div>
        </div>
      </section>

      <section class="section">
        <div class="section-title"><span class="num">5</span>만든 콘텐츠는 어떻게 할까요?</div>
        <div class="options">${Object.entries(DELIVERY).map(([k, v]) => `
          <label class="option"><input type="radio" name="delivery" value="${k}" ${data.delivery.mode === k ? "checked" : ""}/><span class="box"><b>${v.label}</b><small>${v.hint}</small></span></label>`).join("")}</div>
        <div class="field" id="channels-field"></div>
        <div class="field" id="email-field">
          <label for="f-email">받을 이메일</label>
          <input type="email" id="f-email" name="email" value="${esc(data.delivery.email)}" placeholder="me@example.com" />
        </div>
      </section>
    </div>

    <aside class="editor-side" id="editor-side"></aside>
  </form>`;

  const form = $("#editor-form");
  $("#editor-close").onclick = () => closeEditor();
  d.onclose = () => { editor = null; route(); };
  form.addEventListener("input", () => { readForm(); renderEditorParts(); });
  form.addEventListener("change", () => { readForm(); renderEditorParts(); });
  form.addEventListener("submit", (e) => e.preventDefault());
  d.querySelectorAll("[data-days]").forEach((b) => (b.onclick = () => {
    const days = b.dataset.days.split(",").map(Number);
    d.querySelectorAll('input[name="day"]').forEach((c) => (c.checked = days.includes(Number(c.value))));
    readForm(); renderEditorParts();
  }));
  $("#add-time").onclick = () => {
    const v = $("#f-time").value;
    if (!v) return;
    if (!editor.data.schedule.times.includes(v)) editor.data.schedule.times.push(v);
    editor.data.schedule.times.sort();
    $("#f-time").value = "";
    renderEditorParts();
  };
  renderEditorParts();
  d.showModal();
  $("#f-request").focus();
}

function closeEditor() { $("#editor").close(); }

function readForm() {
  const f = $("#editor-form");
  const v = editor.data;
  v.request = f.request.value;
  v.name = $("#f-name").value; // form.name 은 폼 자체의 이름 속성이라 id 로 찾는다
  v.description = $("#f-desc").value;
  v.source.type = f.querySelector('input[name="source"]:checked').value;
  const sv = f.querySelector("#f-source-value");
  v.source.value = sv ? sv.value : "";
  v.format.type = f.querySelector('input[name="format"]:checked').value;
  v.format.slides = Number(f.slides.value);
  v.schedule.days = [...f.querySelectorAll('input[name="day"]:checked')].map((c) => Number(c.value));
  // 선택된 시간은 모두 칩으로 그려지므로, 체크된 칩이 곧 일정이다
  v.schedule.times = [...f.querySelectorAll('input[name="time"]:checked')].map((c) => c.value);
  v.delivery.mode = f.querySelector('input[name="delivery"]:checked').value;
  v.delivery.email = f.email.value;
  const accs = f.querySelectorAll('input[name="account"]');
  if (accs.length) v.accountIds = [...accs].filter((c) => c.checked).map((c) => c.value);
}

function renderEditorParts() {
  const v = editor.data;
  // 소재 입력
  const svf = $("#source-value-field");
  const want = v.source.type;
  if (svf.dataset.type !== want) {
    svf.dataset.type = want;
    if (want === "keyword") svf.innerHTML = `<label for="f-source-value">검색 키워드</label><input type="text" id="f-source-value" value="${esc(v.source.value)}" placeholder="예: 성수동 팝업스토어, AI 마케팅 트렌드" />`;
    else if (want === "url") svf.innerHTML = `<label for="f-source-value">사이트 주소</label><input type="url" id="f-source-value" value="${esc(v.source.value)}" placeholder="https://blog.example.com" /><span class="hint">회차마다 이 페이지를 다시 읽어요. 블로그 목록이나 공지 페이지가 잘 맞아요.</span>`;
    else if (want === "assets") svf.innerHTML = STATE.assets.length ? `<span class="hint">내 에셋 ${STATE.assets.length}개를 순서대로 사용해요. <a href="#/settings" data-close>에셋 관리</a></span>` : `<div class="notice warn">내 에셋이 비어 있어요. <a href="#/settings" data-close>설정 › 내 에셋</a>에서 먼저 소재를 추가하세요.</div>`;
    else svf.innerHTML = "";
    svf.querySelectorAll("[data-close]").forEach((a) => a.addEventListener("click", () => closeEditor()));
  }
  $("#slides-field").hidden = v.format.type !== "carousel";

  // 시간 칩
  const all = [...new Set([...PRESET_TIMES, ...v.schedule.times])].sort();
  $("#times").innerHTML = all.map((t) => `<label class="chip"><input type="checkbox" name="time" value="${t}" ${v.schedule.times.includes(t) ? "checked" : ""}/><span>${t}</span></label>`).join("");

  // 채널
  const cf = $("#channels-field");
  if (v.delivery.mode === "email") cf.innerHTML = "";
  else if (!STATE.accounts.length) cf.innerHTML = `<div class="notice warn">연결된 SNS 계정이 없어요. <a href="#/settings" data-close>설정 › SNS 계정</a>에서 추가하거나 '메일로 받기'를 고르세요.</div>`;
  else cf.innerHTML = `<span class="label">발행할 채널</span><div class="chips">${STATE.accounts.map((acc) => `<label class="chip"><input type="checkbox" name="account" value="${acc.id}" ${v.accountIds.includes(acc.id) ? "checked" : ""}/><span>${esc(PLATFORM_LABEL[acc.platform])} @${esc(acc.handle)}${acc.mode === "demo" ? " · 테스트" : acc.mode === "manual" ? " · 수동" : ""}</span></label>`).join("")}</div>`;
  cf.querySelectorAll("[data-close]").forEach((a) => a.addEventListener("click", () => closeEditor()));
  $("#email-field").hidden = v.delivery.mode !== "email";

  renderEditorSide();
}

function localCost(v) {
  let c = { text: 2, image: 4, carousel: 3 + v.format.slides, video: 20 }[v.format.type];
  if (v.source.type === "keyword") c += 2;
  if (v.source.type === "url") c += 1;
  const runs = Math.round((v.schedule.days.length * v.schedule.times.length * 30) / 7);
  return { perRun: c, runs, perMonth: c * runs };
}

function renderEditorSide() {
  const v = editor.data;
  const cost = localCost(v);
  const a = editor.detail?.automation;
  const sampleRunning = a?.sample?.status === "running";
  const sameConfig = a && JSON.stringify([v.request.trim(), { type: v.source.type, value: ["ai", "assets"].includes(v.source.type) ? "" : v.source.value.trim() }, { type: v.format.type, slides: v.format.type === "carousel" ? v.format.slides : 0 }]) === JSON.stringify([a.request, a.source, a.format]);
  const sampleReady = a?.sampleReady && sameConfig;
  const free = STATE.workspace.firstSampleFree;
  const dayText = v.schedule.days.length === 7 ? "매일" : v.schedule.days.join() === "1,2,3,4,5" ? "평일" : v.schedule.days.join() === "0,6" ? "주말" : v.schedule.days.map((d) => DAYS[d]).join("·") || "요일 없음";

  let sampleBlock;
  if (sampleRunning) {
    sampleBlock = `<div class="notice"><b><span class="spin"></span> 오늘치 샘플을 만들고 있어요</b><br/><small>CAT가 소재를 찾고 실제 결과물을 만들어요. 완성 전에는 어디에도 발행하지 않아요.</small></div>
      ${editor.detail.runs[0] ? runView(editor.detail.runs[0]) : ""}`;
  } else if (sampleReady) {
    const res = editor.detail.sampleResults[0];
    sampleBlock = `<div class="notice ok">아직 발행되지 않은 실제 결과물이에요. 마음에 들면 시작하세요.</div>
      ${res ? contentPreview(res) : ""}
      <button type="button" class="btn primary lg" id="activate">${a.status === "active" ? "저장하기" : "이대로 콘텐츠 자동화 시작"}</button>
      <button type="button" class="btn" id="make-sample">다른 샘플 만들기 · ${cost.perRun}크레딧</button>
      <small class="hint">샘플은 미리보기용이라 시작해도 발행되지 않아요.</small>`;
  } else {
    const failed = a?.sample?.status === "failed" && sameConfig;
    sampleBlock = `
      ${a?.sampleOutdated || (a?.sample?.status === "ready" && !sameConfig) ? `<div class="notice warn">콘텐츠 설정이 바뀌었어요. 새 샘플을 만들어 확인한 후 시작해 주세요.</div>` : ""}
      ${failed ? `<div class="notice bad"><b>샘플을 만들지 못했어요</b><br/><small>${esc(a.sample.error || "설정을 확인하고 다시 시도해주세요.")}</small></div>` : ""}
      <p class="hint">현재 설정으로 샘플을 만들어 결과를 확인한 뒤 자동화를 시작해요.</p>
      <button type="button" class="btn primary lg" id="make-sample">${failed ? "샘플 다시 만들기" : "샘플 만들기"} · ${free ? "첫 샘플 무료" : `${cost.perRun}크레딧`}</button>
      ${a ? `<button type="button" class="btn" id="save-only">설정만 저장</button>` : ""}`;
  }

  $("#editor-side").innerHTML = `
    <h3 style="font-size:16px">요약</h3>
    <dl class="summary-list">
      <div><dt>소재</dt><dd>${esc(SOURCE[v.source.type].label)}${v.source.value && ["keyword", "url"].includes(v.source.type) ? `: ${esc(v.source.type === "url" ? safeHost(v.source.value) : v.source.value)}` : ""}</dd></div>
      <div><dt>형식</dt><dd>${esc(FORMAT[v.format.type].label)}${v.format.type === "carousel" ? ` ${v.format.slides}장` : ""}</dd></div>
      <div><dt>일정</dt><dd>${esc(dayText)} ${esc(v.schedule.times.join("·") || "시간 없음")}</dd></div>
      <div><dt>전달</dt><dd>${esc(DELIVERY[v.delivery.mode].label)}${v.delivery.mode !== "email" ? ` · ${v.accountIds.length}개 채널` : ""}</dd></div>
    </dl>
    <div class="cost">회차당 <b>${cost.perRun}</b>크레딧 · 월 약 <b>${cost.perMonth.toLocaleString()}</b>크레딧<br/><small class="hint">한 달 약 ${cost.runs}회 실행 · 잔액 ${STATE.workspace.credits.toLocaleString()}크레딧</small></div>
    ${sampleBlock}`;

  const mk = $("#make-sample");
  if (mk) mk.onclick = () => saveAndSample();
  const act = $("#activate");
  if (act) act.onclick = () => saveAndActivate();
  const so = $("#save-only");
  if (so) so.onclick = async () => { if (await save()) { toast("저장했어요"); closeEditor(); } };
}

async function save() {
  readForm();
  const v = editor.data;
  const body = { ...v, source: { ...v.source }, format: { ...v.format }, schedule: { ...v.schedule }, delivery: { ...v.delivery } };
  try {
    const saved = editor.id
      ? await api(`/api/automations/${editor.id}`, { method: "PUT", body })
      : await api("/api/automations", { method: "POST", body });
    editor.id = saved.id;
    return saved;
  } catch (e) {
    toast(e.message, true);
    return null;
  }
}

async function saveAndSample() {
  const saved = await save();
  if (!saved) return;
  try {
    await api(`/api/automations/${saved.id}/sample`, { method: "POST", body: {} });
    toast("오늘치 샘플 제작을 시작했어요");
  } catch (e) {
    toast(e.message, true);
  }
  await pollEditor();
}

async function pollEditor() {
  if (!editor?.id) return;
  editor.detail = await api(`/api/automations/${editor.id}`);
  await refreshState();
  renderEditorSide();
  if (editor.detail.automation.sample?.status === "running") setTimeout(() => editor && pollEditor(), 1500);
}

async function saveAndActivate() {
  const wasActive = editor.detail?.automation.status === "active";
  const saved = await save();
  if (!saved) return;
  if (wasActive) { toast("수정했어요"); return closeEditor(); }
  try {
    await api(`/api/automations/${saved.id}/activate`, { method: "POST" });
    toast("콘텐츠 자동화를 시작했어요");
    closeEditor();
  } catch (e) {
    toast(e.message, true);
  }
}

// ---------- 콘텐츠 미리보기 ----------
function contentPreview(r) {
  let main = "";
  if (r.format.type === "carousel") {
    main = `<div class="slides">${r.slides.map((s, i) => `<div class="slide"><span class="n">${i + 1} / ${r.slides.length}</span><h5>${esc(s.heading)}</h5><p>${esc(s.text)}</p></div>`).join("")}</div>`;
  } else if (r.format.type === "video") {
    main = `<div class="scenes">${r.scenes.map((s) => `<div class="scene"><span class="sec">${s.seconds}초</span><div><div class="vis">🎬 ${esc(s.visual)}</div><div>🗣 ${esc(s.narration)}</div></div></div>`).join("")}</div>`;
  } else if (r.format.type === "image") {
    main = `<div class="image-card"><code>${esc(r.imagePrompt)}</code></div>`;
  } else {
    main = `<div class="text-body">${esc(r.body)}</div>`;
  }
  return `<div class="preview">
    <div class="preview-head"><b>${esc(r.title)}</b></div>
    ${main}
    <div class="caption">${esc(r.caption)}</div>
    ${r.hashtags?.length ? `<div class="tags">${r.hashtags.map((h) => `<span>#${esc(h)}</span>`).join("")}</div>` : ""}
    ${r.sources?.length ? `<div class="sources"><b>출처</b>${r.sources.map((u) => `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(u)}</a>`).join("")}</div>` : ""}
  </div>`;
}

// ---------- 채널별 발행 상태 ----------
function channelStatus(r) {
  const list = r.delivery.channels || [];
  if (!list.length) return "";
  return `<div class="list">${list.map((c) => {
    const [label, cls] = CH_STATUS[c.status] || [c.status, ""];
    return `<div class="list-item"><span><b>${esc(PLATFORM_LABEL[c.platform])}</b> @${esc(c.handle)}
      ${c.error ? `<small style="color:var(--bad)">${esc(c.error)}</small>` : ""}
      ${c.status === "manual" ? `<small>공개 글쓰기 API가 없어 직접 붙여넣어야 해요. 복사한 뒤 블로그 글쓰기에 붙여넣으세요.</small>` : ""}</span>
      <span style="display:flex;gap:6px;align-items:center">
        ${c.url ? `<a class="btn sm ghost" href="${esc(c.url)}" target="_blank" rel="noopener noreferrer">보기 ↗</a>` : ""}
        ${c.status === "manual" ? `<button class="btn sm" data-copy="${esc(c.accountId)}">본문 복사</button><a class="btn sm ghost" href="https://blog.naver.com/${encodeURIComponent(c.handle)}/postwrite" target="_blank" rel="noopener noreferrer">글쓰기 ↗</a>` : ""}
        <span class="badge ${cls}">${label}</span></span></div>`;
  }).join("")}</div>`;
}

async function copyHtml(htmlText) {
  const plain = new DOMParser().parseFromString(htmlText, "text/html").body.innerText;
  try {
    await navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob([htmlText], { type: "text/html" }), "text/plain": new Blob([plain], { type: "text/plain" }) })]);
  } catch {
    await navigator.clipboard.writeText(plain);
  }
}

// 결과 카드 공통 버튼(다시 발행, 본문 복사)
function bindResultCommon(list) {
  document.querySelectorAll(".result").forEach((card) => {
    const r = list.find((x) => x.id === card.dataset.id);
    if (!r) return;
    card.querySelectorAll("[data-copy]").forEach((b) => (b.onclick = async () => {
      const ch = r.delivery.channels.find((c) => c.accountId === b.dataset.copy);
      try { await copyHtml(ch.html); toast("본문을 복사했어요. 블로그 글쓰기 화면에 붙여넣으세요."); }
      catch { toast("복사하지 못했어요. 브라우저 권한을 확인해 주세요.", true); }
    }));
    const retry = card.querySelector('[data-act="retry"]');
    if (retry) retry.onclick = async () => {
      retry.disabled = true;
      retry.textContent = "발행 중…";
      try { await api(`/api/results/${r.id}/retry`, { method: "POST" }); toast("다시 발행했어요"); }
      catch (e) { toast(e.message, true); }
      route();
    };
  });
}

// ---------- 페이지: 예약함 / 결과 보관함 ----------
function resultCard(r, { queue = false } = {}) {
  const [label, cls] = DELIVERY_STATUS[r.delivery.status] || [r.delivery.status, ""];
  const when = r.delivery.status === "queued" ? `${fmtDate(r.delivery.scheduledAt)} 발행 예정 (${fromNow(r.delivery.scheduledAt)})` : r.delivery.publishedAt ? `${fmtDate(r.delivery.publishedAt)} 발행` : r.delivery.emailedAt ? `${fmtDate(r.delivery.emailedAt)} 메일 전송` : fmtDate(r.createdAt);
  return `<article class="card result" data-id="${r.id}">
    <div class="result-top"><div><h4>${esc(r.automationName)}</h4><small>${esc(when)}${r.channels?.length ? ` · ${r.channels.map((c) => `${PLATFORM_LABEL[c.platform]} @${esc(c.handle)}`).join(", ")}` : ""}</small></div><span class="badge ${cls}">${label}</span></div>
    ${channelStatus(r)}
    ${contentPreview(r)}
    ${["failed", "partial"].includes(r.delivery.status) ? `<div class="result-actions"><button class="btn sm primary" data-act="retry">실패한 채널 다시 발행</button></div>` : ""}
    ${queue ? `<div class="result-actions">
      <button class="btn sm primary" data-act="publish">지금 발행</button>
      <button class="btn sm" data-act="edit">캡션 수정</button>
      <button class="btn sm ghost danger" data-act="cancel">발행 취소</button></div>` : ""}
  </article>`;
}

async function renderQueue() {
  const list = await api("/api/results?status=queued");
  $("#view").innerHTML = `
    <div class="page-head"><div><h1>예약함</h1><p>'예약함에 넣기'로 만든 콘텐츠가 발행 전에 여기서 기다려요. 예정 시각이 되면 자동으로 발행돼요.</p></div></div>
    ${list.length ? `<div class="result-grid">${list.map((r) => resultCard(r, { queue: true })).join("")}</div>` : `<div class="card empty"><h2>예약된 콘텐츠가 없어요</h2><p>전달 방식을 '예약함에 넣기'로 설정한 자동화가 실행되면 여기에 쌓여요.</p></div>`}`;
  document.querySelectorAll(".result").forEach((card) => {
    const id = card.dataset.id;
    const r = list.find((x) => x.id === id);
    card.querySelectorAll("[data-act]").forEach((b) => (b.onclick = async () => {
      try {
        if (b.dataset.act === "publish") {
          b.disabled = true;
          b.textContent = "발행 중…";
          const out = await api(`/api/results/${id}/publish`, { method: "POST" });
          toast(out.delivery.status === "published" ? "발행했어요" : "일부 채널 발행에 실패했어요. 결과 보관함에서 확인하세요.", out.delivery.status !== "published");
        }
        if (b.dataset.act === "cancel") {
          if (!(await confirmDialog({ title: "발행을 취소할까요?", body: "취소한 콘텐츠는 결과 보관함에 남아요.", ok: "발행 취소", danger: true }))) return;
          await api(`/api/results/${id}/cancel`, { method: "POST" }); toast("발행을 취소했어요");
        }
        if (b.dataset.act === "edit") return editCaption(r);
        route();
      } catch (e) { toast(e.message, true); route(); }
    }));
  });
  bindResultCommon(list);
}

function editCaption(r) {
  const d = $("#confirm");
  d.innerHTML = `<h3>캡션 수정</h3>
    <div class="field" style="margin-top:12px"><label for="e-title">제목</label><input type="text" id="e-title" value="${esc(r.title)}" /></div>
    <div class="field" style="margin-top:10px"><label for="e-caption">캡션</label><textarea id="e-caption" rows="6">${esc(r.caption)}</textarea></div>
    <div class="field" style="margin-top:10px"><label for="e-tags">해시태그 <span class="hint">(쉼표로 구분)</span></label><input type="text" id="e-tags" value="${esc(r.hashtags.join(", "))}" /></div>
    <div class="actions"><button class="btn" value="cancel">취소</button><button class="btn primary" value="ok">저장</button></div>`;
  d.querySelectorAll(".actions button").forEach((b) => (b.onclick = async () => {
    if (b.value === "ok") {
      try {
        await api(`/api/results/${r.id}`, { method: "PUT", body: { title: $("#e-title").value, caption: $("#e-caption").value, hashtags: $("#e-tags").value.split(",") } });
        toast("수정했어요");
      } catch (e) { return toast(e.message, true); }
    }
    d.close();
    route();
  }));
  d.onclose = null;
  d.showModal();
}

async function renderResults(params) {
  const automation = params.get("automation") || "";
  const status = params.get("status") || "";
  const q = new URLSearchParams();
  if (automation) q.set("automationId", automation);
  if (status) q.set("status", status);
  const [list, autos] = await Promise.all([api(`/api/results?${q}`), api("/api/automations")]);
  $("#view").innerHTML = `
    <div class="page-head"><div><h1>결과 보관함</h1><p>콘텐츠 자동화가 만든 결과물을 모두 볼 수 있어요.</p></div></div>
    <div class="filters">
      <select id="flt-auto" aria-label="자동화별 필터" style="width:auto"><option value="">모든 자동화</option>${autos.map((a) => `<option value="${a.id}" ${a.id === automation ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</select>
      <select id="flt-status" aria-label="상태별 필터" style="width:auto"><option value="">모든 상태</option>${Object.entries(DELIVERY_STATUS).filter(([k]) => k !== "draft").map(([k, [l]]) => `<option value="${k}" ${k === status ? "selected" : ""}>${l}</option>`).join("")}</select>
    </div>
    ${list.length ? `<div class="result-grid">${list.map((r) => resultCard(r)).join("")}</div>` : `<div class="card empty"><h2>아직 결과물이 없어요</h2><p>자동화가 실행되거나 '지금 만들기'를 누르면 여기에 쌓여요.</p></div>`}`;
  const go = () => {
    const p = new URLSearchParams();
    if ($("#flt-auto").value) p.set("automation", $("#flt-auto").value);
    if ($("#flt-status").value) p.set("status", $("#flt-status").value);
    location.hash = `#/results${p.toString() ? "?" + p : ""}`;
  };
  $("#flt-auto").onchange = go;
  $("#flt-status").onchange = go;
  bindResultCommon(list);
}

async function renderOutbox() {
  const list = await api("/api/outbox");
  $("#view").innerHTML = `
    <div class="page-head"><div><h1>메일함</h1><p>'메일로 받기'로 보낸 콘텐츠 기록이에요. (현재는 발송 기록만 남고 실제 메일 서버 연동은 아직이에요)</p></div></div>
    ${list.length ? `<div class="result-grid">${list.map((m) => `<article class="card result"><div class="result-top"><div><h4>${esc(m.subject)}</h4><small>${esc(m.to)} · ${fmtDate(m.sentAt)}</small></div><span class="badge active">전송</span></div>${m.result ? contentPreview(m.result) : ""}</article>`).join("")}</div>` : `<div class="card empty"><h2>보낸 메일이 없어요</h2><p>전달 방식을 '메일로 받기'로 설정한 자동화가 실행되면 여기에 기록돼요.</p></div>`}`;
}

// ---------- 페이지: 설정 ----------
function accountRow(a) {
  const [label, cls] = MODE_LABEL[a.mode] || ["", ""];
  const expiry = a.tokenExpiresAt ? `토큰 만료 ${fmtDate(a.tokenExpiresAt)} (자동 갱신)` : "";
  return `<div class="list-item"><span><b>${esc(PLATFORM_LABEL[a.platform])}</b> @${esc(a.handle)} <span class="badge ${cls}">${label}</span>
    ${a.status === "reauth" ? `<small style="color:var(--bad)">인증이 만료됐어요. 다시 연결해 주세요.</small>` : expiry ? `<small>${esc(expiry)}</small>` : ""}</span>
    <span style="display:flex;gap:6px">${a.status === "reauth" && ["instagram", "threads"].includes(a.platform) ? `<a class="btn sm" href="/oauth/${a.platform}/start">다시 연결</a>` : ""}
    <button class="btn sm ghost danger" data-del-acc="${a.id}">연결 해제</button></span></div>`;
}

function integrationNotice(i) {
  const missing = [];
  if (!i.secretKey) missing.push("<code>CAT_SECRET_KEY</code> (토큰 암호화 키)");
  if (!i.publicBaseUrl) missing.push("<code>PUBLIC_BASE_URL</code> (이 사이트의 https 공개 주소)");
  if (!i.instagram) missing.push("<code>INSTAGRAM_APP_ID</code>·<code>INSTAGRAM_APP_SECRET</code>");
  if (!i.threads) missing.push("<code>THREADS_APP_ID</code>·<code>THREADS_APP_SECRET</code>");
  if (!missing.length) return "";
  return `<div class="notice warn">실제 발행을 켜려면 서버에 다음 설정이 필요해요: ${missing.join(", ")}. 자세한 방법은 README의 '실제 발행 연동'을 보세요.</div>`;
}

function flashFromHash() {
  const q = new URLSearchParams((location.hash.split("?")[1]) || "");
  if (q.get("connected")) toast(`${q.get("connected")} 연결됨`);
  if (q.get("error")) toast(q.get("error"), true);
  if (q.get("connected") || q.get("error")) history.replaceState(null, "", "#/settings");
}

async function renderSettings() {
  flashFromHash();
  await refreshState();
  const s = STATE;
  $("#view").innerHTML = `
    <div class="page-head"><div><h1>설정</h1><p>발행할 SNS 계정, 소재로 쓸 내 에셋, 크레딧을 관리해요.</p></div></div>
    <div class="settings">
      <section class="card">
        <h2>발행 채널</h2>
        <p class="hint">자동화가 콘텐츠를 올릴 계정이에요. Instagram·Threads는 비즈니스(프로페셔널) 계정으로 로그인해 연결하고, WordPress는 애플리케이션 비밀번호로 연결해요.</p>
        ${integrationNotice(s.integrations)}
        <div class="list">${s.accounts.map(accountRow).join("") || `<p class="hint">연결된 계정이 없어요.</p>`}</div>
        <div class="connect-grid">
          <div class="connect">
            <b>Instagram</b><small>카드뉴스·이미지 게시물 (JPEG, 최대 20장)</small>
            <a class="btn primary sm" href="/oauth/instagram/start" ${s.integrations.instagram ? "" : 'aria-disabled="true" data-disabled'}>Instagram 연결</a>
          </div>
          <div class="connect">
            <b>Threads</b><small>텍스트(500자)·이미지·캐러셀</small>
            <a class="btn primary sm" href="/oauth/threads/start" ${s.integrations.threads ? "" : 'aria-disabled="true" data-disabled'}>Threads 연결</a>
          </div>
        </div>
        <details class="connect-more">
          <summary><b>WordPress 블로그 연결</b></summary>
          <p class="hint">WordPress 관리자 › 사용자 › 프로필 › <b>애플리케이션 비밀번호</b>에서 새 비밀번호를 만들어 입력하세요. (WordPress 5.6 이상, https 필요)</p>
          <form class="inline-form" id="wp-form">
            <input type="url" name="siteUrl" placeholder="https://myblog.com" aria-label="블로그 주소" required />
            <input type="text" name="username" placeholder="사용자 이름" aria-label="사용자 이름" required autocomplete="off" />
            <input type="password" name="appPassword" placeholder="애플리케이션 비밀번호" aria-label="애플리케이션 비밀번호" required autocomplete="new-password" />
            <button class="btn primary">연결 확인</button>
          </form>
        </details>
        <details class="connect-more">
          <summary><b>네이버 블로그 추가</b> <span class="hint">(수동 발행 도우미)</span></summary>
          <p class="hint">네이버는 블로그 글쓰기 공개 API를 제공하지 않아요. 자동화가 만든 글을 서식 그대로 복사해 두고, 글쓰기 화면 바로가기를 띄워 드려요.</p>
          <form class="inline-form" id="naver-form">
            <input type="text" name="handle" placeholder="블로그 아이디 (blog.naver.com/아이디)" aria-label="네이버 블로그 아이디" required />
            <button class="btn primary">추가</button>
          </form>
        </details>
        <details class="connect-more">
          <summary><b>테스트 계정 추가</b> <span class="hint">(실제로 올리지 않는 모의 발행)</span></summary>
          <form class="inline-form" id="acc-form">
            <select name="platform" aria-label="플랫폼">${s.platforms.filter((p) => p !== "naver_blog" && p !== "wordpress").map((p) => `<option value="${p}">${PLATFORM_LABEL[p]}</option>`).join("")}</select>
            <input type="text" name="handle" placeholder="계정 이름 (예: cat_official)" aria-label="계정 이름" required />
            <button class="btn">추가</button>
          </form>
        </details>
      </section>
      <section class="card">
        <h2>내 에셋</h2>
        <p class="hint">소재 출처를 '내 에셋'으로 고르면 아래 자료를 회차마다 순서대로 사용해요. 메뉴 소개, 제품 설명, 이벤트 공지 등을 넣어두세요.</p>
        <div class="list">${s.assets.map((a) => `<div class="list-item"><span><b>${esc(a.title)}</b><small>${esc(a.body.slice(0, 80))}${a.body.length > 80 ? "…" : ""}</small></span><button class="btn sm ghost danger" data-del-asset="${a.id}">삭제</button></div>`).join("") || `<p class="hint">저장한 에셋이 없어요.</p>`}</div>
        <form id="asset-form" style="display:flex;flex-direction:column;gap:8px">
          <input type="text" name="title" placeholder="제목 (예: 겨울 신메뉴 - 유자 라떼)" aria-label="에셋 제목" required />
          <textarea name="body" placeholder="내용 (특징, 가격, 이벤트 기간 등)" aria-label="에셋 내용" required></textarea>
          <button class="btn primary" style="align-self:flex-start">에셋 추가</button>
        </form>
      </section>
      <section class="card">
        <h2>크레딧 · 플랜</h2>
        <p>잔액 <b>${s.workspace.credits.toLocaleString()}</b>크레딧 · 플랜 <b>${esc(s.workspace.plan.name)}</b> (활성 자동화 최대 ${s.workspace.plan.activeLimit}개)</p>
        <p class="hint">회차당 크레딧: 텍스트 2 · 이미지 4 · 카드뉴스 3+장수 · 영상 20, 웹 검색 +2 · 사이트 +1. 워크스페이스의 첫 샘플은 무료예요.</p>
        <div class="chips">${[100, 300, 1000].map((n) => `<button class="btn sm" data-credit="${n}">+${n} 충전 (데모)</button>`).join("")}</div>
      </section>
      <section class="card">
        <h2>생성 엔진</h2>
        <p>${s.engine.mode === "claude" ? `Claude (<code>${esc(s.engine.model)}</code>)로 실제 리서치와 콘텐츠를 만들고 있어요.` : "데모 모드예요. 서버에 <code>ANTHROPIC_API_KEY</code>를 설정하면 Claude가 웹 검색과 실제 콘텐츠 작성을 맡아요."}</p>
      </section>
      <section class="card">
        <h2>계정</h2>
        <p class="hint">관리자 비밀번호는 서버의 <code>CAT_ADMIN_PASSWORD</code>로 바꿀 수 있어요. 바꾸면 모든 기기에서 로그아웃돼요.</p>
        <button class="btn" id="logout-2" style="align-self:flex-start">로그아웃</button>
      </section>
    </div>`;
  document.querySelectorAll("a[data-disabled]").forEach((a) => a.addEventListener("click", (e) => {
    e.preventDefault();
    toast("서버에 앱 ID·시크릿·PUBLIC_BASE_URL을 설정해야 연결할 수 있어요.", true);
  }));
  $("#logout-2").onclick = logout;
  $("#wp-form").onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    const btn = f.querySelector("button");
    btn.disabled = true;
    try {
      const acc = await api("/api/accounts/wordpress", { method: "POST", body: { siteUrl: f.siteUrl.value, username: f.username.value, appPassword: f.appPassword.value } });
      toast(`WordPress ${acc.handle} 연결됨`);
      renderSettings();
    } catch (err) { toast(err.message, true); btn.disabled = false; }
  };
  $("#naver-form").onsubmit = async (e) => {
    e.preventDefault();
    try { await api("/api/accounts", { method: "POST", body: { platform: "naver_blog", handle: e.target.handle.value } }); toast("네이버 블로그를 추가했어요"); renderSettings(); }
    catch (err) { toast(err.message, true); }
  };
  $("#acc-form").onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    try { await api("/api/accounts", { method: "POST", body: { platform: f.platform.value, handle: f.handle.value } }); toast("계정을 추가했어요"); renderSettings(); }
    catch (err) { toast(err.message, true); }
  };
  $("#asset-form").onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    try { await api("/api/assets", { method: "POST", body: { title: f.title.value, body: f.body.value } }); toast("에셋을 추가했어요"); renderSettings(); }
    catch (err) { toast(err.message, true); }
  };
  document.querySelectorAll("[data-del-acc]").forEach((b) => (b.onclick = async () => {
    if (!(await confirmDialog({ title: "계정 연결을 해제할까요?", body: "이 계정으로 발행하던 자동화에서도 빠져요.", ok: "연결 해제", danger: true }))) return;
    await api(`/api/accounts/${b.dataset.delAcc}`, { method: "DELETE" }); renderSettings();
  }));
  document.querySelectorAll("[data-del-asset]").forEach((b) => (b.onclick = async () => { await api(`/api/assets/${b.dataset.delAsset}`, { method: "DELETE" }); renderSettings(); }));
  document.querySelectorAll("[data-credit]").forEach((b) => (b.onclick = async () => { await api("/api/credits", { method: "POST", body: { amount: Number(b.dataset.credit) } }); toast("충전했어요"); renderSettings(); }));
}

// ---------- 라우터 ----------
async function route() {
  if (editor || loginShown) return; // 편집 중이거나 로그인 화면이면 배경을 다시 그리지 않음
  const [path, query = ""] = (location.hash.slice(1) || "/").split("?");
  const params = new URLSearchParams(query);
  const name = { "/": "automations", "/queue": "queue", "/results": "results", "/outbox": "outbox", "/settings": "settings" }[path] || "automations";
  document.querySelectorAll("#nav a").forEach((a) => a.classList.toggle("active", a.dataset.route === name));
  try {
    await refreshState();
    refreshQueueCount();
    if (name === "automations") await renderAutomations();
    else if (name === "queue") await renderQueue();
    else if (name === "results") await renderResults(params);
    else if (name === "outbox") await renderOutbox();
    else await renderSettings();
  } catch (e) {
    if (loginShown) return;
    $("#view").innerHTML = `<div class="card empty"><h2>문제가 발생했습니다</h2><p>${esc(e.message)}</p><button class="btn" onclick="location.reload()">다시 시도</button></div>`;
  }
}

window.addEventListener("hashchange", () => { if (editor) closeEditor(); route(); });
document.getElementById("logout")?.addEventListener("click", logout);
route();
// 목록 화면은 주기적으로 새로 고쳐 진행 상황과 남은 시간을 보여준다
setInterval(() => {
  const onList = (location.hash.slice(1) || "/").split("?")[0] === "/";
  const busy = AUTOS.some((a) => a.running || a.sample?.status === "running");
  if (!editor && onList && (busy || Date.now() % 30000 < 5000)) route();
}, 5000);
