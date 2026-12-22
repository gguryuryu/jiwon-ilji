// 진행 상태·일정 규칙과 데이터 모양 맞추기(예전 형식 옮기기)
import { defaultProfileFields, tidyProfile } from './profile-model.js';
import { charCount, todayKey, uid, validUrl } from './util.js';

export const statusOptions = [
  '관심', '자소서 작성 중', '지원 완료', '서류 심사 중', '필기 전형 예정', '1차 면접 예정', '2차 면접 예정',
  '최종 결과 대기', '서류 불합격', '필기 불합격', '1차 면접 불합격', '2차 면접 불합격', '최종 불합격', '최종 합격', '지원 포기'
];

const doneStatuses = new Set(['서류 불합격', '필기 불합격', '1차 면접 불합격', '2차 면접 불합격', '최종 불합격', '최종 합격', '지원 포기']);

export const interestStatuses = new Set(['관심', '자소서 작성 중']);

export const passedDocumentStatuses = new Set(['필기 전형 예정', '필기 불합격', '1차 면접 예정', '2차 면접 예정', '최종 결과 대기', '1차 면접 불합격', '2차 면접 불합격', '최종 불합격', '최종 합격']);

// 서류 통과율: 서류 결과가 나온 곳(통과 + 서류 불합격)만 센다. 아직 결과를 기다리는 곳까지 넣으면 실제보다 낮게 나온다.
// 결과가 몇 곳 안 되면 비율은 크게 흔들리므로, documentRateMinimum곳이 넘기 전에는 '2/3'처럼 곳 수만 보여 준다.
export const documentRateMinimum = 5;
const waitingDocumentStatuses = new Set(['지원 완료', '서류 심사 중']);

export function documentPassRate(postings) {
  const passed = postings.filter(item => passedDocumentStatuses.has(item.status)).length;
  const decided = passed + postings.filter(item => item.status === '서류 불합격').length;
  const waiting = postings.filter(item => waitingDocumentStatuses.has(item.status)).length;
  if (!decided) return null;
  return { decided, passed, waiting, rate: decided >= documentRateMinimum ? Math.round(passed / decided * 100) : null };
}

export const employmentOptions = ['정규직', '인턴', '계약직', '무기계약직', '공무직', '기간제', '기타'];

// 진행 상태마다 노션 선택 속성처럼 고유한 색을 준다.
const statusColors = {
  '관심': 'gray', '자소서 작성 중': 'yellow', '지원 완료': 'blue', '서류 심사 중': 'blue', '필기 전형 예정': 'teal', '1차 면접 예정': 'purple', '2차 면접 예정': 'purple',
  '최종 결과 대기': 'pink', '서류 불합격': 'red', '필기 불합격': 'red', '1차 면접 불합격': 'red', '2차 면접 불합격': 'red', '최종 불합격': 'red', '최종 합격': 'green', '지원 포기': 'brown',
};

export const statusColor = status => statusColors[status] || 'gray';

export const statusTag = status => `tag tag-${statusColor(status)}`;

export const groupFor = item => doneStatuses.has(item.status) ? 'done' : interestStatuses.has(item.status) ? 'interest' : 'active';

// ---------- 진행 단계 ----------
// 요약·보드·표가 모두 같은 단계 이름을 쓴다. '1차 면접 예정' 같은 진행 상태는 단계 아래의 세부 상태다.
// drop: 보드에서 그 칸에 놓았을 때 바뀔 상태(종료 칸은 어느 단계에서 떨어졌는지에 맞춰 고른다).
export const postingStages = [
  { key: 'prep', title: '준비', color: 'yellow', statuses: ['관심', '자소서 작성 중'], drop: '관심' },
  { key: 'applied', title: '서류', color: 'blue', statuses: ['지원 완료', '서류 심사 중'], drop: '지원 완료' },
  { key: 'written', title: '필기', color: 'teal', statuses: ['필기 전형 예정'], drop: '필기 전형 예정' },
  { key: 'interview', title: '면접', color: 'purple', statuses: ['1차 면접 예정', '2차 면접 예정', '최종 결과 대기'], drop: '1차 면접 예정' },
  { key: 'passed', title: '합격', color: 'green', statuses: ['최종 합격'], drop: '최종 합격' },
  { key: 'closed', title: '종료', color: 'gray', statuses: ['서류 불합격', '필기 불합격', '1차 면접 불합격', '2차 면접 불합격', '최종 불합격', '지원 포기'], drop: null },
];

// 마감이 지난 준비 단계 공고는 화면에서만 '마감 지남'으로 따로 모은다(저장된 상태는 그대로).
export const closedPrepStage = { key: 'closed-interest', title: '마감 지남', color: 'gray' };

export function postingStage(item, today = todayKey()) {
  const stage = postingStages.find(entry => entry.statuses.includes(item.status)) || postingStages[0];
  return stage.key === 'prep' && item.deadline && item.deadline < today ? closedPrepStage.key : stage.key;
}

// 화면에서만 지난 관심 공고를 구분한다. 저장된 진행 상태는 바꾸지 않는다.
export const postingGroup = (item, today = todayKey()) => groupFor(item) === 'interest' && item.deadline && item.deadline < today ? 'closed-interest' : groupFor(item);

const statusClass = item => item.status === '최종 합격' ? 'passed' : groupFor(item);

// 지난 일정의 결과를 남길 때 '통과'로 옮겨 갈 다음 진행 상태
export const nextStageStatus = status => ({ '지원 완료': '필기 전형 예정', '서류 심사 중': '필기 전형 예정', '필기 전형 예정': '1차 면접 예정', '1차 면접 예정': '2차 면접 예정', '2차 면접 예정': '최종 결과 대기', '최종 결과 대기': '최종 합격' })[status] || '';

export const nextRelevant = item => groupFor(item) === 'active' && item.nextDate ? { date: item.nextDate, time: item.nextTime || '', label: item.nextLabel || '다음 일정' } : item.deadline ? { date: item.deadline, time: item.deadlineTime || '', label: '접수 마감' } : null;

// ---------- 이번 주 할 일 ----------
// 오늘부터 D-7까지(표의 D-day와 같은 기준) 챙길 것: 아직 지원 전인 공고의 접수 마감, 진행 중인 공고의 다음 전형 일정.
// 끝난 공고와 지난 날짜는 빼고, 날짜·시각 순으로 늘어놓는다(시각이 없으면 그날 맨 뒤).
export const agendaDays = 7;

const shiftDay = (key, days) => {
  const [year, month, day] = key.split('-').map(Number);
  const date = new Date(year, month - 1, day + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

// 자소서가 얼마나 됐는지: 답을 쓴 문항, 전체 문항, 글자 수 제한(공백 포함)을 넘긴 문항
export function essayProgress(questions) {
  const list = questions || [];
  return {
    answered: list.filter(question => question.answer?.trim()).length,
    total: list.length,
    over: list.filter(question => Number(question.limit) > 0 && charCount(question.answer).withSpaces > Number(question.limit)).length,
  };
}

// 이번 주 할 일의 자소서 버튼 글. 다 썼어도 글자 수를 넘긴 문항이 있으면 '다 씀'이라고 하지 않는다.
export function essayProgressLabel({ answered, total, over }) {
  if (!total) return '자소서 쓰기';
  if (over) return answered === total ? `자소서 ${over}개 글자 수 초과` : `자소서 ${answered}/${total} · ${over}개 초과`;
  return answered === total ? `자소서 다 씀 ${answered}/${total}` : `자소서 ${answered}/${total}`;
}

export function weekAgenda(postings, today = todayKey()) {
  const last = shiftDay(today, agendaDays);
  const within = date => Boolean(date) && date >= today && date <= last;
  const entries = [];
  for (const item of postings) {
    const group = groupFor(item);
    if (group === 'interest' && within(item.deadline)) {
      entries.push({ kind: 'deadline', posting: item, date: item.deadline, time: item.deadlineTime || '', label: '접수 마감', ...essayProgress(item.questions) });
    }
    if (group === 'active' && within(item.nextDate)) entries.push({ kind: 'event', posting: item, date: item.nextDate, time: item.nextTime || '', label: item.nextLabel?.trim() || '다음 일정' });
  }
  return entries.sort((a, b) => `${a.date} ${a.time || '99:99'}`.localeCompare(`${b.date} ${b.time || '99:99'}`) || a.posting.organization.localeCompare(b.posting.organization, 'ko'));
}

// 교대 근무·기념일 같은 개인 일정과 공고 일정을 구분한다.
const postingPattern = /(?:^|\n)\s*(?:직무|직무명|모집\s*분야|고용\s*형태|마감|마감일|접수|접수\s*기간|접수\s*마감)\s*[:：]/;

export const isPostingEvent = event => event.source === 'local' || postingPattern.test(event.description || '') || Boolean(validUrl(event.url));

// 달력 칸에서 점 색만 보고 범례를 찾지 않아도 되게, 회사 이름 앞에 일정 종류를 짧게 붙인다.
// 내 공고: 접수 마감은 '마감', 다음 일정은 이름에서 면접·필기·발표를 골라 쓰고(모르면 '일정'). 아직 담지 않은 공고는 '공고'. 개인 일정은 붙이지 않는다.
export function calendarKindText(event) {
  if (!isPostingEvent(event)) return '';
  if (event.source !== 'local') return '공고';
  if (event.kind !== 'next') return '마감';
  const label = String(event.kindLabel || '');
  return /면접/.test(label) ? '면접' : /필기|시험|인적성|NCS|논술/i.test(label) ? '필기' : /결과|발표/.test(label) ? '발표' : '일정';
}

// 캘린더에 00:00으로 들어간 공고 일정은 대부분 '마감시각 미공개'다.
export const shownTime = event => event.time && !(event.time === '00:00' && event.source !== 'local') ? event.time : '';

export const newQuestion = (title = '', answer = '') => ({ id: uid(), title, limit: null, answer, experienceIds: [] });

// ---------- 자소서 답변 이전 기록 ----------
// 답변을 고치기 시작할 때, 고치기 전 내용을 남긴다. 계속 쓰는 동안은 historyGapMs(10분)에 한 번만 남기고,
// 문항마다 최근 historyLimit(20)개까지 둔다. 되돌릴 때도 지금 내용을 먼저 남겨, 되돌린 것을 다시 되돌릴 수 있다.
export const historyGapMs = 10 * 60_000;
export const historyLimit = 20;

export function snapshotAnswer(question, previous, now = Date.now(), { force = false } = {}) {
  const text = String(previous || '');
  if (!text.trim()) return false;
  const history = question.history ||= [];
  const last = history.at(-1);
  if (last?.answer === text) return false;
  if (!force && last && now - Date.parse(last.at) < historyGapMs) return false;
  history.push({ at: new Date(now).toISOString(), answer: text });
  if (history.length > historyLimit) history.splice(0, history.length - historyLimit);
  return true;
}

// ---------- 다른 곳에 쓴 답변 다시 쓰기 ----------
// 문항 제목을 자주 나오는 종류로 묶는다. 띄어쓰기는 무시하고, 한 문항이 여러 종류에 들 수 있다.
export const essayTopics = [
  ['지원 동기', ['동기', '지원한이유', '지원이유', '지원하게된', '선택한이유', '관심을갖게']],
  ['입사 후 포부', ['포부', '입사후', '입사하면', '비전']],
  ['성장 과정', ['성장과정', '가치관', '신념', '좌우명', '영향을받은']],
  ['성격 장단점', ['장단점', '장점', '단점', '성격']],
  ['직무 역량', ['직무', '역량', '전문성', '강점', '지식']],
  ['협업', ['협업', '협력', '팀워크', '팀으로', '팀원', '공동']],
  ['갈등 해결', ['갈등', '의견차이', '의견이다른', '설득']],
  ['문제 해결', ['문제해결', '문제를해결', '개선', '창의', '혁신']],
  ['실패·극복', ['실패', '극복', '어려움', '좌절', '위기', '한계']],
  ['고객 응대', ['고객', '민원', '서비스']],
  ['리더십', ['리더', '주도']],
  ['성실·책임감', ['성실', '책임', '끈기', '원칙']],
  ['윤리·청렴', ['윤리', '청렴', '정직', '공정']],
];

export function questionTopics(title) {
  const text = String(title || '').replace(/\s+/g, '');
  return essayTopics.filter(([, words]) => words.some(word => text.includes(word))).map(([topic]) => topic);
}

// 다른 공고의 답변 중 이 문항과 같은 종류인 것. 겹치는 종류가 많은 것, 그다음 최근에 고친 공고부터.
// 같은 종류가 하나도 없으면(문항 제목이 비었거나 낯선 문항) 다른 답변을 모두 보여 주고 matched: false로 알린다.
export function similarAnswers(postings, current, question) {
  const topics = questionTopics(question.title);
  const all = [];
  for (const posting of postings) {
    if (posting === current || posting.id === current?.id) continue;
    for (const other of posting.questions || []) {
      if (!other.answer?.trim()) continue;
      const shared = questionTopics(other.title).filter(topic => topics.includes(topic));
      all.push({ posting, question: other, shared });
    }
  }
  const recent = entry => entry.posting.updatedAt || entry.posting.deadline || '';
  const byRecent = (a, b) => recent(b).localeCompare(recent(a));
  const matched = all.filter(entry => entry.shared.length).sort((a, b) => b.shared.length - a.shared.length || byRecent(a, b));
  return matched.length ? { matched: true, topics, items: matched } : { matched: false, topics, items: all.sort(byRecent) };
}

// ---------- 면접 준비·후기 ----------
// 자주 나오는 면접 질문: 면접 준비 탭에서 눌러 바로 추가한다.
export const commonInterviewQuestions = ['1분 자기소개', '지원 동기', '입사 후 포부', '직무 관련 경험', '갈등을 해결한 경험', '마지막으로 하고 싶은 말'];

// 말하는 시간: 발표 속도(1분에 약 330자, 공백 포함) 기준 어림값
export function speakingTime(text) {
  const seconds = Math.round([...String(text || '').trim()].length / 5.5);
  if (!seconds) return '';
  return seconds < 60 ? `약 ${seconds}초` : `약 ${Math.floor(seconds / 60)}분${seconds % 60 ? ` ${seconds % 60}초` : ''}`;
}

// 후기에 적은 '받은 질문'을 한 줄에 하나씩 읽는다. 앞에 붙은 -, •, 1. 같은 표시는 뗀다.
export const askedQuestions = text => String(text || '').split('\n').map(line => line.replace(/^\s*(?:[-•·*]|\d+[.)])\s*/, '').trim()).filter(Boolean);

export const newReview = (round = '') => ({ id: uid(), round, asked: '', note: '', regret: '', createdAt: new Date().toISOString() });

// 다음 일정·진행 상태를 보고 후기 제목을 미리 채운다(예: '1차 면접 · 10월 2일').
export function reviewRound(item, formatDate) {
  const round = /면접/.test(item.nextLabel || '') ? item.nextLabel.trim() : (item.status || '').match(/^(\d차 면접)/)?.[1] || '';
  return round && item.nextDate && /면접/.test(item.nextLabel || '') ? `${round} · ${formatDate(item.nextDate)}` : round;
}

// 진행 상태에 맞는 탭을 먼저 연다: 결과를 기다리면 면접 후기, 그 밖에는 면접 준비(자소서는 자소서 탭에서 쓴다).
export const defaultDetailTab = item => item.status === '최종 결과 대기' ? 'review' : 'interview';

// 예전 자유 문서형 자소서(essay)를 '# 문항' 제목 기준으로 나눠 문항 목록으로 옮긴다.
export function essayToQuestions(markdown) {
  const text = String(markdown || '').replace(/\r\n/g, '\n').trim();
  if (!text) return [];
  const sections = []; let current = null;
  for (const line of text.split('\n')) {
    const heading = line.match(/^# (.+)$/);
    if (heading) { current = { title: heading[1].trim(), lines: [] }; sections.push(current); continue; }
    if (!current) { current = { title: '', lines: [] }; sections.push(current); }
    current.lines.push(line.replace(/^## /, ''));
  }
  return sections.map(section => newQuestion(section.title, section.lines.join('\n').replace(/\n{2,}/g, '\n').trim()));
}

// 빈 경험: 주제 키워드(빈 주제를 눌러 시작하면 붙는다) 말고는 아무것도 적지 않았다.
export const blankExperience = item => !item.name?.trim() && !item.type && !item.period && !item.role && !(item.keywords || []).some(keyword => !experienceTopics.includes(keyword)) && !item.description && !item.result && !item.detail?.trim();

// ---------- 홈: 목표·자격 ----------
// 목표 상태: todo(남은 목표) → doing(진행 중) → done(해 온 것). kind가 cert이면 완료할 때 자격 목록에 들어간다.
export const goalStatuses = [['todo', '남은 목표'], ['doing', '진행 중'], ['done', '완료']];

export const newGoal = (status = 'todo') => ({ id: uid(), title: '', kind: 'goal', status, target: '', tasks: [], progress: 0, note: '', doneAt: '', certId: '', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });

export const newCert = (name = '') => ({ id: uid(), name, score: '', acquired: '', expires: '', note: '', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });

// 진행률: 할 일이 있으면 끝낸 비율, 없으면 직접 정한 값. 완료한 목표는 100%.
export function goalProgress(goal) {
  const total = goal.tasks?.length || 0; const done = goal.tasks?.filter(task => task.done).length || 0;
  const percent = goal.status === 'done' ? 100 : total ? Math.round(done / total * 100) : Math.max(0, Math.min(100, Math.round(Number(goal.progress) || 0)));
  return { done, total, percent };
}

// 자격증 목표 이름에서 자격 이름과 점수·등급을 나눈다. '토익스피킹 IH 취득' → { name: '토익스피킹', score: 'IH' }
export function splitCertTitle(title) {
  const text = String(title || '').trim().replace(/\s*(취득|합격|따기|달성)$/, '').trim();
  const match = text.match(/^(.+?)\s+(\d{2,3}\s*점(?:\s*이상)?|\d급|[1-9]\s*급|IH|IM[1-3]?|IL|AL|NH|NM|NL|Lv\.?\s*\d|Level\s*\d)$/i);
  return match ? { name: match[1].trim(), score: match[2].replace(/\s*이상$/, '').replace(/\s+/g, '') } : { name: text, score: '' };
}

// 어학 성적은 보통 2년 동안 유효하다.
export const isLanguageTest = name => /토익|toeic|오픽|opic|텝스|teps|토플|toefl|아이엘츠|ielts|지텔프|g-?telp|jpt|hsk|flex/i.test(String(name || ''));

export function addMonths(month, count) {
  const [year, value] = String(month || '').split('-').map(Number);
  if (!year || !value) return '';
  const date = new Date(year, value - 1 + count, 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

// 자격 취득·유효기간 달을 'YYYY-MM'으로 맞춘다. '2026.3', '2026년 3월', '2026-03' 모두 받는다. 알아볼 수 없으면 ''.
export function normalizeMonth(value) {
  const match = String(value || '').match(/(\d{4})\D{0,3}(\d{1,2})/);
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 12) return '';
  return `${match[1]}-${match[2].padStart(2, '0')}`;
}

// 'YYYY-MM' → '10월' (올해가 아니면 '2027년 3월')
export function monthLabel(month) {
  const [year, value] = String(month || '').split('-').map(Number);
  if (!year || !value) return '';
  return year === new Date().getFullYear() ? `${value}월` : `${year}년 ${value}월`;
}

export function migrate(value) {
  if (!Array.isArray(value.goals)) value.goals = [];
  if (!Array.isArray(value.certs)) value.certs = [];
  for (const key of ['studyRoutines', 'studyBooks', 'studyLogs', 'studyTodos', 'labBlocks', 'profileEdu']) if (!Array.isArray(value[key])) value[key] = [];
  // 인적사항은 처음 한 번 기본 항목(이름·한자 이름…)으로 채운다. 지운 항목은 다시 생기지 않는다.
  if (!Array.isArray(value.profileFields)) value.profileFields = defaultProfileFields();
  // 잠깐 있던 공부 기록 형식(숫자 칸·전공 목차·오답·모의고사)은 루틴·교재로 바뀌어 지운다.
  for (const key of ['studyChapters', 'studyDays', 'studyMocks']) delete value[key];
  // 잠깐 있던 집중 루프 여러 줄 형식(lines)은 내용이 있는 첫 줄을 할 일 한 줄(body·link)로 되돌린다.
  for (const block of value.labBlocks) {
    // 실행문 여러 줄: 첫 줄은 body, 그 아래 줄은 extra(글 목록)
    if (block.extra !== undefined && !Array.isArray(block.extra)) block.extra = [];
    if (!Array.isArray(block.lines)) continue;
    const first = block.lines.find(line => line?.text?.trim() || line?.link) || block.lines[0] || {};
    block.body ??= first.text || ''; block.link ??= first.link || null;
    delete block.lines;
  }
  // 사파리(맥 앱)에서 달 입력칸이 글자 칸으로 보이던 때 적힌 날짜도 형식을 맞춘다.
  for (const cert of value.certs) {
    for (const key of ['acquired', 'expires']) if (cert[key]) cert[key] = normalizeMonth(cert[key]) || cert[key];
    for (const entry of cert.history || []) if (entry.acquired) entry.acquired = normalizeMonth(entry.acquired) || entry.acquired;
  }
  // '새 경험'만 누르고 아무것도 쓰지 않은 빈 경험은 정리한다.
  value.experiences = value.experiences.filter(item => !blankExperience(item));
  tidyProfile(value);
  for (const item of value.postings) {
    if (!Array.isArray(item.questions)) item.questions = essayToQuestions(item.essay);
    delete item.essay;
    if (!Array.isArray(item.interviewQuestions)) item.interviewQuestions = [];
    if (!Array.isArray(item.interviewReviews)) item.interviewReviews = [];
    // 진행 상태가 바뀐 날 기록(돌아보기의 '걸린 시간'). 예전 공고는 지금 상태만 날짜 없이 남긴다.
    if (!Array.isArray(item.statusLog)) item.statusLog = [{ status: item.status, at: '' }];
    for (const question of [...item.questions, ...item.interviewQuestions]) if (!Array.isArray(question.experienceIds)) question.experienceIds = [];
  }
  return value;
}

// ---------- 자소서 탭 ----------
const byDeadline = (a, b) => (a.deadline || '9999-99-99').localeCompare(b.deadline || '9999-99-99') || a.organization.localeCompare(b.organization, 'ko');
// 최근 마감 먼저. 마감일이 없는 공고는 맨 아래.
const byRecentDeadline = (a, b) => Number(!a.deadline) - Number(!b.deadline) || byDeadline(b, a);

// 쓸 곳(관심·자소서 작성 중, 마감 전) → 지원한 곳(최근 마감 먼저) → 마감 지난 관심
export function essayGroups(postings, today = todayKey()) {
  const closed = item => groupFor(item) === 'interest' && Boolean(item.deadline) && item.deadline < today;
  return [
    { key: 'writing', title: '쓸 곳', items: postings.filter(item => groupFor(item) === 'interest' && !closed(item)).sort(byDeadline) },
    { key: 'applied', title: '지원한 곳', items: postings.filter(item => groupFor(item) !== 'interest').sort(byRecentDeadline) },
    { key: 'closed', title: '마감 지남', items: postings.filter(closed).sort(byRecentDeadline) },
  ].filter(group => group.items.length);
}

// ---------- 경험 정리: 자소서에 자주 나오는 주제 ----------
// 키워드로 붙이면 주제마다 경험이 몇 개인지 보여 주고, 빈 주제를 눈에 띄게 한다.
export const experienceTopics = ['협업', '갈등 해결', '문제 해결', '실패·극복', '직무 역량', '고객 응대', '리더십', '성실·책임감'];

export const topicCounts = experiences => experienceTopics.map(topic => ({ topic, count: experiences.filter(item => (item.keywords || []).includes(topic)).length }));

// 경험 상세(마크다운)를 자소서 답변에 넣을 글로: 제목 줄(상황·행동 등)과 굵게 표시는 빼고 문단·목록만 둔다.
export const experiencePlainText = item => {
  const detail = String(item.detail || '').split('\n').filter(line => !/^#{1,2} /.test(line)).map(line => line.replace(/\*\*(.+?)\*\*/g, '$1').replace(/\*(.+?)\*/g, '$1')).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return detail || [item.description, item.result].filter(Boolean).join('\n');
};
