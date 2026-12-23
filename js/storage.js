// 기록 폴더: 컴퓨터에서 폴더 열기, 기록 자리를 옮겼을 때 한 번 알리기
import { $ } from './dom.js';
import { showToast } from './ui.js';

const headers = { 'X-Jiwon-Ilji': '1' };
const onComputer = /^(?:127\.0\.0\.1|localhost)$/.test(location.hostname);
const button = $('#storage-button');
button.hidden = !onComputer; // 폰에서 누르면 컴퓨터 화면에 폴더가 열려 버린다.

async function openFolder() {
  const response = await fetch('/api/storage/open', { method: 'POST', headers }).catch(() => null);
  if (!response?.ok) showToast('기록 폴더를 열지 못했어요.');
}
button.addEventListener('click', openFolder);

const messages = {
  moved: () => '기록을 앱 폴더 밖의 안전한 곳으로 옮겼어요. 이제 앱을 새로 받아도 기록이 남아요.',
  restored: () => '기록 폴더가 비어 있어서, 앱 폴더에 남아 있던 예전 기록을 가져왔어요. 최근 내용이 빠졌는지 확인해 주세요.',
  leftover: () => '이 앱 폴더에 쓰지 않는 기록이 따로 있어요. 앱 폴더의 data 안에 있는 안내 파일을 봐 주세요.',
  failed: notice => `기록을 앱 폴더 밖으로 옮기지 못해 예전 자리에 계속 저장해요. 앱 폴더를 지우지 마세요. (${notice.reason})`,
};

export async function showStorageNotice() {
  if (!onComputer) return;
  const response = await fetch('/api/storage', { headers }).catch(() => null); if (!response?.ok) return;
  const { notice } = await response.json().catch(() => ({}));
  if (messages[notice?.kind]) showToast(messages[notice.kind](notice), { label: '기록 폴더 열기', run: openFolder });
}
