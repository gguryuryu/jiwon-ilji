// 기록 폴더 정하기: 앱 폴더를 지우거나 새로 받아도 기록이 남도록, 기록은 앱 폴더 밖의 정해진 자리에 둔다.
// 예전 버전이 앱 폴더의 data/에 둔 기록은 처음 켤 때 한 번 옮긴다. 원본은 지우지 않고, 복사가 맞는지 확인한 뒤에만 새 자리를 쓴다.
import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { cp, lstat, mkdir, readdir, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';

export const NOTE = '읽어 주세요 - 기록 위치.txt'; // 앱 폴더의 예전 data/에 남기는 안내
const recordNames = ['job-search.json', 'settings.json', 'files', 'backups'];
const ignored = name => name === '.DS_Store' || name === NOTE;

export function defaultDataDir({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  if (platform === 'win32') return join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'jiwon-ilji', 'data');
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'jiwon-ilji', 'data');
  return join(env.XDG_DATA_HOME || join(home, '.local', 'share'), 'jiwon-ilji', 'data');
}

// 없는 것과 읽지 못하는 것을 구분한다. 권한 문제로 못 읽는 기록을 '없다'고 보고 예전 기록을 열면 안 된다.
async function exists(path) {
  try { await lstat(path); return true; }
  catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false; throw error; }
}
const hasRecords = async dir => { for (const name of recordNames) if (await exists(join(dir, name))) return true; return false; };

async function listFiles(dir, prefix = '') {
  const found = [];
  for (const entry of await readdir(join(dir, prefix), { withFileTypes: true })) {
    if (ignored(entry.name)) continue;
    const path = join(prefix, entry.name);
    if ((entry.isSymbolicLink() ? await stat(join(dir, path)) : entry).isDirectory()) found.push(...await listFiles(dir, path));
    else found.push(path);
  }
  return found.sort();
}

async function digest(path) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

async function assertSame(from, to) {
  const [before, after] = await Promise.all([listFiles(from), listFiles(to)]);
  if (before.join('\n') !== after.join('\n')) throw new Error('옮긴 파일 목록이 원본과 달라요.');
  for (const path of before) if (await digest(join(from, path)) !== await digest(join(to, path))) throw new Error(`옮긴 파일이 원본과 달라요: ${path}`);
}

// 윈도우에서는 백신이 방금 쓴 파일을 잠깐 붙잡고 있을 수 있어 몇 번 더 해 본다.
async function renameRetry(from, to) {
  for (let attempt = 0; ; attempt++) {
    try { return await rename(from, to); }
    catch (error) {
      if (attempt >= 6 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
      await new Promise(resolve => setTimeout(resolve, 50 * 2 ** attempt));
    }
  }
}

const writeNote = (dir, text) => writeFile(join(dir, NOTE), text.replace(/\n/g, process.platform === 'win32' ? '\r\n' : '\n')).catch(() => {});

// 옆자리에 통째로 복사해 확인한 뒤 이름을 바꿔 끼운다. 도중에 꺼지거나 실패하면 새 자리는 생기지 않는다.
async function moveRecords(legacy, target) {
  const parent = dirname(target);
  await mkdir(parent, { recursive: true });
  for (const name of await readdir(parent)) if (name.startsWith(`${basename(target)}.moving-`)) await rm(join(parent, name), { recursive: true, force: true });
  const temporary = `${target}.moving-${randomUUID()}`;
  try {
    // dereference: 예전 data/ 안에 다른 곳을 가리키는 링크가 있어도 내용을 가져온다.
    await cp(legacy, temporary, { recursive: true, dereference: true, preserveTimestamps: true, errorOnExist: true, force: false, mode: constants.COPYFILE_FICLONE, filter: path => !ignored(basename(path)) });
    await assertSame(legacy, temporary);
    await rm(join(target, '.DS_Store'), { force: true });
    await rmdir(target).catch(error => { if (error.code !== 'ENOENT') throw error; }); // 비어 있는 폴더만 치운다
    await renameRetry(temporary, target);
  } catch (error) { await rm(temporary, { recursive: true, force: true }).catch(() => {}); throw error; }
}

// 쓸 기록 폴더와, 화면에 알릴 일을 돌려준다. 다른 서버가 예전 자리에 저장하는 중에 옮기지 않도록 포트를 잡은 뒤에 부른다.
// notice: moved(옮김) · restored(옮긴 자리가 사라져 남겨 둔 원본에서 다시 가져옴) · leftover(이 앱 폴더에 쓰지 않는 기록이 따로 있음) · failed(못 옮겨 예전 자리를 계속 씀)
export async function prepareStorage(root, target = defaultDataDir()) {
  const legacy = join(root, 'data');
  try {
    const old = await lstat(legacy).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    // data를 직접 다른 곳(동기화 폴더 등)으로 이어 둔 사람은 그 자리를 그대로 쓴다.
    if (old?.isSymbolicLink()) return { dir: legacy, notice: null };
    const hasOld = Boolean(old) && await hasRecords(legacy);
    if (await exists(target) && (await readdir(target)).some(name => !ignored(name))) {
      if (!hasOld || await exists(join(legacy, NOTE))) return { dir: target, notice: null };
      await writeNote(legacy, `지원일지는 이제 아래 폴더의 기록을 씁니다.\n${target}\n\n이 폴더의 기록은 합쳐지지 않았고 쓰이지 않습니다. 필요하면 앱의 '백업 · 복원 → 백업에서 복원'으로 이 폴더의 job-search.json을 고르세요(지금 기록은 바뀝니다).\n`);
      return { dir: target, notice: { kind: 'leftover', from: legacy } };
    }
    if (!hasOld) return { dir: target, notice: null };
    const again = await exists(join(legacy, NOTE));
    await moveRecords(legacy, target);
    await writeNote(legacy, `지원일지의 기록을 아래 폴더로 복사했습니다. 이제 그 폴더의 기록을 씁니다.\n${target}\n\n이 폴더에는 옮기던 때의 기록이 그대로 남아 있고, 더는 바뀌지 않습니다. 새 폴더의 기록이 잘 보이면 지워도 됩니다.\n`);
    return { dir: target, notice: { kind: again ? 'restored' : 'moved', from: legacy } };
  } catch (error) {
    // 새 자리에 이미 기록이 있으면 읽기에 실패해도 예전 기록으로 돌아가지 않는다(예전 기록 위에 이어 쓰면 둘로 갈라진다).
    const moved = await exists(join(target, 'job-search.json')).catch(() => true);
    console.error(`기록 폴더를 준비하지 못했어요: ${error.message}`);
    return moved ? { dir: target, notice: null } : { dir: legacy, notice: { kind: 'failed', from: legacy, reason: error.code || error.message } };
  }
}
