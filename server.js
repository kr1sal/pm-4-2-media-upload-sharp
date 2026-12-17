const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const express = require('express');
const multer = require('multer');
const { processImage, ImageError } = require('./services/mediaService');
const { createRegistry } = require('./services/registry');
const { detectImageFormat } = require('./utils/magicBytes');

const MAX_FILE_SIZE = 5 * 1024 * 1024;
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function createApp({
  uploadsDir = path.join(__dirname, 'uploads'),
  publicDir = path.join(__dirname, 'public')
} = {}) {
  fs.mkdirSync(uploadsDir, { recursive: true });

  const app = express();
  const registry = createRegistry(uploadsDir);
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_FILE_SIZE, files: 1 }
  });

  app.use(express.static(publicDir));
  app.use('/uploads', express.static(uploadsDir, { index: false }));

  app.post('/api/images', upload.single('image'), async (req, res, next) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: 'Файл не передан (поле image)' });
      }
      if (!detectImageFormat(req.file.buffer)) {
        return res.status(400).json({ error: 'Файл не является допустимым изображением (JPEG, PNG или WebP)' });
      }
      const meta = await processImage(req.file.buffer, {
        uploadsDir,
        watermarkText: req.body.watermark,
        quality: req.body.quality
      });
      await registry.add(meta);
      res.status(201).json(meta);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/images', async (req, res, next) => {
    try {
      res.json(await registry.list());
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/images/:id', async (req, res, next) => {
    try {
      const { id } = req.params;
      if (!ID_PATTERN.test(id)) return res.status(404).json({ error: 'Изображение не найдено' });
      const removed = await registry.remove(id);
      if (!removed) return res.status(404).json({ error: 'Изображение не найдено' });
      for (const suffix of ['thumb', 'full']) {
        await fsp.rm(path.join(uploadsDir, `${id}-${suffix}.webp`), { force: true });
      }
      res.json({ ok: true, id });
    } catch (err) {
      next(err);
    }
  });

  app.use((err, req, res, next) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ error: 'Файл превышает лимит 5 МБ' });
      }
      return res.status(400).json({ error: 'Ошибка загрузки: ' + err.code });
    }
    if (err instanceof ImageError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error(err);
    if (res.headersSent) return res.end();
    res.status(500).json({ error: 'Внутренняя ошибка сервера' });
  });

  return app;
}

if (require.main === module) {
  const port = process.env.PORT || 3000;
  createApp().listen(port, () => console.log(`http://localhost:${port}`));
}

module.exports = { createApp, MAX_FILE_SIZE };
