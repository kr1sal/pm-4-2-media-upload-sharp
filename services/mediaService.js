const crypto = require('crypto');
const fs = require('fs/promises');
const path = require('path');
const sharp = require('sharp');
const { detectImageFormat } = require('../utils/magicBytes');

const MAX_WATERMARK_LENGTH = 30;
const DEFAULT_QUALITY = 80;
const MIN_QUALITY = 30;
const MAX_QUALITY = 95;
const THUMB_SIZE = 300;
const FULL_MAX_WIDTH = 1200;

class ImageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ImageError';
    this.status = 400;
  }
}

function escapeXml(str) {
  return String(str).replace(/[&<>'"]/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    "'": '&apos;',
    '"': '&quot;'
  }[ch]));
}

function createWatermarkSvg(text, maxWidth, maxHeight) {
  const width = Math.min(maxWidth, 400);
  const height = Math.min(maxHeight, 48);
  const fontSize = Math.max(8, Math.min(18, Math.floor(height * 0.4)));
  const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
  <rect x="0" y="0" width="${width}" height="${height}" rx="6" fill="rgba(0,0,0,0.45)"/>
  <text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" font-family="Arial, sans-serif" font-size="${fontSize}" fill="rgba(255,255,255,0.9)">${escapeXml(text)}</text>
</svg>`;
  return Buffer.from(svg);
}

function normalizeQuality(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_QUALITY;
  const q = Number(value);
  if (!Number.isInteger(q) || q < MIN_QUALITY || q > MAX_QUALITY) {
    throw new ImageError(`Качество должно быть целым числом от ${MIN_QUALITY} до ${MAX_QUALITY}`);
  }
  return q;
}

function normalizeWatermark(value) {
  if (typeof value !== 'string') return '';
  return Array.from(value.trim()).slice(0, MAX_WATERMARK_LENGTH).join('');
}

async function processImage(buffer, options = {}) {
  const { uploadsDir, watermarkText, quality } = options;
  if (!uploadsDir) throw new Error('uploadsDir обязателен');

  const format = detectImageFormat(buffer);
  if (!format) throw new ImageError('Файл не является допустимым изображением (JPEG, PNG или WebP)');

  const q = normalizeQuality(quality);
  const text = normalizeWatermark(watermarkText);

  let sourceMeta;
  let thumbBuffer;
  let fullBuffer;
  let fullInfo;
  try {
    sourceMeta = await sharp(buffer).rotate().metadata();

    thumbBuffer = await sharp(buffer)
      .rotate()
      .resize(THUMB_SIZE, THUMB_SIZE, { fit: 'cover' })
      .webp({ quality: 75 })
      .toBuffer();

    const resized = await sharp(buffer)
      .rotate()
      .resize({ width: FULL_MAX_WIDTH, withoutEnlargement: true })
      .toBuffer({ resolveWithObject: true });

    let pipeline = sharp(resized.data);
    if (text) {
      const svg = createWatermarkSvg(text, resized.info.width, resized.info.height);
      pipeline = pipeline.composite([{ input: svg, gravity: 'southeast' }]);
    }
    const out = await pipeline.webp({ quality: q }).toBuffer({ resolveWithObject: true });
    fullBuffer = out.data;
    fullInfo = out.info;
  } catch (err) {
    if (err instanceof ImageError) throw err;
    throw new ImageError('Изображение повреждено или не может быть обработано');
  }

  const id = crypto.randomUUID();
  const thumbName = `${id}-thumb.webp`;
  const fullName = `${id}-full.webp`;
  await fs.mkdir(uploadsDir, { recursive: true });
  await fs.writeFile(path.join(uploadsDir, thumbName), thumbBuffer);
  await fs.writeFile(path.join(uploadsDir, fullName), fullBuffer);

  const originalSize = buffer.length;
  const processedSize = fullBuffer.length;
  const savedPercent = Number(((1 - processedSize / originalSize) * 100).toFixed(1));

  return {
    id,
    format,
    originalWidth: sourceMeta.width,
    originalHeight: sourceMeta.height,
    originalSize,
    processedSize,
    savedPercent,
    width: fullInfo.width,
    height: fullInfo.height,
    quality: q,
    watermark: text,
    thumbUrl: `/uploads/${thumbName}`,
    fullUrl: `/uploads/${fullName}`,
    createdAt: new Date().toISOString()
  };
}

module.exports = {
  processImage,
  createWatermarkSvg,
  escapeXml,
  normalizeQuality,
  normalizeWatermark,
  ImageError
};
