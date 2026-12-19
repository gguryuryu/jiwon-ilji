// 폰 비밀번호: 폰(Tailscale)으로 들어올 때만 묻는다. 이 컴퓨터에서 여는 앱은 그대로 열린다.
// 비밀번호는 scrypt로 바꾼 값만, 로그인 표(쿠키)는 sha256 값만 settings.json에 둔다.
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

export const cookieName = 'jiwon_phone';
export const sessionDays = 30;
export const minPasswordLength = 6;
const maxSessions = 20;

const derive = (password, salt) => new Promise((resolve, reject) => scrypt(String(password), salt, 32, (error, key) => error ? reject(error) : resolve(key)));

export async function hashPassword(password) {
  const salt = randomBytes(16);
  return `scrypt:${salt.toString('base64url')}:${(await derive(password, salt)).toString('base64url')}`;
}

export async function verifyPassword(password, stored) {
  const [kind, salt, hash] = String(stored || '').split(':');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64url');
  const actual = await derive(password, Buffer.from(salt, 'base64url'));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

const digest = token => createHash('sha256').update(token).digest('base64url');

// 새 로그인 표: 폰에는 token을 쿠키로 주고, 서버에는 그 해시만 남긴다. 오래된 것부터 지워 maxSessions개까지.
export function newSession(sessions = [], now = Date.now()) {
  const token = randomBytes(32).toString('base64url');
  const kept = sessions.filter(entry => now - entry.at < sessionDays * 86_400_000).slice(-(maxSessions - 1));
  return { token, sessions: [...kept, { hash: digest(token), at: now }] };
}

export function validSession(token, sessions = [], now = Date.now()) {
  if (!token) return false;
  const hash = digest(token);
  return sessions.some(entry => entry.hash === hash && now - entry.at < sessionDays * 86_400_000);
}

export function readCookie(header, name = cookieName) {
  for (const part of String(header || '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return '';
}

export const sessionCookie = token => `${cookieName}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${sessionDays * 86_400}`;

// 비밀번호를 계속 틀리면 잠깐 막는다: 5번 틀리면 1분, 그다음부터 틀릴 때마다 두 배(최대 15분).
export function createLimiter({ free = 5, baseMs = 60_000, maxMs = 15 * 60_000 } = {}) {
  let failures = 0; let lockedUntil = 0;
  return {
    waitMs: (now = Date.now()) => Math.max(0, lockedUntil - now),
    fail(now = Date.now()) {
      failures += 1;
      if (failures >= free) lockedUntil = now + Math.min(baseMs * 2 ** (failures - free), maxMs);
    },
    succeed() { failures = 0; lockedUntil = 0; },
  };
}

// 폰에서 비밀번호를 묻는 화면. 앱 파일을 하나도 읽지 않고 이 한 장으로 끝난다(로그인 전에는 다른 파일을 주지 않는다).
export function loginPage({ passwordSet }) {
  const body = passwordSet
    ? `<form id="login"><label for="password">폰 비밀번호</label><input id="password" type="password" autocomplete="current-password" required autofocus><button type="submit">열기</button><p id="message" role="alert"></p></form>`
    : '<p>아직 폰 비밀번호가 없어요.</p><p>컴퓨터의 지원일지에서 왼쪽 아래 <b>폰에서 열기</b>를 눌러 비밀번호를 먼저 정해 주세요.</p>';
  return `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>지원일지</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#151516;color:#eee;font:16px/1.6 -apple-system,BlinkMacSystemFont,'Apple SD Gothic Neo',sans-serif}main{width:min(320px,86vw)}h1{font-size:22px;margin:0 0 18px}label{display:block;margin-bottom:6px;color:#aaa;font-size:14px}input{box-sizing:border-box;width:100%;height:46px;padding:0 12px;border:1px solid #444;border-radius:10px;background:#1d1d20;color:#fff;font-size:16px}button{width:100%;height:46px;margin-top:12px;border:0;border-radius:10px;background:#3b82f6;color:#fff;font-size:16px;font-weight:600}#message{min-height:1.6em;color:#ff7b72;font-size:14px}p{color:#bbb}</style></head>
<body><main><h1>지원일지</h1>${body}</main>
<script>const form=document.getElementById('login');form&&form.addEventListener('submit',async event=>{event.preventDefault();const message=document.getElementById('message');message.textContent='';const response=await fetch('/api/phone-login',{method:'POST',headers:{'Content-Type':'application/json','X-Jiwon-Ilji':'1'},body:JSON.stringify({password:document.getElementById('password').value})}).catch(()=>null);if(response&&response.ok){location.reload();return}const result=response?await response.json().catch(()=>({})):{};message.textContent=result.error||'컴퓨터의 지원일지가 켜져 있는지 확인해 주세요.'});</script></body></html>`;
}
