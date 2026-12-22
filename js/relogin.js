// 폰에서 쓰는 도중 로그인이 풀렸을 때(30일이 지났거나 컴퓨터에서 비밀번호를 바꿈):
// 화면을 새로 고치면 아직 저장하지 못한 글이 사라지므로, 이 화면 위에서 비밀번호를 다시 받고 이어서 저장한다.
import { showToast } from './ui.js';

let dialog = null;
let afterLogin = () => {};

function build() {
  dialog = document.createElement('dialog');
  dialog.id = 'relogin-dialog'; dialog.className = 'form-dialog';
  dialog.setAttribute('aria-labelledby', 'relogin-title');
  dialog.innerHTML = `<form>
      <div class="dialog-top"><h2 id="relogin-title">폰 비밀번호를 다시 입력해 주세요</h2></div>
      <p class="dialog-description">로그인이 풀려서 저장을 잠시 멈췄어요. 쓰던 내용은 이 화면에 그대로 있고, 비밀번호를 입력하면 이어서 저장해요.</p>
      <div class="form-grid"><label class="full">폰 비밀번호 <input name="password" type="password" autocomplete="current-password" required></label></div>
      <p class="field-help error" role="alert" hidden></p>
      <div class="dialog-actions"><span class="dialog-spacer"></span><button type="button" class="secondary-button" data-later>나중에</button><button type="submit" class="primary-button">이어서 저장</button></div>
    </form>`;
  document.body.append(dialog);
  dialog.querySelector('[data-later]').addEventListener('click', () => dialog.close());
  dialog.querySelector('form').addEventListener('submit', login);
}

async function login(event) {
  event.preventDefault();
  const input = dialog.querySelector('input'); const error = dialog.querySelector('[role="alert"]'); const submit = dialog.querySelector('[type="submit"]');
  error.hidden = true; submit.disabled = true;
  const response = await fetch('/api/phone-login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Jiwon-Ilji': '1' }, body: JSON.stringify({ password: input.value }) }).catch(() => null);
  submit.disabled = false;
  if (!response?.ok) {
    error.textContent = (await response?.json().catch(() => null))?.error || '컴퓨터의 지원일지가 켜져 있는지 확인해 주세요.';
    error.hidden = false; input.select(); return;
  }
  input.value = ''; dialog.close();
  afterLogin();
}

function open() {
  dialog.querySelector('[role="alert"]').hidden = true;
  dialog.showModal(); dialog.querySelector('input').focus();
}

// 처음에는 바로 묻고, '나중에'를 누른 뒤에는 쓰는 것을 막지 않도록 알림으로만 알려 준다.
export function askPhonePassword(done) {
  afterLogin = done;
  if (dialog?.open) return;
  if (dialog) { showToast('아직 저장하지 못했어요. 폰 비밀번호가 필요해요.', { label: '비밀번호 입력', run: open }); return; }
  build(); open();
}
