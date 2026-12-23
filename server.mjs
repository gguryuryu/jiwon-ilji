import http from 'node:http';
import { readFile, writeFile, rename, mkdir, rm, readdir, copyFile } from 'node:fs/promises';
import { basename, dirname, join, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lookup } from 'node:dns/promises';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { privateAddress, decode, meta, jobPosting, decodedHtml, normalizedDate, normalizedTime, normalizedEmployment, cleanOrganization, pageTitleParts, roleFromTitle, jobAlioFields, textDeadline, pageText, parseEventFields } from './lib/parse.mjs';
import { createUpdater } from './lib/update.mjs';
import { AlioError, fetchAlioPostings } from './lib/alio.mjs';
import { prepareStorage } from './lib/storage.mjs';
import { createLimiter, hashPassword, loginPage, minPasswordLength, newSession, readCookie, sessionCookie, validSession, verifyPassword } from './lib/phone-auth.mjs';

const root = dirname(fileURLToPath(import.meta.url));
// 기록 자리는 포트를 잡은 뒤 openStorage()가 정한다(예전 버전의 기록을 옮기는 일도 그때 한다). 그 전에는 요청을 처리하지 않는다.
let dataPath; let settingsPath; let backupDir; let filesDir;
let storageNotice = null; // 화면에 한 번 알릴 일(lib/storage.mjs)
let storageReady; // openStorage()가 끝나면 풀리는 약속
const port = Number(process.env.PORT || 4173);
const empty = { version: 1, postings: [], experiences: [], calendarEvents: [] };
const pullUpdate = createUpdater(root);
let updateTask = null;
let alioCache = null; // { key, at, items }

// Node.js가 너무 오래된 버전이면 알 수 없는 오류 대신 안내하고 끝낸다.
if (Number(process.versions.node.split('.')[0]) < 22) {
  console.error(`Node.js ${process.versions.node}이(가) 설치되어 있어요. 지원일지는 Node.js 22 이상이 필요합니다. https://nodejs.org 에서 LTS 버전을 설치해 주세요.`);
  process.exit(1);
}

async function openStorage() {
  if (process.env.JOB_TRACKER_DATA_PATH) dataPath = resolve(process.env.JOB_TRACKER_DATA_PATH);
  else {
    const { dir, notice } = await prepareStorage(root);
    dataPath = join(dir, 'job-search.json'); storageNotice = notice;
  }
  const dir = dirname(dataPath);
  settingsPath = join(dir, 'settings.json'); backupDir = join(dir, 'backups'); filesDir = join(dir, 'files');
}

async function loadData() {
  try { return JSON.parse(await readFile(dataPath, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return empty;
    throw error;
  }
}

// 저장은 한 번에 하나씩 처리한다. 동시에 들어온 요청이 같은 파일을 덮어쓰며 부딪히지 않게 한다.
let writeChain = Promise.resolve();
function serialized(task) {
  const run = writeChain.then(task, task);
  writeChain = run.catch(() => {});
  return run;
}

// 파일을 바로 덮어쓰지 않고, 겹치지 않는 이름의 임시 파일에 먼저 쓴 뒤 바꿔 끼운다.
async function writeAtomic(path, text, options = 'utf8') {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, text, options);
  // 윈도우에서는 백신·OneDrive가 파일을 잠깐 붙잡고 있어 이름 바꾸기가 실패할 때가 있다. 잠시 뒤 몇 번 더 시도한다.
  for (let attempt = 0; ; attempt++) {
    try { await rename(temporary, path); return; }
    catch (error) {
      if (attempt >= 8 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) { await rm(temporary, { force: true }).catch(() => {}); throw error; }
      await new Promise(resolve => setTimeout(resolve, 50 * 2 ** Math.min(attempt, 4)));
    }
  }
}

class ConflictError extends Error {
  constructor(current) { super('다른 창에서 먼저 저장한 내용이 있습니다.'); this.current = current; }
}

// 보낸 쪽이 알고 있던 판(revision)이 지금 파일의 판과 다르면, 예전 내용으로 덮어쓰지 않고 거절한다.
function saveData(value) {
  return serialized(async () => {
    if (!value || value.version !== 1 || !Array.isArray(value.postings) || !Array.isArray(value.experiences) || !Array.isArray(value.calendarEvents)) {
      throw new Error('저장할 데이터 형식이 올바르지 않습니다.');
    }
    const current = await loadData();
    const currentRevision = current.revision || 0;
    if ((value.revision || 0) !== currentRevision) throw new ConflictError(current);
    const next = { ...value, revision: currentRevision + 1 };
    await backupData();
    await writeAtomic(dataPath, JSON.stringify(next, null, 2));
    return next.revision;
  });
}

// ---------- 자동 백업 ----------
// 저장으로 덮어쓰기 전에 지금 파일을 backups/ 에 복사해 둔다. 잘못된 저장 한 번으로 기록이 통째로 사라지지 않게 한다.
// 글을 쓰는 동안에는 저장이 자주 일어나므로 backupMs(기본 10분)에 한 번만 남긴다.
// 최근 backupKeep개(기본 12개, 약 2시간 분량)와, 그보다 오래된 것은 날짜마다 마지막 하나씩 backupDays일(기본 30일) 동안 둔다.
const backupMs = Number(process.env.JIWON_BACKUP_MS ?? 600_000);
const backupKeep = 12;
const backupDays = 30;
const backupPattern = /^job-search-(\d{4}-\d{2}-\d{2})_(\d{6})(?:-\d+)?\.json$/;
let lastBackupAt = null;

const pad = number => String(number).padStart(2, '0');
function backupName(date) {
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `job-search-${day}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}.json`;
}

async function backupNames() {
  return (await readdir(backupDir).catch(() => [])).filter(name => backupPattern.test(name)).sort();
}

function backupsToRemove(names, today = new Date()) {
  const sorted = [...names].sort();
  const keep = new Set(sorted.slice(-backupKeep));
  const oldest = new Date(today); oldest.setDate(oldest.getDate() - backupDays);
  const oldestDay = backupName(oldest).match(backupPattern)[1];
  const lastOfDay = new Map();
  for (const name of sorted) lastOfDay.set(name.match(backupPattern)[1], name);
  for (const [day, name] of lastOfDay) if (day >= oldestDay) keep.add(name);
  return sorted.filter(name => !keep.has(name));
}

// 백업이 실패해도 저장은 계속한다(백업 때문에 기록을 못 남기면 안 된다).
async function backupData() {
  try {
    const now = new Date();
    if (lastBackupAt === null) {
      const latest = (await backupNames()).at(-1)?.match(backupPattern);
      lastBackupAt = latest ? new Date(`${latest[1]}T${latest[2].slice(0, 2)}:${latest[2].slice(2, 4)}:${latest[2].slice(4)}`).getTime() : 0;
    }
    if (now.getTime() - lastBackupAt < backupMs) return;
    await mkdir(backupDir, { recursive: true });
    const names = await backupNames();
    let name = backupName(now);
    for (let index = 2; names.includes(name); index++) name = backupName(now).replace('.json', `-${index}.json`);
    await copyFile(dataPath, join(backupDir, name));
    lastBackupAt = now.getTime();
    for (const old of backupsToRemove([...names, name], now)) await rm(join(backupDir, old), { force: true });
  } catch (error) {
    if (error.code !== 'ENOENT') console.error(`자동 백업을 남기지 못했어요: ${error.message}`);
  }
}

// 구글 캘린더 비공개 iCal 주소는 비밀번호처럼 다뤄야 하므로 백업 파일(job-search.json)과 분리해 둔다.
async function loadSettings() {
  try { return JSON.parse(await readFile(settingsPath, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

function saveSettings(value) {
  return serialized(() => writeAtomic(settingsPath, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 }));
}

function googleIcalUrl(raw) {
  let url;
  try { url = new URL(String(raw || '').trim()); } catch { url = null; }
  if (!url || url.protocol !== 'https:' || url.hostname !== 'calendar.google.com' || !url.pathname.startsWith('/calendar/ical/') || !url.pathname.endsWith('.ics')) {
    throw new Error('구글 캘린더의 "iCal 형식의 비공개 주소"를 붙여 넣어 주세요. https://calendar.google.com/calendar/ical/… 로 시작합니다.');
  }
  return url.href;
}

async function fetchGoogleCalendar(raw) {
  let url = await publicHttps(raw);
  let response;
  for (let index = 0; index < 4; index++) {
    response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(15_000) });
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    url = await publicHttps(new URL(response.headers.get('location'), url).href);
  }
  if (response.status === 404) throw new Error('캘린더 주소를 찾지 못했습니다. 비공개 주소를 재설정했다면 새 주소로 다시 연결해 주세요.');
  if (!response.ok) throw new Error(`구글 캘린더를 읽지 못했습니다 (${response.status}).`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > 15_000_000) throw new Error('캘린더 파일이 너무 큽니다.');
  const text = bytes.toString('utf8');
  if (!text.includes('BEGIN:VCALENDAR')) throw new Error('캘린더 형식의 응답이 아닙니다. 주소를 다시 확인해 주세요.');
  return text;
}

function sendJson(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(data));
}

// 기록 전체를 한 번에 저장하므로 기록이 커져도 저장이 막히지 않게 넉넉히 받는다(다른 요청은 작다).
async function readBody(request, limit = 5_000_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('저장할 내용이 너무 큽니다.'), { status: 413 });
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function publicHttps(raw) {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || url.port) throw new Error('공개 HTTPS 공고 링크만 읽을 수 있습니다.');
  const addresses = await lookup(url.hostname, { all: true });
  if (!addresses.length || addresses.some(item => privateAddress(item.address))) throw new Error('공개 공고 링크만 읽을 수 있습니다.');
  return url;
}

async function fetchPosting(url) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await fetch(url, {
        redirect: 'manual', signal: AbortSignal.timeout(10_000),
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; LocalJobTracker/1.0)' },
      });
    } catch (error) {
      if (attempt === 1) throw error;
    }
  }
}

async function preview(raw) {
  let url = await publicHttps(raw);
  let response;
  for (let index = 0; index < 4; index++) {
    response = await fetchPosting(url);
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    url = await publicHttps(new URL(response.headers.get('location'), url).href);
  }
  if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) throw new Error('이 사이트에서는 공고 정보를 자동으로 읽지 못했습니다. 직접 입력할 수 있습니다.');
  const html = decodedHtml(response, Buffer.from(await response.arrayBuffer())).slice(0, 1_500_000);
  const job = jobPosting(html);
  const title = decode(job?.title) || meta(html, 'og:title') || decode(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]);
  const values = {
    url: url.href,
    organization: decode(job?.hiringOrganization?.name),
    originalTitle: title,
    role: roleFromTitle(title),
    deadline: normalizedDate(job?.validThrough),
    deadlineTime: '',
    employmentType: normalizedEmployment(job?.employmentType),
  };
  let method = job ? 'structured' : 'title';
  if (url.hostname === 'job.alio.go.kr' && url.pathname.endsWith('/recruitview.do')) {
    Object.assign(values, jobAlioFields(html));
    method = 'job-alio';
  }
  if (!values.organization || !values.role) {
    const fromTitle = pageTitleParts(title, meta(html, 'og:site_name'));
    values.organization ||= fromTitle.organization;
    values.role ||= fromTitle.role;
  }
  values.organization = cleanOrganization(values.organization);
  if (url.hostname.endsWith('incruit.com')) {
    const closing = html.match(/<em>\s*마감\s*<\/em>[\s\S]{0,300}?<em>\s*((?:\d{4}|\d{2})[.\/-]\d{1,2}[.\/-]\d{1,2}[^<]*)<\/em>/i)?.[1];
    if (closing) { values.deadline = normalizedDate(closing) || values.deadline; values.deadlineTime = normalizedTime(closing); }
  }
  if (!values.deadline) {
    const found = textDeadline(pageText(html));
    if (found) Object.assign(values, found);
  }
  return { ...values, found: Boolean(values.organization || values.role || values.deadline), method };
}

// 일정에서 읽고, 빈칸이 남으면 공고 링크에서 채운다.
async function eventFields(event) {
  const { values, title, description } = parseEventFields(event);
  let method = values.organization && values.role ? 'event' : '';
  if ((!values.organization || !values.role) && values.url) {
    try {
      const page = await preview(values.url);
      for (const field of ['organization', 'role', 'employmentType']) if (!values[field] && page[field]) values[field] = page[field];
      if (page.url) values.url = page.url;
      method = 'link';
    } catch { /* 링크를 못 읽어도 일정에서 읽은 값은 그대로 쓴다. */ }
  }
  return { ...values, method: method || 'event', complete: Boolean(values.organization && values.role && values.deadline) };
}

const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.woff2': 'font/woff2' };
const files = { '/': 'index.html', '/index.html': 'index.html' };
// js/, css/, fonts/ 폴더의 파일만 내준다. '..' 같은 경로로 폴더 밖을 읽지 못하게 막는다.
const staticFolders = ['js', 'css', 'fonts'];
function staticFile(pathname) {
  if (files[pathname]) return join(root, files[pathname]);
  const [, folder, ...rest] = pathname.split('/');
  if (!staticFolders.includes(folder) || !rest.length || !mime[extname(pathname)]) return null;
  const filename = resolve(root, folder, ...rest.map(decodeURIComponent));
  return filename.startsWith(join(root, folder) + sep) ? filename : null;
}

// ---------- 기업별 자료 파일(공고문 등) ----------
// 기록 파일 옆 files/<id>/<원래 이름> 에 둔다. 기록(job-search.json)에는 이름·크기만 적고, 파일은 이 컴퓨터에만 있다.
const fileLimit = 50 * 1024 * 1024;
const fileIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// ---------- 폰에서 쓰기(Tailscale) ----------
// 이 컴퓨터(127.0.0.1) 말고는 이 컴퓨터의 Tailscale 이름(예: my-mac.tail1234.ts.net)으로 온 요청만 받는다.
// 폰은 `tailscale serve`가 이어 주는 https 주소로 들어온다. 이름은 tailscale 명령으로 알아내고 30초 동안 기억한다.
// 시험할 때는 JIWON_TAILNET_HOST로 이름을 정한다(빈 값이면 Tailscale을 쓰지 않음).
const loopbackHost = /^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i;
const tailscaleCommands = process.platform === 'win32'
  ? ['tailscale', 'C:\\Program Files\\Tailscale\\tailscale.exe']
  : ['tailscale', '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'];
let tailnetLookup = { at: -Infinity, name: Promise.resolve('') };

// 실행할 tailscale 명령 후보: [파일, 앞에 붙일 인자]. 시험할 때는 JIWON_TAILSCALE_SCRIPT의 가짜 명령(node 스크립트)을 쓴다.
const tailscaleCandidates = () => process.env.JIWON_TAILSCALE_SCRIPT
  ? [[process.execPath, [process.env.JIWON_TAILSCALE_SCRIPT]]]
  : tailscaleCommands.map(command => [command, []]);
let tailscaleCommand = null; // 마지막으로 실행에 성공한 후보

// tailscale 명령을 실행한다. 어느 자리에도 없으면 null.
async function runTailscale(args, timeout = 3000) {
  for (const candidate of tailscaleCommand ? [tailscaleCommand, ...tailscaleCandidates()] : tailscaleCandidates()) {
    const [file, prefix] = candidate;
    const result = await new Promise(resolve => execFile(file, [...prefix, ...args], { timeout, windowsHide: true }, (error, stdout, stderr) => resolve({ error, stdout: String(stdout || ''), stderr: String(stderr || '') })));
    if (result.error?.code === 'ENOENT') continue; // 이 자리에는 없다.
    tailscaleCommand = candidate;
    return result;
  }
  return null;
}

// tailscale status → { running, name }. 명령이 없으면 null.
async function readTailscaleStatus() {
  const result = await runTailscale(['status', '--json']);
  if (!result) return null;
  try {
    const status = JSON.parse(result.stdout);
    const running = status.BackendState === 'Running';
    return { running, name: running ? String(status.Self?.DNSName || '').replace(/\.$/, '').toLowerCase() : '' };
  } catch { return { running: false, name: '' }; }
}

async function readTailnetName() { return (await readTailscaleStatus())?.name || ''; }

function tailnetName() {
  if ('JIWON_TAILNET_HOST' in process.env) return Promise.resolve(process.env.JIWON_TAILNET_HOST.toLowerCase());
  if (Date.now() - tailnetLookup.at > 30_000) tailnetLookup = { at: Date.now(), name: readTailnetName() };
  return tailnetLookup.name;
}

async function allowedHost(request) {
  const host = String(request.headers.host || '').toLowerCase();
  if (loopbackHost.test(host)) return true;
  const name = await tailnetName();
  return Boolean(name) && host.replace(/:\d+$/, '') === name;
}

// 요청을 보낸 화면이 이 앱인지: 같은 주소이거나, 폰에서 Tailscale 주소로 연 이 앱 화면이다.
async function sameOrigin(request) {
  const origin = request.headers.origin;
  if (!origin || origin === `http://${request.headers.host}`) return true;
  const name = await tailnetName();
  return Boolean(name) && origin.toLowerCase() === `https://${name}`;
}

// ---------- 폰에서 열기: Tailscale 상태 확인과 연결 켜기(tailscale serve) ----------
// state: missing(설치 안 됨) · stopped(꺼짐·로그인 전) · busy(그 주소를 다른 프로그램이 씀) · off(연결 꺼짐) · ready(폰에서 열 수 있음)
async function phoneStatus() {
  const status = await readTailscaleStatus();
  if (!status) return { state: 'missing' };
  if (!status.running || !status.name) return { state: 'stopped' };
  tailnetLookup = { at: Date.now(), name: Promise.resolve(status.name) };
  const serve = await runTailscale(['serve', 'status', '--json']);
  let config = {};
  try { config = JSON.parse(serve?.stdout || '{}') || {}; } catch { /* 설정이 없으면 빈 값 */ }
  const proxy = String(config.Web?.[`${status.name}:443`]?.Handlers?.['/']?.Proxy || '');
  const url = `https://${status.name}`;
  if (!proxy) return { state: 'off', url };
  const target = /^https?:\/\/(?:127\.0\.0\.1|localhost):(\d+)\/?$/.exec(proxy)?.[1];
  return target === String(port) ? { state: 'ready', url } : { state: 'busy', url, proxy };
}

// tailscale serve --bg 포트. 처음 한 번은 Tailscale 관리 화면에서 HTTPS를 허용하라는 링크를 띄우고 기다리므로,
// 그 링크가 나오면 기다리지 않고 링크를 돌려준다(허용한 뒤 다시 누르면 켜진다).
async function enablePhone() {
  const before = await phoneStatus();
  if (before.state !== 'off') return before;
  const [file, prefix] = tailscaleCommand;
  const outcome = await new Promise(resolve => {
    let output = ''; let finished = false;
    const finish = value => { if (finished) return; finished = true; clearTimeout(timer); child.kill(); resolve(value); };
    const child = spawn(file, [...prefix, 'serve', '--bg', String(port)], { windowsHide: true });
    const timer = setTimeout(() => finish({ output }), 20_000);
    const read = chunk => { output += chunk; const link = /https:\/\/login\.tailscale\.com\/[^\s"'<>]+/.exec(output)?.[0]; if (link) finish({ link }); };
    child.stdout.on('data', read); child.stderr.on('data', read);
    child.on('error', () => finish({ output }));
    child.on('close', () => finish({ output }));
  });
  if (outcome.link) return { state: 'approve', link: outcome.link };
  const after = await phoneStatus();
  if (after.state === 'off') return { ...after, error: '연결을 켜지 못했어요. 잠시 후 다시 눌러 주세요.' };
  return after;
}

// 이 컴퓨터(127.0.0.1)가 아니라 폰(Tailscale)에서 온 요청인지.
// tailscale serve가 Host를 127.0.0.1로 바꿔 넘기고 Origin도 없는 요청(화면 파일·데이터 읽기)도 있으므로,
// 이 컴퓨터의 브라우저는 붙이지 않는 전달 헤더(X-Forwarded-*, Tailscale-User-*)가 있으면 폰으로 본다.
const forwardedHeaders = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'tailscale-user-login'];
const fromPhone = request => !loopbackHost.test(request.headers.host || '') || Boolean(request.headers.origin && request.headers.origin !== `http://${request.headers.host}`) || forwardedHeaders.some(name => name in request.headers);

// ---------- 폰 비밀번호 ----------
// 폰에서 온 요청은 비밀번호로 받은 로그인 쿠키가 있어야 통과한다. 비밀번호를 아직 정하지 않았으면 폰에서는 열리지 않는다.
const loginLimiter = createLimiter();

async function phoneSignedIn(request) {
  const settings = await loadSettings();
  return Boolean(settings.phonePassword) && validSession(readCookie(request.headers.cookie), settings.phoneSessions);
}

async function phoneGate(request, response, url) {
  const settings = await loadSettings();
  // 다른 웹사이트에서 보낸 요청은 로그인 안내 없이 바로 거절한다.
  if (request.headers.origin && !await sameOrigin(request)) return sendJson(response, 403, { error: '허용되지 않은 요청입니다.' });
  if (url.pathname === '/api/phone-login' && request.method === 'POST') {
    if (!await fromApp(request)) return sendJson(response, 403, { error: '허용되지 않은 요청입니다.' });
    if (!settings.phonePassword) return sendJson(response, 403, { error: '컴퓨터의 지원일지에서 폰 비밀번호를 먼저 정해 주세요.' });
    const wait = loginLimiter.waitMs();
    if (wait) return sendJson(response, 429, { error: `비밀번호를 여러 번 틀렸어요. ${Math.ceil(wait / 1000)}초 뒤에 다시 해 주세요.` });
    const { password } = await readBody(request).catch(() => ({}));
    if (typeof password !== 'string' || !await verifyPassword(password, settings.phonePassword)) {
      loginLimiter.fail();
      return sendJson(response, 401, { error: '비밀번호가 맞지 않아요.' });
    }
    loginLimiter.succeed();
    const { token, sessions } = newSession(settings.phoneSessions);
    await saveSettings({ ...(await loadSettings()), phoneSessions: sessions });
    response.setHeader('Set-Cookie', sessionCookie(token));
    return sendJson(response, 200, { ok: true });
  }
  if (request.method === 'GET' && !url.pathname.startsWith('/api/')) {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return response.end(loginPage({ passwordSet: Boolean(settings.phonePassword) }));
  }
  return sendJson(response, 401, { error: '폰 비밀번호로 다시 열어 주세요.', login: true });
}

// 컴퓨터에서 폰 비밀번호를 정하거나 바꾼다. 바꾸면 이미 로그인한 폰도 모두 다시 입력해야 한다.
async function setPhonePassword(request, response) {
  const { password } = await readBody(request).catch(() => ({}));
  if (typeof password !== 'string' || [...password].length < minPasswordLength || password.length > 200) return sendJson(response, 422, { error: `비밀번호는 ${minPasswordLength}자 이상으로 정해 주세요.` });
  await saveSettings({ ...(await loadSettings()), phonePassword: await hashPassword(password), phoneSessions: [] });
  return sendJson(response, 200, { passwordSet: true });
}

// 파일을 바꾸는 요청은 앱 화면만 보낼 수 있다(전용 헤더 + 다른 사이트에서 온 요청 거절).
const fromApp = async request => request.headers['x-jiwon-ilji'] === '1' && await sameOrigin(request);

// 폴더 경로나 윈도우에서 못 쓰는 글자를 빼고, 너무 길면 확장자는 남기고 줄인다.
function safeFileName(raw) {
  const name = basename(String(raw || '').replace(/\\/g, '/')).replace(/[\u0000-\u001f<>:"/\\|?*]/g, '').replace(/^[.\s]+|[.\s]+$/g, '');
  if (!name) return '파일';
  const ext = extname(name).slice(0, 12);
  return name.length > 120 ? name.slice(0, 120 - ext.length) + ext : name;
}

async function saveUpload(request, rawName) {
  const name = safeFileName(rawName);
  const chunks = []; let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > fileLimit) throw Object.assign(new Error('50MB보다 큰 파일은 올릴 수 없어요.'), { status: 413 });
    chunks.push(chunk);
  }
  const id = randomUUID();
  await mkdir(join(filesDir, id), { recursive: true });
  await writeFile(join(filesDir, id, name), Buffer.concat(chunks));
  return { id, name, size };
}

async function storedFile(id) {
  if (!fileIdPattern.test(id)) return null;
  const [name] = await readdir(join(filesDir, id)).catch(() => []);
  return name ? join(filesDir, id, name) : null;
}

// 컴퓨터에 깔린 기본 프로그램(미리보기·한글·워드 등)으로 연다.
function openWithDefaultApp(path) {
  const [command, args] = process.platform === 'win32' ? ['explorer', [path]] : process.platform === 'darwin' ? ['open', [path]] : ['xdg-open', [path]];
  execFile(command, args, () => {});
}

async function handleFiles(request, response, url) {
  if (!await fromApp(request)) return sendJson(response, 403, { error: '허용되지 않은 요청입니다.' });
  const [, , , id = '', action = ''] = url.pathname.split('/');
  if (!id && request.method === 'POST') {
    try { return sendJson(response, 200, await saveUpload(request, url.searchParams.get('name'))); }
    catch (error) { return sendJson(response, error.status || 500, { error: error.message }); }
  }
  const path = await storedFile(id);
  if (!path) return sendJson(response, 404, { error: '파일을 찾을 수 없어요.' });
  if (action === 'open' && request.method === 'POST') {
    // 폰에서 누르면 컴퓨터 화면에 파일이 열려 버리므로 막는다.
    if (fromPhone(request)) return sendJson(response, 409, { error: '첨부 파일은 컴퓨터에서 열어 주세요. 폰에서는 아직 열 수 없어요.' });
    openWithDefaultApp(path); return sendJson(response, 200, { ok: true });
  }
  if (!action && request.method === 'DELETE') {
    // 윈도우에서 다른 프로그램(한글·워드 등)이 열고 있는 파일은 지울 수 없다. 잠깐 더 해 보고, 안 되면 이유를 알린다.
    try { await rm(join(filesDir, id), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
    catch (error) { console.error(`첨부 파일을 지우지 못했어요: ${error.message}`); return sendJson(response, 409, { error: '파일을 열어 둔 프로그램이 있으면 닫고 다시 해 주세요.' }); }
    return sendJson(response, 200, { ok: true });
  }
  return sendJson(response, 404, { error: '찾을 수 없습니다.' });
}

// ---------- 앱 창을 닫으면 꺼지기(--exit-when-closed, 윈도우 바로가기에서 사용) ----------
// 열려 있는 화면은 30초마다 신호(ping)를 보내고, 닫힐 때 작별 신호(bye)를 보낸다.
// 열린 화면이 하나도 없으면 저장을 마친 뒤 서버를 끈다. 닫힐 때 신호를 놓쳐도 idleMs 뒤에는 꺼진다.
const exitWhenClosed = process.argv.includes('--exit-when-closed');
// 창이 가려지거나 절전 모드로 신호가 늦게 와도 꺼지지 않게 넉넉히 기다린다(닫을 때는 작별 신호로 바로 꺼진다).
const idleMs = Number(process.env.JIWON_IDLE_MS || 600_000);
const sweepMs = Math.min(15_000, idleMs / 3);
const clients = new Map();
let lastSeen = Date.now();
let lastSweep = Date.now();

async function shutdown() {
  await storageReady?.catch(() => {});
  await writeChain.catch(() => {});
  await updateTask?.catch(() => {});
  server.close();
  process.exit(0);
}

// 오래 신호가 없는 화면은 닫힌 것으로 보고, 열린 화면이 하나도 없으면 끈다(창이 늦게 떠도 idleMs는 기다린다).
function sweep() {
  const now = Date.now();
  // 컴퓨터가 잠자기에서 깨어나면 이 확인이 한참 늦게 돈다. 그동안 신호가 없던 건 창이 닫혀서가 아니므로 처음부터 다시 기다린다.
  const slept = now - lastSweep > sweepMs * 3; lastSweep = now;
  if (slept) { lastSeen = now; for (const id of clients.keys()) clients.set(id, now); return; }
  for (const [id, seen] of clients) if (now - seen > idleMs) clients.delete(id);
  if (!clients.size && now - lastSeen > idleMs) shutdown();
}

if (exitWhenClosed) setInterval(sweep, sweepMs).unref();

// 신호는 앱 화면만 보낼 수 있게 전용 헤더를 요구한다(다른 웹사이트는 이 헤더를 붙여 보낼 수 없다).
async function presence(request, response, kind) {
  if (request.headers['x-jiwon-ilji'] !== '1') return sendJson(response, 403, { error: '허용되지 않은 요청입니다.' });
  const { id } = await readBody(request).catch(() => ({}));
  if (typeof id !== 'string' || !id || id.length > 100) return sendJson(response, 400, { error: 'id가 필요합니다.' });
  lastSeen = Date.now();
  if (kind === 'ping') clients.set(id, lastSeen);
  // 창을 닫으면 잠깐 기다렸다가(새로 고침이면 곧 다시 신호가 온다) 남은 화면이 없으면 끈다.
  else { clients.delete(id); if (exitWhenClosed) setTimeout(() => { if (!clients.size) shutdown(); }, Number(process.env.JIWON_BYE_MS || 6000)); }
  return sendJson(response, 200, { ok: true });
}

// ---------- 이 서버가 지금 폴더의 코드와 같은지(맥·윈도우 앱이 확인) ----------
// 서버는 켤 때 읽은 코드로 계속 돈다. 업데이트로 server.mjs나 lib/가 바뀌었는데 예전 서버가 남아 있으면
// 새 화면이 요청하는 파일을 내주지 못해 화면이 깨진다. 앱은 열 때 이 값을 보고 예전 서버면 끄고 새로 켠다.
async function codeFingerprint() {
  const hash = createHash('sha256');
  const libFiles = (await readdir(join(root, 'lib')).catch(() => [])).filter(name => name.endsWith('.mjs')).sort();
  for (const path of ['server.mjs', ...libFiles.map(name => `lib/${name}`)]) {
    hash.update(path).update('\0').update(await readFile(join(root, ...path.split('/'))).catch(() => Buffer.alloc(0))).update('\0');
  }
  return hash.digest('hex');
}
const startedCode = codeFingerprint();

async function serverInfo() {
  const [started, current] = await Promise.all([startedCode, codeFingerprint()]);
  return { pid: process.pid, root, stale: started !== current };
}

// 나눠 둔 처리 함수는 반드시 await로 부른다. 그냥 돌려주면 그 안의 오류를 아래 catch가 받지 못해 서버가 통째로 꺼진다.
const server = http.createServer(async (request, response) => {
  try {
    if (!await allowedHost(request)) return sendJson(response, 403, { error: '허용되지 않은 요청입니다.' });
    const url = new URL(request.url, 'http://127.0.0.1');
    // 서버 정보는 기록을 옮기는 중에도 답한다. 앱이 느린 서버를 예전 서버로 잘못 알고 끄지 않게 한다.
    if (url.pathname === '/api/server' && request.method === 'GET' && !fromPhone(request)) return sendJson(response, 200, await serverInfo());
    await storageReady;
    if (fromPhone(request) && !await phoneSignedIn(request)) return await phoneGate(request, response, url);
    if (url.pathname === '/api/update' && request.method === 'POST') {
      if (!await fromApp(request)) return sendJson(response, 403, { error: '허용되지 않은 요청입니다.' });
      if (updateTask) return sendJson(response, 409, { error: '이미 업데이트 중이에요. 잠시 기다려 주세요.' });
      updateTask = pullUpdate();
      try { return sendJson(response, 200, await updateTask); }
      catch (error) { return sendJson(response, error.status || 500, { error: error.status ? error.message : '업데이트하지 못했어요. 잠시 후 다시 눌러 주세요.' }); }
      finally { updateTask = null; }
    }
    // 기록 폴더: 이 컴퓨터의 앱 화면에서만 위치를 보고 연다. 알릴 일은 한 번만 준다.
    if (url.pathname === '/api/storage' || url.pathname === '/api/storage/open') {
      if (fromPhone(request) || !await fromApp(request)) return sendJson(response, 403, { error: '허용되지 않은 요청입니다.' });
      if (url.pathname === '/api/storage' && request.method === 'GET') { const notice = storageNotice; storageNotice = null; return sendJson(response, 200, { folder: dirname(dataPath), notice }); }
      if (url.pathname === '/api/storage/open' && request.method === 'POST') { await mkdir(dirname(dataPath), { recursive: true }); openWithDefaultApp(dirname(dataPath)); return sendJson(response, 200, { ok: true }); }
      return sendJson(response, 404, { error: '찾을 수 없습니다.' });
    }
    if (url.pathname === '/api/files' || url.pathname.startsWith('/api/files/')) return await handleFiles(request, response, url);
    if (url.pathname === '/api/data' && request.method === 'GET') return sendJson(response, 200, await loadData());
    // 폰에서 열기 설정은 이 컴퓨터의 앱 화면에서만 바꾼다.
    if (url.pathname === '/api/phone' || url.pathname === '/api/phone/serve' || url.pathname === '/api/phone/password') {
      if (fromPhone(request) || !await fromApp(request)) return sendJson(response, 403, { error: '허용되지 않은 요청입니다.' });
      if (url.pathname === '/api/phone' && request.method === 'GET') return sendJson(response, 200, { ...await phoneStatus(), passwordSet: Boolean((await loadSettings()).phonePassword) });
      if (url.pathname === '/api/phone/password' && request.method === 'PUT') return await setPhonePassword(request, response);
      if (url.pathname === '/api/phone/serve' && request.method === 'POST') return sendJson(response, 200, await enablePhone());
      return sendJson(response, 404, { error: '찾을 수 없습니다.' });
    }
    if (url.pathname === '/api/ping' && request.method === 'POST') return await presence(request, response, 'ping');
    if (url.pathname === '/api/bye' && request.method === 'POST') return await presence(request, response, 'bye');
    if (url.pathname === '/api/data' && request.method === 'PUT') {
      try { return sendJson(response, 200, { saved: true, revision: await saveData(await readBody(request, 200_000_000)) }); }
      catch (error) {
        if (error instanceof ConflictError) return sendJson(response, 409, { error: error.message, data: error.current });
        if (error.status) return sendJson(response, error.status, { error: error.message });
        throw error;
      }
    }
    if (url.pathname === '/api/calendar') {
      const settings = await loadSettings();
      if (request.method === 'GET') return sendJson(response, 200, { connected: Boolean(settings.googleIcalUrl) });
      if (request.method === 'PUT') {
        const { url: raw } = await readBody(request);
        let calendarUrl;
        try { calendarUrl = googleIcalUrl(raw); }
        catch (error) { return sendJson(response, 422, { error: error.message }); }
        await saveSettings({ ...settings, googleIcalUrl: calendarUrl });
        return sendJson(response, 200, { connected: true });
      }
      if (request.method === 'DELETE') {
        delete settings.googleIcalUrl;
        await saveSettings(settings);
        return sendJson(response, 200, { connected: false });
      }
    }
    if (url.pathname === '/api/calendar/ics' && request.method === 'GET') {
      const { googleIcalUrl: calendarUrl } = await loadSettings();
      if (!calendarUrl) return sendJson(response, 404, { error: '구글 캘린더가 연결되어 있지 않습니다.' });
      try { return sendJson(response, 200, { ics: await fetchGoogleCalendar(calendarUrl) }); }
      catch (error) {
        const message = error.name === 'TimeoutError' || /fetch failed|aborted due to timeout/i.test(error.message)
          ? '구글 캘린더 연결이 지연되고 있어요. 잠시 후 다시 시도합니다.' : error.message;
        return sendJson(response, 502, { error: message });
      }
    }
    // 잡알리오: 인증키는 구글 캘린더 주소처럼 settings.json에만 두고, 공고는 30분 동안 기억해 하루 조회 한도를 아낀다.
    if (url.pathname === '/api/alio') {
      const settings = await loadSettings();
      if (request.method === 'GET') return sendJson(response, 200, { connected: Boolean(settings.alioKey) });
      if (request.method === 'PUT') {
        const key = String((await readBody(request)).key || '').trim();
        if (!key || key.length > 300) return sendJson(response, 422, { error: '공공데이터포털에서 받은 인증키를 붙여 넣어 주세요.' });
        try { alioCache = { key, at: Date.now(), items: await fetchAlioPostings(key) }; }
        catch (error) { return sendJson(response, error instanceof AlioError ? error.status : 502, { error: error.message }); }
        await saveSettings({ ...settings, alioKey: key });
        return sendJson(response, 200, { connected: true });
      }
      if (request.method === 'DELETE') {
        delete settings.alioKey; alioCache = null;
        await saveSettings(settings);
        return sendJson(response, 200, { connected: false });
      }
    }
    if (url.pathname === '/api/alio/postings' && request.method === 'GET') {
      const { alioKey } = await loadSettings();
      if (!alioKey) return sendJson(response, 404, { error: '잡알리오가 연결되어 있지 않아요.' });
      const fresh = alioCache?.key === alioKey && Date.now() - alioCache.at < 30 * 60_000 && url.searchParams.get('refresh') !== '1';
      if (!fresh) {
        try { alioCache = { key: alioKey, at: Date.now(), items: await fetchAlioPostings(alioKey) }; }
        catch (error) { return sendJson(response, error instanceof AlioError ? error.status : 502, { error: error.message }); }
      }
      return sendJson(response, 200, { items: alioCache.items, fetchedAt: alioCache.at });
    }
    // 공고 읽기는 서버가 바깥 사이트에 접속하므로, 다른 웹사이트가 이 앱을 시켜 접속하게 하지 못하도록 앱 화면의 요청만 받는다.
    if ((url.pathname === '/api/event-fields' || url.pathname === '/api/preview') && !await fromApp(request)) return sendJson(response, 403, { error: '허용되지 않은 요청입니다.' });
    if (url.pathname === '/api/event-fields' && request.method === 'POST') {
      return sendJson(response, 200, await eventFields(await readBody(request)));
    }
    if (url.pathname === '/api/preview' && request.method === 'GET') {
      try { return sendJson(response, 200, await preview(url.searchParams.get('url') || '')); }
      catch (error) {
        const message = error.name === 'TimeoutError' || /fetch failed|aborted due to timeout/i.test(error.message)
          ? '공고 사이트 연결이 지연되거나 차단됐어요. 다시 읽기를 눌러 주세요.' : error.message;
        return sendJson(response, 422, { error: message });
      }
    }
    const filename = request.method === 'GET' ? staticFile(url.pathname) : null;
    if (!filename) return sendJson(response, 404, { error: '찾을 수 없습니다.' });
    let body;
    try { body = await readFile(filename); } catch { return sendJson(response, 404, { error: '찾을 수 없습니다.' }); }
    // 글꼴은 바뀌지 않으므로 오래 캐시하고, 코드·화면 파일은 항상 새로 받는다.
    response.writeHead(200, { 'Content-Type': mime[extname(filename)], 'Cache-Control': extname(filename) === '.woff2' ? 'public, max-age=31536000, immutable' : 'no-store' });
    response.end(body);
  } catch (error) {
    // 이미 답을 보내기 시작했으면 다시 보낼 수 없으니 연결만 끊는다.
    if (response.headersSent) { response.destroy(); return; }
    sendJson(response, 500, { error: error.message });
  }
});

const appUrl = `http://127.0.0.1:${port}`;

// --open: 서버가 뜨면 기본 브라우저로 앱을 연다(맥 앱 아이콘, start.command, start.bat에서 사용).
function openBrowser() {
  if (!process.argv.includes('--open')) return;
  const [command, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', appUrl]] : process.platform === 'darwin' ? ['open', [appUrl]] : ['xdg-open', [appUrl]];
  execFile(command, args, () => {});
}

// 이미 켜져 있으면 새로 띄우지 않고 브라우저만 연다. 다른 프로그램이 같은 포트를 쓰면 알아듣기 쉽게 안내한다.
server.on('error', async error => {
  if (error.code !== 'EADDRINUSE') throw error;
  const ours = await fetch(`${appUrl}/api/data`, { signal: AbortSignal.timeout(2000) }).then(response => response.ok).catch(() => false);
  if (ours) { console.log(`지원일지가 이미 실행 중이에요: ${appUrl}`); openBrowser(); return; }
  console.error(`${port}번 포트를 다른 프로그램이 쓰고 있어요. 그 프로그램을 끄거나, 다른 포트로 실행해 주세요 (예: PORT=4180 node server.mjs).`);
  process.exitCode = 1;
});

server.listen(port, '127.0.0.1', () => {
  storageReady = openStorage();
  storageReady.catch(error => { console.error(`기록 폴더를 열지 못했어요: ${error.message}`); process.exit(1); });
  lastSeen = Date.now(); console.log(`지원일지: ${appUrl}${process.stdout.isTTY ? ' (이 창을 닫으면 앱이 꺼집니다)' : ''}`); openBrowser(); });
