// 폰에서 열기: 이 컴퓨터의 Tailscale 주소를 QR 코드로 보여 준다. 연결(tailscale serve)이 꺼져 있으면 버튼으로 켠다.
// 서버가 tailscale 명령으로 상태를 알려 준다(server.mjs의 phoneStatus). 이 창은 컴퓨터에서 연 앱에서만 쓴다.
import { $ } from './dom.js';
import { qrSvg } from './qr.js';
import { showToast } from './ui.js';
import { copyText, escapeHtml, icon } from './util.js';

const button = $('#phone-button');
const dialog = $('#phone-dialog');
const body = $('#phone-body');
const headers = { 'X-Jiwon-Ilji': '1' };

// 폰(Tailscale 주소)에서 연 화면에서는 이 버튼이 필요 없다.
if (!/^(?:127\.0\.0\.1|localhost)$/.test(location.hostname)) button.hidden = true;

const retry = (label = '다시 확인') => `<div class="dialog-actions"><span class="dialog-spacer"></span><button type="button" class="secondary-button" data-phone="check">${label}</button></div>`;
const phoneSteps = `<ol class="steps">
  <li>폰에 <strong>Tailscale</strong> 앱을 설치하고, 이 컴퓨터와 <strong>같은 계정</strong>으로 로그인해 연결을 켜요.</li>
  <li>폰 카메라로 아래 QR 코드를 찍어 열고, 처음 한 번 <strong>폰 비밀번호</strong>를 입력해요.</li>
  <li>열린 화면에서 <strong>공유 → 홈 화면에 추가</strong>를 누르면 앱처럼 쓸 수 있어요.</li>
</ol>`;

// 폰에서 열 때만 묻는 비밀번호. 이 컴퓨터에서 여는 앱은 묻지 않는다.
const passwordForm = set => `<form class="phone-password" data-phone-form>
    <label>${set ? '새 폰 비밀번호' : '폰 비밀번호'} <input type="password" name="password" minlength="6" maxlength="200" autocomplete="new-password" required placeholder="6자 이상"></label>
    <button type="submit" class="primary-button">${set ? '바꾸기' : '정하기'}</button>
    <p class="field-help error" data-phone-error hidden></p>
  </form>`;

function view(status) {
  if (status.state === 'loading') return '<p class="dialog-description">Tailscale 상태를 확인하는 중…</p>';
  if (status.state === 'missing') return `<p class="dialog-description">폰에서 이 앱을 열려면 이 컴퓨터와 폰에 <strong>Tailscale</strong>이 있어야 해요. 내 기기끼리만 통하는 암호화된 길을 만들어 주는 무료 앱이에요.</p>
    <ol class="steps"><li><a href="https://tailscale.com/download" target="_blank" rel="noopener noreferrer">tailscale.com/download</a>에서 이 컴퓨터용 Tailscale을 설치해요.</li><li>Tailscale을 열어 로그인해요(구글 계정 등).</li><li>아래 <strong>다시 확인</strong>을 눌러요.</li></ol>
    <p class="field-help">맥에서 설치했는데도 이 화면이 나오면 Tailscale 설정에서 명령줄 도구(CLI)를 설치해 주세요.</p>${retry()}`;
  if (status.state === 'stopped') return `<p class="dialog-description">Tailscale이 꺼져 있거나 아직 로그인하지 않았어요. 메뉴 막대(윈도우는 작업 표시줄)의 Tailscale을 켜고 로그인한 뒤 <strong>다시 확인</strong>을 눌러 주세요.</p>${retry()}`;
  if (status.state === 'busy') return `<p class="dialog-description">이 컴퓨터의 Tailscale 주소(<code>${escapeHtml(status.url)}</code>)를 이미 다른 프로그램(<code>${escapeHtml(status.proxy)}</code>)이 쓰고 있어요. 그 설정을 덮어쓰지 않으려고 여기서 멈췄어요.</p>
    <p class="field-help">그 설정이 필요 없으면 터미널에서 <code>tailscale serve reset</code>을 실행한 뒤 다시 확인해 주세요.</p>${retry()}`;
  if (status.state === 'approve') return `<p class="dialog-description">처음 한 번은 Tailscale 관리 화면에서 <strong>HTTPS 사용을 허용</strong>해야 해요.</p>
    <ol class="steps"><li><a href="${escapeHtml(status.link)}" target="_blank" rel="noopener noreferrer">이 링크</a>를 열어 허용해요.</li><li>돌아와서 <strong>폰 연결 켜기</strong>를 다시 눌러요.</li></ol>
    <div class="dialog-actions"><span class="dialog-spacer"></span><button type="button" class="primary-button" data-phone="serve">폰 연결 켜기</button></div>`;
  if (status.state === 'off') return `<p class="dialog-description">Tailscale은 준비됐어요. <strong>폰 연결 켜기</strong>를 누르면 내 Tailscale 기기에서만 열리는 주소가 생겨요. 인터넷 전체에 공개되지는 않아요.</p>
    ${status.error ? `<p class="field-help error">${escapeHtml(status.error)}</p>` : ''}
    <div class="dialog-actions"><span class="dialog-spacer"></span><button type="button" class="primary-button" data-phone="serve">폰 연결 켜기</button></div>`;
  if (status.state === 'ready' && !status.passwordSet) return `<p class="dialog-description">폰 연결은 켜졌어요. 폰에서 열 때 물어볼 <strong>폰 비밀번호</strong>를 먼저 정해 주세요. 이 컴퓨터에서 열 때는 묻지 않아요.</p>
    ${passwordForm(false)}
    <p class="field-help">비밀번호를 정하기 전에는 폰에서 열리지 않아요. 같은 Tailscale 계정에 묶인 다른 기기가 인적사항을 그냥 열어 보지 못하게 하려는 거예요.</p>`;
  if (status.state === 'ready') return `${phoneSteps}
    <div class="phone-qr">${qrSvg(status.url, { label: `${status.url} 주소 QR 코드` })}</div>
    <div class="phone-url"><code>${escapeHtml(status.url)}</code><button type="button" class="secondary-button" data-phone="copy" data-url="${escapeHtml(status.url)}">${icon('copy')}주소 복사</button></div>
    <p class="field-help">이 컴퓨터가 켜져 있고 지원일지가 열려 있을 때만 폰에서 열려요. 폰과 컴퓨터는 같은 기록을 함께 써요.</p>
    <details class="phone-password-change"><summary>폰 비밀번호 바꾸기</summary><p class="field-help">바꾸면 이미 열어 둔 폰에서도 새 비밀번호를 다시 입력해야 해요.</p>${passwordForm(true)}</details>`;
  return `<p class="dialog-description">${escapeHtml(status.error || '상태를 확인하지 못했어요.')}</p>${retry()}`;
}

let busy = false;

async function load(path, options) {
  if (busy) return; busy = true;
  body.innerHTML = view({ state: 'loading' });
  try {
    const response = await fetch(path, { ...options, headers });
    const result = await response.json().catch(() => ({}));
    body.innerHTML = view(response.ok ? result : { state: 'error', error: result.error });
  } catch {
    body.innerHTML = view({ state: 'error', error: '앱 서버에 연결하지 못했어요.' });
  } finally { busy = false; }
}

button.addEventListener('click', () => { dialog.showModal(); load('/api/phone'); });

body.addEventListener('submit', async event => {
  const form = event.target.closest('[data-phone-form]'); if (!form) return;
  event.preventDefault();
  const error = form.querySelector('[data-phone-error]'); error.hidden = true;
  const response = await fetch('/api/phone/password', { method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ password: form.elements.password.value }) }).catch(() => null);
  if (!response?.ok) { error.textContent = (await response?.json().catch(() => ({})))?.error || '저장하지 못했어요. 다시 눌러 주세요.'; error.hidden = false; return; }
  showToast('폰 비밀번호를 정했어요. 폰에서 처음 열 때 입력해 주세요.');
  load('/api/phone');
});

body.addEventListener('click', async event => {
  const control = event.target.closest('[data-phone]'); if (!control) return;
  const action = control.dataset.phone;
  if (action === 'check') load('/api/phone');
  if (action === 'serve') load('/api/phone/serve', { method: 'POST' });
  if (action === 'copy') showToast(await copyText(control.dataset.url) ? '주소를 복사했어요.' : '복사하지 못했어요. 주소를 직접 골라 복사해 주세요.');
});
