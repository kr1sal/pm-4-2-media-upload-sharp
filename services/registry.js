const fs = require('fs/promises');
const path = require('path');

function createRegistry(uploadsDir) {
  const file = path.join(uploadsDir, 'manifest.json');
  let queue = Promise.resolve();

  async function read() {
    try {
      const parsed = JSON.parse(await fs.readFile(file, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
  }

  async function write(items) {
    await fs.mkdir(uploadsDir, { recursive: true });
    const tmp = `${file}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(items, null, 2));
    await fs.rename(tmp, file);
  }

  function update(mutator) {
    const run = queue.then(async () => {
      const items = await read();
      const result = await mutator(items);
      await write(items);
      return result;
    });
    queue = run.catch(() => {});
    return run;
  }

  return {
    list: () => queue.then(read),
    add: (entry) => update((items) => { items.unshift(entry); return entry; }),
    remove: (id) => update((items) => {
      const index = items.findIndex((i) => i.id === id);
      if (index === -1) return null;
      return items.splice(index, 1)[0];
    })
  };
}

module.exports = { createRegistry };
