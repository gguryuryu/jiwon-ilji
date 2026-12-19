import test from 'node:test';
import assert from 'node:assert/strict';
import { askedInInterviews, documentWait, funnel, logStatusChanges, passRateBy } from '../js/insights-model.js';

test('돌아보기: 진행 상태가 바뀐 날을 남기고, 오늘 바꾼 것을 바로 되돌리면 기록도 지운다', () => {
  const item = { status: '지원 완료', statusLog: [{ status: '관심', at: '' }] };
  assert.equal(logStatusChanges([item], '2026-12-01'), true);
  assert.deepEqual(item.statusLog.at(-1), { status: '지원 완료', at: '2026-12-01' });
  assert.equal(logStatusChanges([item], '2026-12-01'), false);
  item.status = '관심';
  logStatusChanges([item], '2026-12-01');
  assert.deepEqual(item.statusLog, [{ status: '관심', at: '' }]);
  const fresh = { status: '관심' };
  logStatusChanges([fresh], '2026-12-02');
  assert.deepEqual(fresh.statusLog, [{ status: '관심', at: '2026-12-02' }]);
});

test('돌아보기: 지원 흐름은 관심·포기를 빼고, 직무별 서류 통과율은 결과가 나온 곳만 센다', () => {
  const p = (status, role) => ({ status, role });
  const postings = [p('관심', '사무'), p('지원 포기', '사무'), p('서류 심사 중', '사무'), p('서류 불합격', '사무'), p('1차 면접 예정', '사무'), p('최종 합격', '전산'), p('필기 불합격', '')];
  assert.deepEqual(funnel(postings).map(step => step.count), [5, 3, 2, 1]);
  const byRole = passRateBy(postings, 'role');
  assert.deepEqual(byRole.map(row => [row.name, row.applied, row.result?.passed, row.result?.decided]), [['사무', 3, 1, 2], ['적지 않음', 1, 1, 1], ['전산', 1, 1, 1]]);
});

test('돌아보기: 마감부터 서류 결과까지 걸린 날은 날짜를 아는 기록만, 면접 질문은 같은 질문끼리 묶는다', () => {
  const postings = [
    { deadline: '2026-11-01', statusLog: [{ status: '지원 완료', at: '' }, { status: '필기 전형 예정', at: '2026-11-11' }] },
    { deadline: '2026-11-01', statusLog: [{ status: '서류 불합격', at: '2026-11-21' }] },
    { deadline: '2026-11-01', statusLog: [{ status: '서류 불합격', at: '' }] },
  ];
  assert.deepEqual(documentWait(postings), { count: 2, average: 15, shortest: 10, longest: 20 });
  assert.equal(documentWait([{ deadline: '', statusLog: [] }]), null);
  const asked = askedInInterviews([
    { organization: '가', interviewReviews: [{ asked: '- 지원 동기는?\n- 갈등을 해결한 경험' }] },
    { organization: '나', interviewReviews: [{ asked: '지원 동기는' }] },
  ]);
  assert.equal(asked.total, 3);
  assert.deepEqual(asked.questions[0], { text: '지원 동기는?', count: 2, organizations: ['가', '나'] });
  assert.deepEqual(asked.topics, [{ topic: '지원 동기', count: 2 }, { topic: '갈등 해결', count: 1 }]);
});
