import test from 'node:test';
import assert from 'node:assert/strict';
import { essayGroups } from '../js/model.js';

test('자소서 탭: 쓸 곳은 마감 가까운 순, 지원한 곳은 최근 마감 먼저(마감일 없으면 맨 아래), 마감 지난 관심은 맨 아래', () => {
  const posting = (organization, status, deadline) => ({ organization, status, deadline });
  const postings = [
    posting('가', '관심', '2026-10-20'), posting('나', '자소서 작성 중', '2026-10-08'), posting('다', '관심', ''),
    posting('사', '지원 완료', ''), posting('라', '지원 완료', '2026-09-01'), posting('마', '최종 불합격', '2026-10-01'),
    posting('바', '관심', '2026-10-01'),
  ];
  const groups = essayGroups(postings, '2026-10-07');
  assert.deepEqual(groups.map(group => [group.key, group.items.map(item => item.organization).join('')]), [['writing', '나가다'], ['applied', '마라사'], ['closed', '바']]);
  assert.deepEqual(essayGroups([posting('가', '관심', '')], '2026-10-07').map(group => group.key), ['writing']);
});

test('경험 정리: 주제별 경험 수, 주제 키워드만 있는 경험은 빈 경험, 답변에 넣을 글', async () => {
  const { topicCounts, blankExperience, experiencePlainText } = await import('../js/model.js');
  const experiences = [{ keywords: ['협업', '갈등 해결'] }, { keywords: ['협업', '데이터'] }];
  assert.deepEqual(topicCounts(experiences).slice(0, 3), [{ topic: '협업', count: 2 }, { topic: '갈등 해결', count: 1 }, { topic: '문제 해결', count: 0 }]);
  assert.equal(blankExperience({ name: '', keywords: ['리더십'] }), true);
  assert.equal(blankExperience({ name: '', keywords: ['데이터'] }), false);
  const detail = '## 상황\n\n동아리에서 **역할**이 겹쳤다.\n\n## 과제\n\n## 행동\n\n- 표로 정리\n- 점검 회의';
  assert.equal(experiencePlainText({ detail }), '동아리에서 역할이 겹쳤다.\n\n- 표로 정리\n- 점검 회의');
  assert.equal(experiencePlainText({ detail: '## 상황', description: '요약', result: '배포' }), '요약\n배포');
});

test('D-day: 오늘·앞으로는 남은 날(사흘 안이면 강조), 지났거나 날짜가 없으면 비움', async () => {
  const { dDay, dateKey } = await import('../js/util.js');
  const after = days => { const date = new Date(); date.setDate(date.getDate() + days); return dateKey(date); };
  assert.deepEqual([0, 3, 4, -1].map(days => dDay(after(days))), [{ text: '오늘', soon: true }, { text: 'D-3', soon: true }, { text: 'D-4', soon: false }, { text: '', soon: false }]);
  assert.equal(dDay('').text, '');
});

test('지원 현황: 마감 지난 관심 공고만 별도 그룹으로 보여 주고 상태는 보존한다', async () => {
  const { postingGroup } = await import('../js/model.js');
  const items = [
    { status: '관심', deadline: '2026-10-27' },
    { status: '자소서 작성 중', deadline: '2026-10-27' },
    { status: '관심', deadline: '2026-10-28' },
    { status: '관심', deadline: '' },
    { status: '지원 완료', deadline: '2026-10-27' },
    { status: '최종 불합격', deadline: '2026-10-27' },
  ];
  const before = structuredClone(items);
  assert.deepEqual(items.map(item => postingGroup(item, '2026-10-28')), ['closed-interest', 'closed-interest', 'interest', 'interest', 'active', 'done']);
  assert.deepEqual(items, before);
});

test('자소서 다시 쓰기: 문항 종류를 띄어쓰기와 상관없이 묶고, 다른 기업의 같은 종류 답변을 겹치는 종류가 많은 순으로 찾는다', async () => {
  const { questionTopics, similarAnswers } = await import('../js/model.js');
  assert.deepEqual(questionTopics('우리 공사에 지원한 이유와 입사 후 포부를 기술해 주십시오'), ['지원 동기', '입사 후 포부']);
  assert.deepEqual(questionTopics('팀원과의 의견 차이를 해결한 경험'), ['협업', '갈등 해결']);
  assert.deepEqual(questionTopics(''), []);
  assert.deepEqual(questionTopics('한국남부발전에 지원한 동기를 작성해 주십시오.'), ['지원 동기']);
  const q = (title, answer) => ({ id: title, title, answer, limit: null, experienceIds: [] });
  const current = { id: 'now', questions: [q('지원동기 및 입사 후 포부', '')] };
  const postings = [
    current,
    { id: 'a', updatedAt: '2026-10-01', questions: [q('지원 동기', '가 답변'), q('성장 과정', '나 답변')] },
    { id: 'b', updatedAt: '2026-11-01', questions: [q('지원한 이유와 포부', 'B 답변'), q('지원 동기', '   ')] },
  ];
  const found = similarAnswers(postings, current, current.questions[0]);
  assert.equal(found.matched, true);
  assert.deepEqual(found.items.map(entry => entry.question.answer), ['B 답변', '가 답변']);
  const unknown = similarAnswers(postings, current, q('자유 주제', ''));
  assert.equal(unknown.matched, false);
  assert.deepEqual(unknown.items.map(entry => entry.question.answer), ['B 답변', '가 답변', '나 답변']);
});

test('자소서 이전 기록: 고치기 시작할 때 전 내용을 10분에 한 번 남기고, 같은 내용·빈 답변은 남기지 않으며 20개까지 둔다', async () => {
  const { snapshotAnswer, historyGapMs, historyLimit } = await import('../js/model.js');
  const question = { answer: '' };
  const start = Date.parse('2026-12-01T09:00:00Z');
  assert.equal(snapshotAnswer(question, '', start), false);
  assert.equal(snapshotAnswer(question, '첫 답변', start), true);
  assert.equal(snapshotAnswer(question, '조금 고침', start + 60_000), false, '10분 안에는 하나만');
  assert.equal(snapshotAnswer(question, '조금 고침', start + historyGapMs), true);
  assert.equal(snapshotAnswer(question, '조금 고침', start + historyGapMs * 3), false, '마지막 기록과 같으면 남기지 않는다');
  assert.equal(snapshotAnswer(question, '되돌리기 전', start + historyGapMs + 1000, { force: true }), true, '되돌릴 때는 시간과 상관없이');
  assert.deepEqual(question.history.map(entry => entry.answer), ['첫 답변', '조금 고침', '되돌리기 전']);
  for (let index = 0; index < 30; index++) snapshotAnswer(question, `답변 ${index}`, start + historyGapMs * (index + 5));
  assert.equal(question.history.length, historyLimit);
  assert.equal(question.history.at(-1).answer, '답변 29');
});
