// 기록 폴더 옮기기: 어떤 경우에도 기록을 잃거나 조용히 바꿔치지 않는지 확인한다. 진짜 기록 폴더는 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { access, chmod, cp, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultDataDir, NOTE, prepareStorage } from '../lib/storage.mjs';

const project = join(dirname(fileURLToPath(import.meta.url)), '..');
const missing = path => access(path).then(() => false, () => true);

async function setup(t, records = { 'job-search.json': '{"version":1,"revision":7}' }) {
  const base = await mkdtemp(join(tmpdir(), 'jiwon-storage-'));
  // 켜 둔 것을 먼저 끄고 폴더를 지운다. 윈도우는 실행 중인 프로그램의 폴더를 지우지 못하고, 뒷정리 하나가 실패하면 다음 뒷정리도 건너뛴다.
  const running = [];
  t.after(async () => { for (const stop of running) await stop(); await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  const root = join(base, 'app'); const target = join(base, 'home', 'jiwon-ilji', 'data');
  await mkdir(root);
  const put = async (dir, files) => { for (const [name, text] of Object.entries(files)) { await mkdir(dirname(join(dir, name)), { recursive: true }); await writeFile(join(dir, name), text); } };
  if (records) await put(join(root, 'data'), records);
  return { base, root, target, put, running, legacy: join(root, 'data') };
}

test('기록 자리: 운영체제별로 앱 폴더 밖', () => {
  assert.equal(defaultDataDir({ platform: 'darwin', env: {}, home: '/h' }), join('/h', 'Library', 'Application Support', 'jiwon-ilji', 'data'));
  assert.equal(defaultDataDir({ platform: 'win32', env: { LOCALAPPDATA: 'L' }, home: '/h' }), join('L', 'jiwon-ilji', 'data'));
  assert.equal(defaultDataDir({ platform: 'linux', env: {}, home: '/h' }), join('/h', '.local', 'share', 'jiwon-ilji', 'data'));
});

test('처음 켜면 기록·설정·백업·첨부를 모두 옮기고 원본은 남긴다. 다음부터는 새 자리를 쓴다', async t => {
  const files = { 'job-search.json': '{"version":1,"revision":7}', 'settings.json': '{"alioKey":"k"}', 'backups/job-search-2026-12-01_010203.json': '{}', 'files/a-b/공고문 (최종).pdf': '%PDF' };
  const { root, target, legacy } = await setup(t, files);
  await chmod(join(legacy, 'settings.json'), 0o600);
  assert.deepEqual(await prepareStorage(root, target), { dir: target, notice: { kind: 'moved', from: legacy } });
  for (const [name, text] of Object.entries(files)) {
    assert.equal(await readFile(join(target, name), 'utf8'), text, `옮긴 ${name}`);
    assert.equal(await readFile(join(legacy, name), 'utf8'), text, `원본 ${name}`);
  }
  if (process.platform !== 'win32') assert.equal((await stat(join(target, 'settings.json'))).mode & 0o777, 0o600, '비밀번호가 든 파일의 권한을 지킨다');
  assert.ok((await readFile(join(legacy, NOTE), 'utf8')).includes(target));
  assert.ok(await missing(join(target, NOTE)));
  // 새 자리에서 고친 내용을 예전 기록이 덮지 않는다.
  await writeFile(join(target, 'job-search.json'), '{"version":1,"revision":8}');
  assert.deepEqual(await prepareStorage(root, target), { dir: target, notice: null });
  assert.equal(JSON.parse(await readFile(join(target, 'job-search.json'), 'utf8')).revision, 8);
});

test('기록이 없으면 새 자리만 쓰고, 빈 새 폴더가 있어도 옮긴다', async t => {
  const fresh = await setup(t, null);
  assert.deepEqual(await prepareStorage(fresh.root, fresh.target), { dir: fresh.target, notice: null });
  const { root, target } = await setup(t);
  await mkdir(target, { recursive: true }); await writeFile(join(target, '.DS_Store'), 'x');
  assert.equal((await prepareStorage(root, target)).notice.kind, 'moved');
});

test('두 곳에 다른 기록이 있으면 새 자리를 쓰고, 어느 쪽도 바꾸지 않고 한 번 알린다', async t => {
  const { root, target, legacy, put } = await setup(t, { 'job-search.json': '예전' });
  await put(target, { 'job-search.json': '지금' });
  assert.deepEqual(await prepareStorage(root, target), { dir: target, notice: { kind: 'leftover', from: legacy } });
  assert.equal(await readFile(join(target, 'job-search.json'), 'utf8'), '지금');
  assert.equal(await readFile(join(legacy, 'job-search.json'), 'utf8'), '예전');
  assert.equal((await prepareStorage(root, target)).notice, null);
});

test('옮기지 못하면 예전 자리를 계속 쓰고, 다음에 다시 옮긴다', async t => {
  const { base, root, target, legacy } = await setup(t);
  await writeFile(join(base, 'home'), '폴더가 아닌 파일이 자리를 막고 있다');
  const failed = await prepareStorage(root, target);
  assert.equal(failed.dir, legacy); assert.equal(failed.notice.kind, 'failed'); assert.ok(await missing(join(legacy, NOTE)));
  await rm(join(base, 'home'));
  assert.equal((await prepareStorage(root, target)).notice.kind, 'moved');
});

test('파일 하나라도 복사하지 못하면 새 자리를 만들지 않는다', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async t => {
  const { root, target, legacy } = await setup(t, { 'job-search.json': '{}', 'files/x/a.pdf': 'a' });
  await chmod(join(legacy, 'files/x/a.pdf'), 0o000);
  const result = await prepareStorage(root, target);
  assert.equal(result.dir, legacy); assert.equal(result.notice.kind, 'failed');
  assert.deepEqual(await readdir(dirname(target)), [], '하다 만 사본도 남기지 않는다');
});

test('새 자리의 기록을 읽을 수 없어도 예전 기록으로 돌아가지 않는다', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async t => {
  const { root, target, put } = await setup(t);
  await put(target, { 'job-search.json': '지금' });
  await chmod(target, 0o000);
  const result = await prepareStorage(root, target);
  await chmod(target, 0o700);
  assert.equal(result.dir, target);
});

test('옮기다 꺼진 흔적은 치우고 원본에서 다시 옮긴다', async t => {
  const { root, target, put } = await setup(t);
  await put(`${target}.moving-abc`, { 'job-search.json': '{"ver' });
  assert.equal((await prepareStorage(root, target)).notice.kind, 'moved');
  assert.deepEqual(await readdir(dirname(target)), ['data']);
  assert.equal(JSON.parse(await readFile(join(target, 'job-search.json'), 'utf8')).revision, 7);
});

test('옮긴 자리가 사라졌으면 남겨 둔 원본을 다시 가져오고 그렇다고 알린다', async t => {
  const { root, target } = await setup(t);
  await prepareStorage(root, target); await rm(target, { recursive: true });
  assert.equal((await prepareStorage(root, target)).notice.kind, 'restored');
});

test('data를 직접 다른 폴더로 이어 두었으면 그대로 쓴다', async t => {
  const { base, root, target, put, legacy } = await setup(t, null);
  await put(join(base, 'sync'), { 'job-search.json': '{}' });
  await symlink(join(base, 'sync'), legacy, 'junction');
  assert.deepEqual(await prepareStorage(root, target), { dir: legacy, notice: null });
  assert.ok(await missing(target));
});

test('서버: 켤 때 옮기고 새 자리에 저장하며, 예전 서버가 켜져 있으면 옮기지 않는다', async t => {
  const { base, root, running, legacy } = await setup(t, { 'job-search.json': JSON.stringify({ version: 1, revision: 7, postings: [], experiences: [], calendarEvents: [] }) });
  await cp(join(project, 'server.mjs'), join(root, 'server.mjs')); await cp(join(project, 'lib'), join(root, 'lib'), { recursive: true });
  const home = join(base, 'user'); await mkdir(home);
  const env = { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, 'local'), XDG_DATA_HOME: join(home, 'share'), JIWON_TAILNET_HOST: '' };
  delete env.JOB_TRACKER_DATA_PATH;
  const target = defaultDataDir({ env, home });
  assert.ok(target.startsWith(base), '시험이 진짜 기록 폴더를 쓰지 않는다');
  // 빈 포트를 하나 잡아 '예전 서버가 켜져 있는' 상황을 만든다.
  const blocker = createServer(socket => socket.destroy()); await new Promise(resolve => blocker.listen(0, '127.0.0.1', resolve));
  running.push(() => new Promise(resolve => blocker.close(resolve))); // 이미 닫혔어도 괜찮다
  env.PORT = String(blocker.address().port);
  const start = () => {
    const child = spawn(process.execPath, ['server.mjs'], { cwd: root, env, stdio: 'ignore' }); const exited = new Promise(resolve => child.on('exit', resolve));
    running.push(async () => { child.kill(); await exited; }); return { exited };
  };
  await start().exited;
  assert.ok(await missing(target), '포트를 못 잡은 서버는 기록을 옮기지 않는다');
  await new Promise(resolve => blocker.close(resolve));

  start();
  const url = `http://127.0.0.1:${env.PORT}`; const app = { 'x-jiwon-ilji': '1' };
  let loaded;
  for (let attempt = 0; attempt < 60 && !loaded; attempt++) loaded = await fetch(`${url}/api/data`).then(response => response.json(), () => new Promise(resolve => setTimeout(resolve, 100)));
  assert.equal(loaded.revision, 7);
  assert.equal((await fetch(`${url}/api/storage`)).status, 403);
  const first = await (await fetch(`${url}/api/storage`, { headers: app })).json();
  assert.deepEqual([first.folder, first.notice.kind], [target, 'moved']);
  assert.equal((await (await fetch(`${url}/api/storage`, { headers: app })).json()).notice, null, '한 번만 알린다');
  assert.equal((await fetch(`${url}/api/storage/open`, { method: 'POST' })).status, 403);
  const saved = await (await fetch(`${url}/api/data`, { method: 'PUT', body: JSON.stringify(loaded) })).json();
  assert.equal(saved.revision, 8);
  assert.equal(JSON.parse(await readFile(join(target, 'job-search.json'), 'utf8')).revision, 8);
  assert.equal(JSON.parse(await readFile(join(legacy, 'job-search.json'), 'utf8')).revision, 7, '원본은 더 바뀌지 않는다');
});
