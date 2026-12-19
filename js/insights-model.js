// 돌아보기: 쌓인 지원 기록으로 통과율·걸린 시간·면접에서 받은 질문을 계산한다(화면 없음, 테스트 가능).
import { askedQuestions, documentPassRate, interestStatuses, passedDocumentStatuses, questionTopics } from './model.js';
import { todayKey } from './util.js';

// ---------- 진행 상태 기록 ----------
// 상태가 바뀐 날을 공고마다 statusLog에 남긴다. 저장할 때마다 불러서, 마지막 기록과 지금 상태가 다르면 오늘 날짜로 더한다.
// 이 기능 전부터 있던 공고는 불러올 때(model.js migrate) 처음 상태를 날짜 없이(at: '') 남겨, 언제 바뀌었는지 모르는 기록으로 다룬다.
export function logStatusChanges(postings, today = todayKey()) {
  let changed = false;
  for (const item of postings) {
    const log = item.statusLog ||= [];
    const last = log.at(-1);
    if (last?.status === item.status) continue;
    // 오늘 바꾼 상태를 바로 되돌렸으면(되돌리기 버튼, 잘못 누름) 기록도 지운다.
    if (last && last.at === today && log.at(-2)?.status === item.status) log.pop();
    else log.push({ status: item.status, at: today });
    changed = true;
  }
  return changed;
}

// ---------- 지원 흐름 ----------
const notApplied = status => interestStatuses.has(status) || status === '지원 포기';
const interviewStatuses = new Set(['1차 면접 예정', '2차 면접 예정', '최종 결과 대기', '1차 면접 불합격', '2차 면접 불합격', '최종 불합격', '최종 합격']);

// 지원한 곳 → 서류 통과 → 면접까지 → 최종 합격. 각 단계에 다다른 곳 수.
export function funnel(postings) {
  const applied = postings.filter(item => !notApplied(item.status));
  return [
    { key: 'applied', label: '지원', count: applied.length },
    { key: 'document', label: '서류 통과', count: applied.filter(item => passedDocumentStatuses.has(item.status)).length },
    { key: 'interview', label: '면접까지', count: applied.filter(item => interviewStatuses.has(item.status)).length },
    { key: 'passed', label: '최종 합격', count: applied.filter(item => item.status === '최종 합격').length },
  ];
}

// 직무·고용형태처럼 한 칸으로 묶어 서류 통과율을 본다. 서류 결과가 나온 곳이 많은 묶음부터.
export function passRateBy(postings, key) {
  const groups = new Map();
  for (const item of postings) {
    if (notApplied(item.status)) continue;
    const name = String(item[key] || '').trim() || '적지 않음';
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(item);
  }
  return [...groups].map(([name, items]) => ({ name, applied: items.length, result: documentPassRate(items) }))
    .sort((a, b) => (b.result?.decided || 0) - (a.result?.decided || 0) || b.applied - a.applied || a.name.localeCompare(b.name, 'ko'));
}

// ---------- 걸린 시간 ----------
const days = (from, to) => Math.round((Date.parse(`${to}T12:00:00`) - Date.parse(`${from}T12:00:00`)) / 86_400_000);

// 접수 마감부터 서류 결과(통과 또는 불합격으로 바꾼 날)까지 며칠. 날짜를 아는 기록만 센다.
export function documentWait(postings) {
  const waits = [];
  for (const item of postings) {
    if (!item.deadline) continue;
    const result = (item.statusLog || []).find(entry => entry.at && (passedDocumentStatuses.has(entry.status) || entry.status === '서류 불합격'));
    if (!result || result.at < item.deadline) continue;
    waits.push({ item, days: days(item.deadline, result.at) });
  }
  if (!waits.length) return null;
  const values = waits.map(wait => wait.days).sort((a, b) => a - b);
  return { count: values.length, average: Math.round(values.reduce((sum, value) => sum + value, 0) / values.length), shortest: values[0], longest: values.at(-1) };
}

// ---------- 면접에서 받은 질문 ----------
const questionKey = text => text.replace(/[\s?.!·,'"’“”]/g, '').toLowerCase();

// 면접 후기의 '받은 질문'을 모아, 같은 질문(띄어쓰기·문장부호 무시)은 한 줄로 묶고 어느 기업에서 받았는지 붙인다.
export function askedInInterviews(postings) {
  const byQuestion = new Map();
  const topics = new Map();
  let total = 0;
  for (const item of postings) {
    for (const review of item.interviewReviews || []) {
      for (const text of askedQuestions(review.asked)) {
        total += 1;
        const key = questionKey(text);
        const entry = byQuestion.get(key) || { text, count: 0, organizations: [] };
        entry.count += 1;
        if (item.organization && !entry.organizations.includes(item.organization)) entry.organizations.push(item.organization);
        byQuestion.set(key, entry);
        for (const topic of questionTopics(text)) topics.set(topic, (topics.get(topic) || 0) + 1);
      }
    }
  }
  return {
    total,
    questions: [...byQuestion.values()].sort((a, b) => b.count - a.count || a.text.localeCompare(b.text, 'ko')),
    topics: [...topics].map(([topic, count]) => ({ topic, count })).sort((a, b) => b.count - a.count),
  };
}
