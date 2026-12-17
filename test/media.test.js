const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const { createApp } = require('../server');
const { detectImageFormat } = require('../utils/magicBytes');
const { createWatermarkSvg, escapeXml, normalizeQuality, normalizeWatermark } = require('../services/mediaService');

let root;
let uploadsDir;
let server;
let base;
let jpegBuf;
let pngBuf;
let webpBuf;

function startApp() {
  return new Promise((resolve) => {
    const app = createApp({ uploadsDir, publicDir: path.join(__dirname, '..', 'public') });
    const s = app.listen(0, () => resolve(s));
  });
}

function upload(buffer, { name = 'photo.jpg', type = 'image/jpeg', watermark, quality, field = 'image' } = {}) {
  const form = new FormData();
  form.append(field, new Blob([buffer], { type }), name);
  if (watermark !== undefined) form.append('watermark', watermark);
  if (quality !== undefined) form.append('quality', String(quality));
  return fetch(`${base}/api/images`, { method: 'POST', body: form });
}

const imageFiles = () => fs.readdirSync(uploadsDir).filter((f) => f.endsWith('.webp'));

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'lab42-'));
  uploadsDir = path.join(root, 'uploads');
  const raw = await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 200, g: 80, b: 40 } } })
    .composite([{ input: Buffer.from('<svg width="400" height="300" xmlns="http://www.w3.org/2000/svg"><circle cx="200" cy="150" r="120" fill="blue"/></svg>'), gravity: 'center' }])
    .raw().toBuffer();
  jpegBuf = await sharp(raw, { raw: { width: 800, height: 600, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
  pngBuf = await sharp(raw, { raw: { width: 800, height: 600, channels: 3 } }).png().toBuffer();
  webpBuf = await sharp(raw, { raw: { width: 800, height: 600, channels: 3 } }).webp().toBuffer();
  server = await startApp();
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
});

test('detectImageFormat: jpeg, png, webp', () => {
  assert.equal(detectImageFormat(jpegBuf), 'jpeg');
  assert.equal(detectImageFormat(pngBuf), 'png');
  assert.equal(detectImageFormat(webpBuf), 'webp');
});

test('detectImageFormat: пустые и короткие буферы без исключений', () => {
  assert.equal(detectImageFormat(Buffer.alloc(0)), null);
  assert.equal(detectImageFormat(Buffer.from([0xff, 0xd8, 0xff])), null);
  assert.equal(detectImageFormat(Buffer.alloc(11)), null);
  assert.equal(detectImageFormat(null), null);
  assert.equal(detectImageFormat(undefined), null);
  assert.equal(detectImageFormat('text'), null);
});

test('detectImageFormat: WAV/AVI с RIFF не считаются WebP', () => {
  const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVEfmt '), Buffer.alloc(8)]);
  const avi = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('AVI LIST'), Buffer.alloc(8)]);
  assert.equal(detectImageFormat(wav), null);
  assert.equal(detectImageFormat(avi), null);
});

test('detectImageFormat: текст и GIF отклоняются', () => {
  assert.equal(detectImageFormat(Buffer.from('просто обычный текст в файле')), null);
  assert.equal(detectImageFormat(Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(20)])), null);
});

test('escapeXml экранирует спецсимволы', () => {
  assert.equal(escapeXml(`<a href="x">&'</a>`), '&lt;a href=&quot;x&quot;&gt;&amp;&apos;&lt;/a&gt;');
});

test('createWatermarkSvg не превышает размеры картинки', () => {
  const svg = createWatermarkSvg('Hello', 100, 20).toString();
  assert.match(svg, /width="100"/);
  assert.match(svg, /height="20"/);
  assert.match(createWatermarkSvg('Hello', 2000, 2000).toString(), /width="400" height="48"/);
});

test('normalizeQuality: по умолчанию 80, диапазон 30..95', () => {
  assert.equal(normalizeQuality(undefined), 80);
  assert.equal(normalizeQuality(''), 80);
  assert.equal(normalizeQuality('50'), 50);
  assert.equal(normalizeQuality(30), 30);
  assert.equal(normalizeQuality(95), 95);
  for (const bad of [29, 96, 'abc', 50.5, -1]) assert.throws(() => normalizeQuality(bad), /от 30 до 95/, String(bad));
});

test('normalizeWatermark: обрезка до 30 символов', () => {
  assert.equal(normalizeWatermark('a'.repeat(50)).length, 30);
  assert.equal(normalizeWatermark('   '), '');
  assert.equal(normalizeWatermark(undefined), '');
});

test('POST: JPEG даёт 201, два webp-файла, метаданные', async () => {
  const res = await upload(jpegBuf, { watermark: 'Тест', quality: 70 });
  assert.equal(res.status, 201);
  const meta = await res.json();
  assert.match(meta.id, /^[0-9a-f-]{36}$/);
  assert.equal(meta.format, 'jpeg');
  assert.equal(meta.originalSize, jpegBuf.length);
  assert.equal(meta.quality, 70);
  assert.equal(meta.width, 800);
  assert.equal(meta.height, 600);
  assert.equal(meta.thumbUrl, `/uploads/${meta.id}-thumb.webp`);
  assert.equal(meta.fullUrl, `/uploads/${meta.id}-full.webp`);
  const expected = Number(((1 - meta.processedSize / meta.originalSize) * 100).toFixed(1));
  assert.equal(meta.savedPercent, expected);

  const thumb = await sharp(path.join(uploadsDir, `${meta.id}-thumb.webp`)).metadata();
  assert.equal(thumb.format, 'webp');
  assert.equal(thumb.width, 300);
  assert.equal(thumb.height, 300);
  const full = await sharp(path.join(uploadsDir, `${meta.id}-full.webp`)).metadata();
  assert.equal(full.format, 'webp');
  assert.equal(full.width, 800);
});

test('POST: PNG и WebP принимаются', async () => {
  assert.equal((await upload(pngBuf, { name: 'a.png', type: 'image/png' })).status, 201);
  assert.equal((await upload(webpBuf, { name: 'a.webp', type: 'image/webp' })).status, 201);
});

test('POST: поддельный fake.jpg с текстом даёт 400 и ничего не пишется', async () => {
  const before = fs.readdirSync(uploadsDir).length;
  const res = await upload(Buffer.from('Это обычный текст, а не картинка, длиннее двенадцати байт'), { name: 'fake.jpg' });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /изображени/);
  assert.equal(fs.readdirSync(uploadsDir).length, before);
});

test('POST: повреждённый JPEG (заголовок + мусор) даёт 400 и ничего не пишется', async () => {
  const before = fs.readdirSync(uploadsDir).length;
  const broken = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(500)]);
  const res = await upload(broken);
  assert.equal(res.status, 400);
  assert.equal(fs.readdirSync(uploadsDir).length, before);
});

test('POST: файл больше 5 МБ даёт 413', async () => {
  const big = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(6 * 1024 * 1024)]);
  const res = await upload(big);
  assert.equal(res.status, 413);
  assert.match((await res.json()).error, /5 МБ/);
});

test('POST: без файла даёт 400', async () => {
  const form = new FormData();
  form.append('watermark', 'x');
  const res = await fetch(`${base}/api/images`, { method: 'POST', body: form });
  assert.equal(res.status, 400);
});

test('POST: неверное поле файла даёт 400', async () => {
  const res = await upload(jpegBuf, { field: 'photo' });
  assert.equal(res.status, 400);
});

test('POST: качество вне диапазона даёт 400', async () => {
  const before = imageFiles().length;
  assert.equal((await upload(jpegBuf, { quality: 10 })).status, 400);
  assert.equal((await upload(jpegBuf, { quality: 99 })).status, 400);
  assert.equal((await upload(jpegBuf, { quality: 'abc' })).status, 400);
  assert.equal(imageFiles().length, before);
});

test('POST: EXIF Orientation применяется, EXIF удалён', async () => {
  const tilted = await sharp({ create: { width: 200, height: 100, channels: 3, background: '#33aa66' } })
    .jpeg().withMetadata({ orientation: 6 }).toBuffer();
  assert.equal((await sharp(tilted).metadata()).orientation, 6);
  const res = await upload(tilted);
  assert.equal(res.status, 201);
  const meta = await res.json();
  assert.equal(meta.width, 100);
  assert.equal(meta.height, 200);
  const full = await sharp(path.join(uploadsDir, `${meta.id}-full.webp`)).metadata();
  assert.equal(full.width, 100);
  assert.equal(full.height, 200);
  assert.equal(full.exif, undefined);
  assert.ok(!full.orientation || full.orientation === 1);
});

test('POST: большая картинка уменьшается до 1200, маленькая не растягивается', async () => {
  const large = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#445566' } }).png().toBuffer();
  const a = await (await upload(large, { name: 'l.png', type: 'image/png' })).json();
  assert.equal(a.width, 1200);
  assert.equal(a.height, 800);
  const small = await sharp({ create: { width: 100, height: 80, channels: 3, background: '#445566' } }).png().toBuffer();
  const b = await (await upload(small, { name: 's.png', type: 'image/png' })).json();
  assert.equal(b.width, 100);
  assert.equal(b.height, 80);
});

test('POST: водяной знак на крошечной картинке не вызывает ошибку sharp', async () => {
  const tiny = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#ffffff' } }).png().toBuffer();
  const res = await upload(tiny, { name: 't.png', type: 'image/png', watermark: 'Очень длинный водяной знак для крошечной картинки' });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).watermark.length, 30);
});

test('POST: спецсимволы в водяном знаке не ломают SVG', async () => {
  const res = await upload(jpegBuf, { watermark: `<script>&"'</script>` });
  assert.equal(res.status, 201);
});

test('POST: водяной знак меняет итоговую картинку', async () => {
  const plain = await (await upload(jpegBuf)).json();
  const marked = await (await upload(jpegBuf, { watermark: 'Watermark' })).json();
  const a = fs.readFileSync(path.join(uploadsDir, `${plain.id}-full.webp`));
  const b = fs.readFileSync(path.join(uploadsDir, `${marked.id}-full.webp`));
  assert.ok(!a.equals(b));
});

test('имена файлов уникальны, оригинальное имя не используется', async () => {
  const a = await (await upload(jpegBuf, { name: '../../evil.jpg' })).json();
  const b = await (await upload(jpegBuf, { name: '../../evil.jpg' })).json();
  assert.notEqual(a.id, b.id);
  assert.ok(!fs.readdirSync(uploadsDir).some((f) => f.includes('evil')));
});

test('GET /api/images: новые сверху', async () => {
  const first = await (await upload(jpegBuf)).json();
  const second = await (await upload(jpegBuf)).json();
  const list = await (await fetch(`${base}/api/images`)).json();
  assert.equal(list[0].id, second.id);
  assert.equal(list[1].id, first.id);
});

test('GET /uploads отдаёт файлы статикой', async () => {
  const meta = await (await upload(jpegBuf)).json();
  const res = await fetch(`${base}${meta.thumbUrl}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/webp');
  await res.arrayBuffer();
});

test('DELETE: удаляет оба файла и запись, повтор даёт 404', async () => {
  const meta = await (await upload(jpegBuf)).json();
  const res = await fetch(`${base}/api/images/${meta.id}`, { method: 'DELETE' });
  assert.equal(res.status, 200);
  assert.ok(!fs.existsSync(path.join(uploadsDir, `${meta.id}-thumb.webp`)));
  assert.ok(!fs.existsSync(path.join(uploadsDir, `${meta.id}-full.webp`)));
  const list = await (await fetch(`${base}/api/images`)).json();
  assert.ok(!list.some((i) => i.id === meta.id));
  assert.equal((await fetch(`${base}/api/images/${meta.id}`, { method: 'DELETE' })).status, 404);
});

test('DELETE: несуществующий и подозрительный id дают 404', async () => {
  assert.equal((await fetch(`${base}/api/images/${crypto.randomUUID()}`, { method: 'DELETE' })).status, 404);
  assert.equal((await fetch(`${base}/api/images/..%2Fmanifest`, { method: 'DELETE' })).status, 404);
  assert.equal((await fetch(`${base}/api/images/abc`, { method: 'DELETE' })).status, 404);
});

test('параллельные загрузки не теряют записи в manifest.json', async () => {
  const before = (await (await fetch(`${base}/api/images`)).json()).length;
  const results = await Promise.all(Array.from({ length: 6 }, () => upload(jpegBuf)));
  assert.ok(results.every((r) => r.status === 201));
  const after = (await (await fetch(`${base}/api/images`)).json()).length;
  assert.equal(after, before + 6);
});

test('реестр переживает перезапуск сервера', async () => {
  const meta = await (await upload(jpegBuf)).json();
  server.close();
  server = await startApp();
  base = `http://127.0.0.1:${server.address().port}`;
  const list = await (await fetch(`${base}/api/images`)).json();
  assert.ok(list.some((i) => i.id === meta.id));
});

test('index.html отдаётся и содержит форму', async () => {
  const text = await (await fetch(`${base}/`)).text();
  assert.match(text, /type="range"/);
  assert.match(text, /Загрузить/);
});
