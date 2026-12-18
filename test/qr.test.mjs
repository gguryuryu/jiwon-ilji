// QR 코드 만들기: 크기·위치 찾기 무늬·길이 제한을 확인한다(실제로 읽히는지는 만들 때 카메라·맥 QR 인식기로 확인했다).
import test from 'node:test';
import assert from 'node:assert/strict';
import { qrMatrix, qrSvg } from '../js/qr.js';

const finderAt = (modules, top, left) => {
  const rows = [];
  for (let y = 0; y < 7; y++) rows.push(modules[top + y].slice(left, left + 7).map(dark => (dark ? 1 : 0)).join(''));
  return rows.join('/');
};
const finder = '1111111/1000001/1011101/1011101/1011101/1000001/1111111';

test('QR: 글이 길수록 큰 버전을 쓰고, 세 모서리에 위치 찾기 무늬가 있다', () => {
  for (const [text, version] of [['A', 1], ['https://my-mac.tail1234.ts.net', 3], ['x'.repeat(130), 8], ['u'.repeat(210), 10]]) {
    const modules = qrMatrix(text);
    const size = version * 4 + 17;
    assert.equal(modules.length, size, text.slice(0, 20));
    assert.ok(modules.every(row => row.length === size));
    assert.equal(finderAt(modules, 0, 0), finder);
    assert.equal(finderAt(modules, 0, size - 7), finder);
    assert.equal(finderAt(modules, size - 7, 0), finder);
    assert.equal(modules[size - 8][8], true, '고정된 검은 칸');
  }
});

test('QR: 너무 긴 글은 오류, SVG는 흰 바탕에 4칸 여백', () => {
  assert.throws(() => qrMatrix('a'.repeat(300)), /너무 길어요/);
  const svg = qrSvg('https://example.com', { label: '주소 <QR> "따옴표"' });
  assert.match(svg, /viewBox="0 0 33 33"/);
  assert.match(svg, /fill="#fff"/);
  assert.match(svg, /aria-label="주소 &lt;QR&gt; &quot;따옴표&quot;"/);
});
