import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, link, mkdir, mkdtemp, open, readFile, readdir, realpath, rm, stat, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { validateDataDir } from '../server/index.mjs';

const magic = Buffer.from('SPBTECH1');
const headerSize = magic.length + 12;
const tagSize = 16;
const day = 86_400_000;
const backupName = /^practice-\d{4}-\d{2}-\d{2}T[\d-]+Z-[a-f\d]{16}\.spbieiu-backup$/;

async function loadKey(path) {
  if (!path) throw new Error('Не настроен BACKUP_KEY_FILE.');
  validateDataDir(path);
  const permissions = await stat(path);
  if (!permissions.isFile() || (process.platform !== 'win32' && (permissions.mode & 0o077))) {
    throw new Error('Ключ резервной копии должен быть закрытым файлом.');
  }
  const key = await readFile(path);
  if (key.length !== 32) throw new Error('Ключ резервной копии должен содержать 32 байта.');
  return key;
}

function verify(db) {
  const check = db.prepare('PRAGMA quick_check').get();
  if (check?.quick_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').get() ||
      db.prepare(`SELECT a.id FROM attachments a LEFT JOIN attachment_contents c ON c.attachment_id=a.id
        WHERE c.content IS NULL OR length(c.content)<>a.size LIMIT 1`).get()) {
    throw new Error('Проверка базы или вложений не пройдена.');
  }
}

async function encrypt(input, output, key) {
  const iv = randomBytes(12);
  const header = Buffer.concat([magic, iv]);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(header);
  const file = await open(output, 'wx', 0o600);
  try {
    await file.writeFile(header);
    await pipeline(createReadStream(input), cipher, createWriteStream(output, { flags: 'a' }));
    const tag = cipher.getAuthTag();
    await file.write(tag, 0, tag.length, (await file.stat()).size);
    await file.sync();
  } finally {
    await file.close();
  }
}

async function decrypt(input, output, key) {
  const file = await open(input, 'r');
  try {
    const { size } = await file.stat();
    if (size <= headerSize + tagSize) throw new Error('Резервная копия повреждена.');
    const header = Buffer.alloc(headerSize);
    const tag = Buffer.alloc(tagSize);
    await file.read(header, 0, header.length, 0);
    await file.read(tag, 0, tag.length, size - tag.length);
    if (!header.subarray(0, magic.length).equals(magic)) throw new Error('Неверный формат резервной копии.');
    const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(magic.length));
    decipher.setAAD(header);
    decipher.setAuthTag(tag);
    await pipeline(file.createReadStream({ start: headerSize, end: size - tagSize - 1, autoClose: false }),
      decipher, createWriteStream(output, { flags: 'wx', mode: 0o600 }));
  } finally {
    await file.close();
  }
}

export async function createBackup({ dataDir, destination, keyPath, retentionDays = 7 }) {
  validateDataDir(dataDir);
  validateDataDir(destination);
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 365) throw new Error('Неверный срок хранения копий.');
  const key = await loadKey(keyPath);
  await mkdir(destination, { recursive: true, mode: 0o700 });
  const keyFromDestination = relative(await realpath(destination), await realpath(keyPath));
  if (!isAbsolute(keyFromDestination) && keyFromDestination.split(/[\\/]/)[0] !== '..') {
    throw new Error('Ключ должен храниться отдельно от каталога резервных копий.');
  }
  const staging = await mkdtemp(join(dataDir, '.backup-'));
  const timestamp = new Date().toISOString().replaceAll(/[:.]/g, '-');
  const name = `practice-${timestamp}-${randomBytes(8).toString('hex')}.spbieiu-backup`;
  const partial = join(destination, `.${name}.partial`);
  try {
    const snapshot = join(staging, 'snapshot.sqlite');
    const source = new DatabaseSync(join(dataDir, 'practice.sqlite'), { readOnly: true });
    try { await backup(source, snapshot); }
    finally { source.close(); }
    if (process.platform !== 'win32') await chmod(snapshot, 0o600);
    const copy = new DatabaseSync(snapshot);
    try {
      copy.exec(`PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON;
        DELETE FROM sessions; DELETE FROM login_attempts;`);
      if (copy.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='administrator_sessions'").get()) {
        copy.exec('DELETE FROM administrator_sessions');
      }
      copy.exec('VACUUM');
      verify(copy);
    } finally { copy.close(); }
    await encrypt(snapshot, partial, key);
    await link(partial, join(destination, name));
    const cutoff = Date.now() - retentionDays * day;
    for (const entry of await readdir(destination, { withFileTypes: true })) {
      if (!entry.isFile() || !backupName.test(entry.name)) continue;
      const path = join(destination, entry.name);
      if ((await stat(path)).mtimeMs < cutoff) await unlink(path);
    }
    return join(destination, name);
  } finally {
    await rm(partial, { force: true });
    await rm(staging, { recursive: true, force: true });
  }
}

export async function restoreBackup({ input, destination, keyPath }) {
  validateDataDir(destination);
  const key = await loadKey(keyPath);
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
  await mkdir(destination, { mode: 0o700 });
  const snapshot = join(destination, '.restore.sqlite');
  try {
    await decrypt(input, snapshot, key);
    const db = new DatabaseSync(snapshot, { readOnly: true });
    try { verify(db); }
    finally { db.close(); }
    const file = await open(snapshot, 'r+');
    try { await file.sync(); }
    finally { await file.close(); }
    await link(snapshot, join(destination, 'practice.sqlite'));
  } finally {
    await rm(snapshot, { force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const dataDir = resolve(root, process.env.DATA_DIR ?? '.data');
  const keyPath = process.env.BACKUP_KEY_FILE;
  try {
    const [command, input, target] = process.argv.slice(2);
    if (command === 'create' && !input) {
      const destination = resolve(root, process.env.BACKUP_DIR ?? join(dataDir, 'backups'));
      await createBackup({ dataDir, destination, keyPath, retentionDays: Number(process.env.BACKUP_RETENTION_DAYS ?? 7) });
      console.log(JSON.stringify({ event: 'backup_ok' }));
    } else if (command === 'restore' && input && target) {
      await restoreBackup({ input: resolve(input), destination: resolve(target), keyPath });
      console.log(JSON.stringify({ event: 'restore_ok' }));
    } else {
      console.log('node scripts/backup.mjs create | restore <копия> <новая папка>');
      process.exitCode = 2;
    }
  } catch {
    console.error(JSON.stringify({ event: 'backup_or_restore_failed' }));
    process.exitCode = 1;
  }
}
