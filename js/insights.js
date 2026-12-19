// 돌아보기: 지원 흐름, 직무·고용형태별 서류 통과율, 서류 결과까지 걸린 날, 면접에서 받은 질문
import { main } from './dom.js';
import { askedInInterviews, documentWait, funnel, passRateBy } from './insights-model.js';
import { documentRateMinimum } from './model.js';
import { navTo } from './router.js';
import { data, view } from './state.js';
import { escapeHtml as esc, icon } from './util.js';

const header = '<header class="page-header"><h1 class="page-title">돌아보기</h1><p class="page-description">지금까지의 지원 기록으로 어디서 통과하고 어디서 막히는지 봐요.</p></header>';

// 결과가 적으면 비율이 크게 흔들리므로, 지원 현황의 서류 통과율과 같은 기준(documentRateMinimum곳) 전에는 곳 수만.
const rateText = result => !result ? '<span class="faint">결과 없음</span>' : result.rate === null ? `${result.passed}/${result.decided}곳` : `<strong>${result.rate}%</strong> <span class="faint">${result.passed}/${result.decided}</span>`;

function funnelHtml(steps) {
  const top = steps[0].count || 1;
  return `<section class="insight-card insight-funnel"><h2>지원 흐름</h2>
    <ol class="funnel">${steps.map((step, index) => {
      const previous = steps[index - 1]?.count;
      const share = index && previous >= documentRateMinimum ? `<span class="funnel-share">앞 단계의 ${Math.round(step.count / previous * 100)}%</span>` : '';
      return `<li><span class="funnel-label">${step.label}</span><span class="funnel-bar"><span style="width:${Math.max(step.count / top * 100, step.count ? 2 : 0)}%"></span></span><span class="funnel-count">${step.count}곳</span>${share}</li>`;
    }).join('')}</ol>
    <p class="insight-note">비율은 앞 단계가 ${documentRateMinimum}곳 이상일 때부터 보여 줘요. 마감이 지나 아직 결과가 없는 곳도 '지원'에 들어가요.</p></section>`;
}

function rateTableHtml(title, rows) {
  if (!rows.length) return '';
  return `<section class="insight-card"><h2>${title}별 서류 통과</h2>
    <table class="insight-table"><thead><tr><th scope="col">${title}</th><th scope="col">지원</th><th scope="col">서류 통과</th></tr></thead>
    <tbody>${rows.map(row => `<tr><td>${esc(row.name)}</td><td>${row.applied}곳</td><td>${rateText(row.result)}</td></tr>`).join('')}</tbody></table></section>`;
}

function waitHtml(wait) {
  const body = wait
    ? `<p class="insight-big"><strong>${wait.average}일</strong> <span class="faint">평균</span></p><p class="insight-note">마감부터 서류 결과까지 · ${wait.count}곳 기준${wait.count > 1 ? ` · 가장 빨랐던 곳 ${wait.shortest}일, 가장 늦었던 곳 ${wait.longest}일` : ''}</p>`
    : '<p class="insight-note">진행 상태를 서류 통과나 불합격으로 바꾸면 그날을 기록해, 마감부터 결과까지 며칠 걸렸는지 보여 줘요. 이 기록은 이번 업데이트부터 쌓여요.</p>';
  return `<section class="insight-card"><h2>서류 결과까지 걸린 날</h2>${body}</section>`;
}

function askedHtml(asked) {
  const body = asked.total
    ? `${asked.topics.length ? `<div class="insight-topics">${asked.topics.map(entry => `<span class="tag tag-gray">${esc(entry.topic)} ${entry.count}</span>`).join('')}</div>` : ''}
      <ol class="insight-asked">${asked.questions.slice(0, 12).map(entry => `<li><span>${esc(entry.text)}</span>${entry.count > 1 ? `<span class="asked-count">${entry.count}번</span>` : ''}<span class="faint">${esc(entry.organizations.join(', '))}</span></li>`).join('')}</ol>
      ${asked.questions.length > 12 ? `<p class="insight-note">그 밖에 ${asked.questions.length - 12}개 질문</p>` : ''}`
    : '<p class="insight-note">공고 상세의 면접 후기에 받은 질문을 적으면, 여기서 자주 나온 질문과 종류를 모아 보여 줘요.</p>';
  return `<section class="insight-card insight-wide"><h2>면접에서 받은 질문${asked.total ? ` <span class="faint">${asked.total}개</span>` : ''}</h2>${body}</section>`;
}

main.addEventListener('click', event => { if (view === 'insights' && event.target.closest('[data-insight-go]')) navTo('postings'); });

export function renderInsights() {
  main.className = 'database-page insights-page';
  const steps = funnel(data.postings);
  if (!steps[0].count) {
    main.innerHTML = `${header}<div class="empty-state"><h2>아직 지원한 곳이 없어요</h2><p>지원 현황에서 진행 상태를 '지원 완료' 이후로 바꾼 공고가 생기면 여기서 돌아볼 수 있어요.</p><div class="empty-actions"><button type="button" class="secondary-button" data-insight-go>${icon('briefcase')}지원 현황으로</button></div></div>`;
    return;
  }
  main.innerHTML = `${header}<div class="insight-grid">
    ${funnelHtml(steps)}
    ${waitHtml(documentWait(data.postings))}
    ${rateTableHtml('직무', passRateBy(data.postings, 'role'))}
    ${rateTableHtml('고용형태', passRateBy(data.postings, 'employmentType'))}
    ${askedHtml(askedInInterviews(data.postings))}
  </div>`;
}
