// 일정 계산. 모든 일정은 한국 표준시(KST, UTC+9, 일광절약 없음) 기준이다.
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

export const DEFAULT_TIMES = ["10:00", "12:00", "18:00", "21:00"];
export const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
export const DAY_LABELS = ["일", "월", "화", "수", "목", "금", "토"];

function parseTime(t) {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(t).trim());
  if (!m) return null;
  return { h: Number(m[1]), m: Number(m[2]) };
}

export function normalizeSchedule(s = {}) {
  const days = [...new Set((s.days ?? ALL_DAYS).map(Number))]
    .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
    .sort();
  const times = [...new Set((s.times ?? DEFAULT_TIMES).filter((t) => parseTime(t)))]
    .map((t) => {
      const { h, m } = parseTime(t);
      return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    })
    .sort();
  return { days, times };
}

// from 이후(초과) 가장 가까운 실행 시각을 ISO 문자열로 돌려준다. 일정이 비어 있으면 null.
export function nextRunAfter(schedule, from = new Date()) {
  const { days, times } = normalizeSchedule(schedule);
  if (!days.length || !times.length) return null;
  const fromMs = from.getTime();
  const kstNow = new Date(fromMs + KST_OFFSET_MS);
  for (let add = 0; add <= 7; add++) {
    const day = new Date(Date.UTC(kstNow.getUTCFullYear(), kstNow.getUTCMonth(), kstNow.getUTCDate() + add));
    if (!days.includes(day.getUTCDay())) continue;
    for (const t of times) {
      const { h, m } = parseTime(t);
      const utcMs = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), h, m) - KST_OFFSET_MS;
      if (utcMs > fromMs) return new Date(utcMs).toISOString();
    }
  }
  return null;
}

export function describeSchedule(schedule) {
  const { days, times } = normalizeSchedule(schedule);
  let dayText;
  if (days.length === 7) dayText = "매일";
  else if (days.join() === "1,2,3,4,5") dayText = "평일";
  else if (days.join() === "0,6") dayText = "주말";
  else dayText = `매주 ${days.map((d) => DAY_LABELS[d]).join("·")}`;
  return `${dayText} ${times.join("·")}`;
}
