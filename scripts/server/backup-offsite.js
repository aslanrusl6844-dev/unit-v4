// Отправка ЗАШИФРОВАННОЙ копии базы в отдельное закрытое хранилище Cloudflare R2.
// Запускает backup.sh на сервере: node backup-offsite.js <файл.enc>
// Бакет — BACKUP_R2_BUCKET (по умолчанию mymarket-backups). В публичный бакет с фото не кладём никогда.
const fs = require('node:fs');
const path = require('node:path');

const KEEP_DAYS = 30, KEEP_MIN = 7, PREFIX = 'db/';

/** Какие старые копии удалить: старше 30 дней, но последние 7 остаются всегда. */
function toDelete(objects, now = Date.now()) {
  return objects.filter((o) => o.Key && o.Key.startsWith(PREFIX) && o.Key.endsWith('.dump.enc'))
    .sort((a, b) => new Date(b.LastModified) - new Date(a.LastModified))
    .slice(KEEP_MIN).filter((o) => now - new Date(o.LastModified) > KEEP_DAYS * 864e5).map((o) => o.Key);
}

async function main(file, env = process.env, sdk = require('@aws-sdk/client-s3')) {
  const need = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'].filter((k) => !env[k]);
  if (need.length) throw new Error('не заданы ' + need.join(', '));
  const Bucket = (env.BACKUP_R2_BUCKET || 'mymarket-backups').trim();
  if (Bucket === (env.R2_BUCKET_NAME || '').trim()) throw new Error('бакет для копий совпадает с публичным бакетом фото — не отправляю');
  const head = Buffer.alloc(8);
  const fd = fs.openSync(file, 'r'); fs.readSync(fd, head, 0, 8, 0); fs.closeSync(fd);
  if (!file.endsWith('.enc') || head.toString('latin1') !== 'Salted__') throw new Error('файл не зашифрован — не отправляю');
  const s3 = new sdk.S3Client({
    region: 'auto', endpoint: `https://${env.R2_ACCOUNT_ID.trim()}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: (env.BACKUP_R2_ACCESS_KEY_ID || env.R2_ACCESS_KEY_ID).trim(), secretAccessKey: (env.BACKUP_R2_SECRET_ACCESS_KEY || env.R2_SECRET_ACCESS_KEY).trim() },
    requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
  });
  const Key = PREFIX + path.basename(file), size = fs.statSync(file).size;
  const put = () => s3.send(new sdk.PutObjectCommand({ Bucket, Key, Body: fs.createReadStream(file), ContentLength: size, ContentType: 'application/octet-stream' }));
  try { await put(); } catch (e) {
    if (e.name !== 'NoSuchBucket') throw e;
    await s3.send(new sdk.CreateBucketCommand({ Bucket }));
    await put();
  }
  const h = await s3.send(new sdk.HeadObjectCommand({ Bucket, Key }));
  if (h.ContentLength !== size) throw new Error('размер копии в хранилище не совпал');
  const list = await s3.send(new sdk.ListObjectsV2Command({ Bucket, Prefix: PREFIX, MaxKeys: 1000 }));
  const old = toDelete(list.Contents || []);
  if (old.length) await s3.send(new sdk.DeleteObjectsCommand({ Bucket, Delete: { Objects: old.map((k) => ({ Key: k })), Quiet: true } }));
  return { key: Key, size, deleted: old.length };
}
module.exports = { main, toDelete };
if (require.main === module) {
  main(process.argv[2]).then((r) => console.log(`offsite ok ${r.key} ${r.size} (старых удалено: ${r.deleted})`))
    .catch((e) => { console.error('offsite ошибка:', e.name, String(e.message).slice(0, 200)); process.exit(1); });
}
