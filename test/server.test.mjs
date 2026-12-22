// 서버를 실제로 띄워서 화면 파일·저장·보안 규칙을 확인한다(윈도우 경로 구분자 문제도 여기서 잡힌다).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { appendFile, chmod, cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// 다른 테스트는 port + 100부터 쓴다. 맥의 AirPlay가 늘 쓰는 5000번(4900 + 100)이 걸리지 않게 4901부터 고른다.
const port = 4901 + Math.floor(Math.random() * 89);

function request(path, { method = 'GET', body = null, host = `127.0.0.1:${port}`, headers = {}, to = port } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: to, path, method, headers: { host: host.replace(String(port), String(to)), 'content-type': 'application/json', ...headers } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body) req.write(Buffer.isBuffer(body) ? body : JSON.stringify(body));
    req.end();
  });
}

function startServer(dataDir, { args = [], env = {}, at = port, cwd = root } = {}) {
  const child = spawn(process.execPath, ['server.mjs', ...args], { cwd, env: { ...process.env, PORT: String(at), JOB_TRACKER_DATA_PATH: join(dataDir, 'job-search.json'), JIWON_TAILNET_HOST: '', ...env } });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const exited = new Promise(resolve => child.on('exit', code => resolve(code)));
  return { child, exited, output: () => output };
}

async function waitForServer(to = port) {
  for (let attempt = 0; attempt < 50; attempt++) {
    try { if ((await request('/api/data', { to })).status === 200) return; } catch { /* 아직 뜨는 중 */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('서버가 뜨지 않았습니다.');
}

test('서버: 화면 파일, 저장 충돌, 경로·호스트 차단, 중복 실행', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'jiwon-ilji-'));
  const server = startServer(dataDir);
  t.after(async () => { server.child.kill(); await server.exited; await rm(dataDir, { recursive: true, force: true }); });
  await waitForServer();

  await t.test('첫 화면과 js·글꼴 파일을 내준다', async () => {
    assert.equal((await request('/')).status, 200);
    const script = await request('/js/main.js');
    assert.equal(script.status, 200);
    assert.match(script.headers['content-type'], /javascript/);
    assert.equal((await request('/fonts/PretendardVariable.woff2')).status, 200);
    // 없앤 작은 타이머 창 화면은 더 내주지 않는다.
    assert.equal((await request('/mini.html')).status, 404);
  });

  await t.test('폴더 밖의 파일은 내주지 않는다', async () => {
    for (const path of ['/js/..%2Fserver.mjs', '/js/..%5Cserver.mjs', '/js/%2E%2E/%2E%2E/package.json', '/data/job-search.json', '/server.mjs']) {
      assert.equal((await request(path)).status, 404, path);
    }
  });

  await t.test('다른 주소(Host)로 들어온 요청은 막는다', async () => {
    assert.equal((await request('/api/data', { host: 'evil.example' })).status, 403);
  });

  await t.test('업데이트는 앱의 POST 요청만 허용하고 다른 사이트의 요청은 차단한다', async () => {
    assert.equal((await request('/api/update')).status, 404);
    assert.equal((await request('/api/update', { method: 'POST' })).status, 403);
    assert.equal((await request('/api/update', { method: 'POST', headers: { 'x-jiwon-ilji': '1', origin: 'https://evil.example' } })).status, 403);
  });

  await t.test('판 번호가 맞을 때만 저장하고, 어긋나면 409와 최신 데이터를 준다', async () => {
    const empty = JSON.parse((await request('/api/data')).text);
    assert.deepEqual(empty.postings, []);
    const saved = await request('/api/data', { method: 'PUT', body: { ...empty, postings: [{ id: 'p', organization: 'A' }] } });
    assert.equal(saved.status, 200);
    assert.equal(JSON.parse(saved.text).revision, 1);
    const stale = await request('/api/data', { method: 'PUT', body: { ...empty, revision: 0 } });
    assert.equal(stale.status, 409);
    assert.equal(JSON.parse(stale.text).data.postings[0].organization, 'A');
  });

  await t.test('자료 파일: 앱 요청만 올리고 지우며, 이름은 안전하게 바꿔 기록 폴더 files/ 에 둔다', async () => {
    const app = { 'x-jiwon-ilji': '1', 'content-type': 'application/octet-stream' };
    const body = Buffer.from('%PDF-1.4 공고문');
    assert.equal((await request('/api/files?name=a.pdf', { method: 'POST', body })).status, 403);
    assert.equal((await request('/api/files?name=a.pdf', { method: 'POST', body, headers: { ...app, origin: 'https://evil.example' } })).status, 403);
    const uploaded = await request(`/api/files?name=${encodeURIComponent('../../2026 공고문:최종.pdf')}`, { method: 'POST', body, headers: app });
    assert.equal(uploaded.status, 200);
    const file = JSON.parse(uploaded.text);
    assert.equal(file.name, '2026 공고문최종.pdf');
    assert.equal(file.size, body.length);
    assert.deepEqual(await readdir(join(dataDir, 'files', file.id)), ['2026 공고문최종.pdf']);
    assert.equal(await readFile(join(dataDir, 'files', file.id, file.name), 'utf8'), body.toString('utf8'));
    for (const id of ['..', '..%2F..%2Fjob-search.json', 'not-a-uuid']) assert.equal((await request(`/api/files/${id}/open`, { method: 'POST', headers: app })).status, 404, id);
    assert.equal((await request(`/api/files/${file.id}`, { method: 'DELETE' })).status, 403);
    assert.equal((await request(`/api/files/${file.id}`, { method: 'DELETE', headers: app })).status, 200);
    assert.deepEqual(await readdir(join(dataDir, 'files')), []);
  });

  await t.test('공고 읽기(서버가 바깥 사이트에 접속하는 요청)는 앱 화면의 요청만 받는다', async () => {
    const event = { title: '한국전력공사 신입 채용', description: '', date: '2026-12-20' };
    assert.equal((await request('/api/event-fields', { method: 'POST', body: event, headers: { 'content-type': 'text/plain' } })).status, 403);
    assert.equal((await request('/api/event-fields', { method: 'POST', body: event, headers: { 'x-jiwon-ilji': '1', origin: 'https://evil.example' } })).status, 403);
    assert.equal((await request('/api/event-fields', { method: 'POST', body: event, headers: { 'x-jiwon-ilji': '1' } })).status, 200);
    assert.equal((await request('/api/preview?url=https%3A%2F%2Fexample.com')).status, 403);
  });

  await t.test('기록이 5MB를 넘어도 저장된다', async () => {
    const current = JSON.parse((await request('/api/data')).text);
    const big = { ...current, postings: [{ id: 'big', organization: 'A', memo: '가'.repeat(3_000_000) }] };
    const saved = await request('/api/data', { method: 'PUT', body: big });
    assert.equal(saved.status, 200, saved.text);
  });

  await t.test('이미 켜져 있으면 두 번째 실행은 안내만 하고 정상 종료한다', async () => {
    const second = startServer(dataDir);
    assert.equal(await second.exited, 0);
    assert.match(second.output(), /이미 실행 중/);
  });
});

// 컴퓨터에서 폰 비밀번호를 정하고, 폰(Tailscale 주소)에서 로그인해 받은 쿠키를 돌려준다.
async function phoneLogin(name, at, password = 'phone-pass') {
  const set = await request('/api/phone/password', { method: 'PUT', body: { password }, headers: { 'x-jiwon-ilji': '1' }, to: at });
  assert.equal(set.status, 200);
  const login = await request('/api/phone-login', { method: 'POST', body: { password }, host: name, headers: { 'x-jiwon-ilji': '1', origin: `https://${name}` }, to: at });
  assert.equal(login.status, 200);
  return login.headers['set-cookie'][0].split(';')[0];
}

test('폰 비밀번호: 폰에서는 비밀번호로 로그인해야 열리고, 이 컴퓨터에서는 묻지 않는다', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'jiwon-ilji-'));
  const at = port + 104;
  const name = 'my-mac.tail1234.ts.net';
  const server = startServer(dataDir, { env: { JIWON_TAILNET_HOST: name }, at });
  t.after(async () => { server.child.kill(); await server.exited; await rm(dataDir, { recursive: true, force: true }); });
  await waitForServer(at);
  const app = { 'x-jiwon-ilji': '1', origin: `https://${name}` };
  const login = password => request('/api/phone-login', { method: 'POST', body: { password }, host: name, headers: app, to: at });

  // 비밀번호를 정하기 전: 폰에서는 데이터도 화면 파일도 주지 않고, 컴퓨터에서 정하라고 안내한다.
  assert.equal((await request('/api/data', { host: name, to: at })).status, 401);
  const page = await request('/', { host: name, to: at });
  assert.match(page.text, /폰 비밀번호를 먼저 정해|폰에서 열기/);
  assert.doesNotMatch(page.text, /js\/main\.js/);
  assert.equal((await login('anything')).status, 403);
  // tailscale serve가 Host를 127.0.0.1로 바꿔 넘겨도 전달 헤더가 있으면 폰으로 본다.
  assert.equal((await request('/api/data', { headers: { 'x-forwarded-for': '100.64.0.2' }, to: at })).status, 401);
  // 이 컴퓨터는 그대로 열린다.
  assert.equal((await request('/api/data', { to: at })).status, 200);

  // 비밀번호는 컴퓨터의 앱 화면에서만 정한다.
  assert.equal((await request('/api/phone/password', { method: 'PUT', body: { password: 'phone-pass' }, host: name, headers: app, to: at })).status, 401);
  assert.equal((await request('/api/phone/password', { method: 'PUT', body: { password: '12345' }, headers: { 'x-jiwon-ilji': '1' }, to: at })).status, 422);
  assert.equal((await request('/api/phone/password', { method: 'PUT', body: { password: 'phone-pass' }, to: at })).status, 403);
  const cookie = await phoneLogin(name, at);
  assert.match(String(await readFile(join(dataDir, 'settings.json'))), /"phonePassword": "scrypt:/);
  assert.doesNotMatch(String(await readFile(join(dataDir, 'settings.json'))), /phone-pass/);
  assert.equal((await request('/api/data', { host: name, headers: { cookie }, to: at })).status, 200);
  assert.equal((await request('/api/data', { host: name, headers: { cookie: 'jiwon_phone=wrong' }, to: at })).status, 401);
  assert.equal((await login('wrong-pass')).status, 401);

  // 비밀번호를 바꾸면 로그인해 둔 폰도 다시 입력해야 한다.
  assert.equal((await request('/api/phone/password', { method: 'PUT', body: { password: 'new-pass-1' }, headers: { 'x-jiwon-ilji': '1' }, to: at })).status, 200);
  assert.equal((await request('/api/data', { host: name, headers: { cookie }, to: at })).status, 401);

  // 계속 틀리면 잠깐 막는다(맞는 비밀번호도).
  for (let index = 0; index < 4; index++) await login('wrong-pass');
  const locked = await login('new-pass-1');
  assert.equal(locked.status, 429);
});

test('폰에서 쓰기(Tailscale): 이 컴퓨터의 Tailscale 이름으로 온 요청만 받는다', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'jiwon-ilji-'));
  const at = port + 103;
  const name = 'my-mac.tail1234.ts.net';
  const server = startServer(dataDir, { env: { JIWON_TAILNET_HOST: name }, at });
  t.after(async () => { server.child.kill(); await server.exited; await rm(dataDir, { recursive: true, force: true }); });
  await waitForServer(at);
  const cookie = await phoneLogin(name, at);
  const phone = { 'x-jiwon-ilji': '1', origin: `https://${name}`, cookie };

  assert.equal((await request('/api/data', { host: name, headers: { cookie }, to: at })).status, 200);
  assert.equal((await request('/', { host: name.toUpperCase(), headers: { cookie }, to: at })).status, 200);
  for (const host of ['other.tail1234.ts.net', `${name}.evil.example`, 'evil.example']) assert.equal((await request('/api/data', { host, to: at })).status, 403, host);

  const event = { title: '면접', startDate: '2026-07-10' };
  assert.equal((await request('/api/event-fields', { method: 'POST', body: event, host: name, headers: phone, to: at })).status, 200);
  // tailscale serve가 Host를 127.0.0.1로 바꿔 넘겨도 폰 화면의 요청은 받는다.
  assert.equal((await request('/api/event-fields', { method: 'POST', body: event, headers: phone, to: at })).status, 200);
  for (const origin of ['https://evil.example', 'https://other.tail1234.ts.net', `https://${name}.evil.example`]) {
    assert.equal((await request('/api/event-fields', { method: 'POST', body: event, host: name, headers: { ...phone, origin }, to: at })).status, 403, origin);
  }

  // 폰에서 첨부 파일을 올릴 수는 있지만, 열기를 누르면 컴퓨터 화면에 열지 않고 안내한다.
  const uploaded = await request('/api/files?name=a.pdf', { method: 'POST', body: Buffer.from('%PDF'), host: name, headers: { ...phone, 'content-type': 'application/octet-stream' }, to: at });
  assert.equal(uploaded.status, 200);
  const opened = await request(`/api/files/${JSON.parse(uploaded.text).id}/open`, { method: 'POST', host: name, headers: phone, to: at });
  assert.equal(opened.status, 409);
  assert.match(JSON.parse(opened.text).error, /컴퓨터에서 열어/);
});

test('폰에서 열기: Tailscale 상태를 알려 주고, 이 컴퓨터의 앱 화면에서만 연결을 켠다', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'jiwon-ilji-'));
  const stateFile = join(dataDir, 'fake-tailscale.json');
  const setState = value => writeFile(stateFile, JSON.stringify(value));
  await setState({ running: false });
  const at = port + 104;
  const server = startServer(dataDir, { env: { JIWON_TAILSCALE_SCRIPT: join(root, 'test', 'fixtures', 'fake-tailscale'), FAKE_TAILSCALE_STATE: stateFile }, at });
  t.after(async () => { server.child.kill(); await server.exited; await rm(dataDir, { recursive: true, force: true }); });
  await waitForServer(at);
  const app = { 'x-jiwon-ilji': '1' };
  const status = async () => { const { passwordSet, ...rest } = JSON.parse((await request('/api/phone', { headers: app, to: at })).text); assert.equal(passwordSet, false); return rest; };
  const turnOn = async () => JSON.parse((await request('/api/phone/serve', { method: 'POST', headers: app, to: at })).text);

  assert.equal((await request('/api/phone', { to: at })).status, 403, '전용 헤더가 없으면 막는다');
  assert.equal((await request('/api/phone/serve', { method: 'POST', headers: { ...app, origin: 'https://evil.example' }, to: at })).status, 403);
  assert.deepEqual(await status(), { state: 'stopped' });

  await setState({ running: true, needsApproval: true });
  assert.deepEqual(await status(), { state: 'off', url: 'https://my-mac.tail1234.ts.net' });
  // 처음 한 번은 HTTPS 허용 링크를 돌려준다(명령이 기다리는 동안 붙잡혀 있지 않는다).
  assert.deepEqual(await turnOn(), { state: 'approve', link: 'https://login.tailscale.com/f/serve?node=fake123' });

  await setState({ running: true });
  assert.deepEqual(await turnOn(), { state: 'ready', url: 'https://my-mac.tail1234.ts.net' });
  assert.deepEqual(await status(), { state: 'ready', url: 'https://my-mac.tail1234.ts.net' });

  // 폰(Tailscale 주소)에서는 설정을 바꿀 수 없다.
  assert.equal((await request('/api/phone/serve', { method: 'POST', host: 'my-mac.tail1234.ts.net', headers: { ...app, origin: 'https://my-mac.tail1234.ts.net' }, to: at })).status, 403);

  // 그 주소를 다른 프로그램이 쓰고 있으면 덮어쓰지 않는다.
  await setState({ running: true, proxy: 'http://127.0.0.1:3000' });
  assert.equal((await status()).state, 'busy');
  assert.equal((await turnOn()).state, 'busy');
  assert.equal(JSON.parse(await readFile(stateFile, 'utf8')).proxy, 'http://127.0.0.1:3000');
});

test('앱 창 모드(--exit-when-closed): 창을 닫거나 신호가 끊기면 서버가 스스로 꺼진다', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'jiwon-ilji-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const signal = { 'x-jiwon-ilji': '1' };

  await t.test('전용 헤더 없는 신호는 막고, 작별 신호를 받으면 꺼진다', async () => {
    const at = port + 100;
    const server = startServer(dataDir, { args: ['--exit-when-closed'], env: { JIWON_BYE_MS: '300' }, at });
    t.after(() => server.child.kill());
    await waitForServer(at);
    assert.equal((await request('/api/ping', { method: 'POST', body: { id: 'a' }, to: at })).status, 403);
    assert.equal((await request('/api/ping', { method: 'POST', body: { id: 'a' }, headers: signal, to: at })).status, 200);
    assert.equal((await request('/api/ping', { method: 'POST', body: { id: 'b' }, headers: signal, to: at })).status, 200);
    await request('/api/bye', { method: 'POST', body: { id: 'a' }, headers: signal, to: at });
    await new Promise(resolve => setTimeout(resolve, 600));
    assert.equal((await request('/api/data', { to: at })).status, 200, '다른 창(b)이 남아 있으면 켜져 있다');
    await request('/api/bye', { method: 'POST', body: { id: 'b' }, headers: signal, to: at });
    assert.equal(await server.exited, 0);
  });

  await t.test('아무 신호도 없으면 기다렸다가 꺼진다', async () => {
    const at = port + 101;
    const server = startServer(dataDir, { args: ['--exit-when-closed'], env: { JIWON_IDLE_MS: '600' }, at });
    t.after(() => server.child.kill());
    await waitForServer(at);
    assert.equal(await server.exited, 0);
  });

  await t.test('앱 창 모드가 아니면 작별 신호를 받아도 켜져 있다', async () => {
    const at = port + 102;
    const server = startServer(dataDir, { env: { JIWON_BYE_MS: '100' }, at });
    t.after(async () => { server.child.kill(); await server.exited; });
    await waitForServer(at);
    await request('/api/bye', { method: 'POST', body: { id: 'a' }, headers: signal, to: at });
    await new Promise(resolve => setTimeout(resolve, 400));
    assert.equal((await request('/api/data', { to: at })).status, 200);
  });
});

test('자동 백업: 덮어쓰기 전 파일을 backups/ 에 남기고, 최근 것과 날짜별 하나만 남겨 정리한다', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'jiwon-ilji-'));
  const at = port + 100;
  const backups = join(dataDir, 'backups');
  // 40일 전부터 어제까지 하루 두 개씩 있던 백업
  const pad = number => String(number).padStart(2, '0');
  const dayOf = ago => { const date = new Date(); date.setDate(date.getDate() - ago); return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`; };
  await mkdir(backups, { recursive: true });
  for (let ago = 1; ago <= 40; ago++) for (const time of ['010000', '020000']) await writeFile(join(backups, `job-search-${dayOf(ago)}_${time}.json`), '{}');
  await writeFile(join(backups, 'my-note.txt'), '사용자가 둔 파일');
  const server = startServer(dataDir, { at, env: { JIWON_BACKUP_MS: '0' } });
  t.after(async () => { server.child.kill(); await server.exited; await rm(dataDir, { recursive: true, force: true }); });
  await waitForServer(at);

  const empty = JSON.parse((await request('/api/data', { to: at })).text);
  const save = async (revision, organization) => {
    const response = await request('/api/data', { to: at, method: 'PUT', body: { ...empty, revision, postings: [{ id: 'p', organization }] } });
    assert.equal(response.status, 200, response.text);
  };
  await save(0, '첫 저장');
  await save(1, '두 번째');
  await save(2, '세 번째');

  const names = (await readdir(backups)).sort();
  const today = names.filter(name => name.startsWith(`job-search-${dayOf(0)}_`));
  assert.equal(today.length, 2, '파일이 있던 두 번의 저장 전에 하나씩 남긴다');
  const contents = await Promise.all(today.map(name => readFile(join(backups, name), 'utf8').then(JSON.parse)));
  assert.deepEqual(contents.map(item => item.postings[0].organization).sort(), ['두 번째', '첫 저장']);
  assert.ok(names.includes('my-note.txt'), '백업이 아닌 파일은 건드리지 않는다');
  // 최근 12개(오늘 2개 + 1~5일 전 10개)는 모두, 6~30일 전은 날짜마다 마지막 하나, 31일보다 오래된 것은 지운다.
  for (let ago = 1; ago <= 40; ago++) {
    const has = time => names.includes(`job-search-${dayOf(ago)}_${time}.json`);
    assert.equal(has('020000'), ago <= 30, `${ago}일 전 마지막 백업`);
    assert.equal(has('010000'), ago <= 5, `${ago}일 전 첫 백업`);
  }
});

test('스타일: index.html은 css/ 파일을 빠짐없이 이름 순서대로 읽고, 서버는 css/ 폴더를 내준다', async t => {
  const html = await readFile(join(root, 'index.html'), 'utf8');
  const linked = [...html.matchAll(/<link rel="stylesheet" href="\/(css\/[^"]+)">/g)].map(match => match[1]);
  const files = (await readdir(join(root, 'css'))).filter(name => name.endsWith('.css')).sort().map(name => `css/${name}`);
  assert.deepEqual(linked, files);
  const dataDir = await mkdtemp(join(tmpdir(), 'jiwon-ilji-'));
  const at = port + 105;
  const server = startServer(dataDir, { at });
  t.after(async () => { server.child.kill(); await server.exited; await rm(dataDir, { recursive: true, force: true }); });
  await waitForServer(at);
  const response = await request(`/${files[0]}`, { to: at });
  assert.equal(response.status, 200);
  assert.match(response.headers['content-type'], /text\/css/);
  assert.equal((await request('/css/../server.mjs', { to: at })).status, 404);
});

test('서버 정보: 앱이 예전 서버를 알아보도록 pid·폴더와, 켠 뒤 코드가 바뀌었는지 알려 준다', async t => {
  // 앱 폴더를 따로 복사해 띄운 뒤, 그 폴더의 lib/ 코드를 고쳐 '예전 서버'가 되게 한다.
  const appDir = await mkdtemp(join(tmpdir(), 'jiwon-ilji-app-'));
  const dataDir = await mkdtemp(join(tmpdir(), 'jiwon-ilji-'));
  await cp(join(root, 'server.mjs'), join(appDir, 'server.mjs'));
  await cp(join(root, 'lib'), join(appDir, 'lib'), { recursive: true });
  const at = port + 106;
  const server = startServer(dataDir, { at, cwd: appDir });
  t.after(async () => { server.child.kill(); await server.exited; await rm(appDir, { recursive: true, force: true }); await rm(dataDir, { recursive: true, force: true }); });
  await waitForServer(at);
  const info = async () => JSON.parse((await request('/api/server', { to: at })).text);
  const first = await info();
  assert.equal(first.pid, server.child.pid);
  assert.equal(await realpath(first.root), await realpath(appDir));
  assert.equal(first.stale, false);
  await appendFile(join(appDir, 'lib', 'update.mjs'), '\n// 업데이트로 바뀐 코드\n');
  assert.equal((await info()).stale, true, '켠 뒤 lib/ 코드가 바뀌면 예전 서버로 알린다');
  const phone = await request('/api/server', { to: at, host: 'my-mac.tail1234.ts.net' });
  assert.notEqual(phone.status, 200, '폰에서는 볼 수 없다');
});

// 윈도우는 폴더 권한으로 삭제를 막을 수 없고, root는 권한을 무시하므로 건너뛴다.
test('첨부 파일을 지우지 못해도 서버는 꺼지지 않고 이유를 알린다', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'jiwon-ilji-'));
  const at = port + 107;
  const server = startServer(dataDir, { at });
  const app = { 'x-jiwon-ilji': '1' };
  await waitForServer(at);
  const { id } = JSON.parse((await request('/api/files?name=a.txt', { method: 'POST', body: Buffer.from('hi'), headers: app, to: at })).text);
  const folder = join(dataDir, 'files', id);
  t.after(async () => { server.child.kill(); await server.exited; await chmod(folder, 0o700).catch(() => {}); await rm(dataDir, { recursive: true, force: true }); });
  await chmod(folder, 0o500);
  const failed = await request(`/api/files/${id}`, { method: 'DELETE', headers: app, to: at });
  assert.equal(failed.status, 409);
  assert.match(JSON.parse(failed.text).error, /닫고 다시/);
  assert.equal((await request('/api/data', { to: at })).status, 200, '서버가 계속 돈다');
  await chmod(folder, 0o700);
  assert.equal((await request(`/api/files/${id}`, { method: 'DELETE', headers: app, to: at })).status, 200, '다시 지우면 지워진다');
  assert.equal((await request(`/api/files/${id}`, { method: 'DELETE', headers: app, to: at })).status, 404);
});
