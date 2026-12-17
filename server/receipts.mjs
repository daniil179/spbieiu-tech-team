import { createHash } from 'node:crypto';
import { transaction } from './database.mjs';
import { HttpError } from './validation.mjs';

export function writeOnce(db, request, input, work, bytes) {
  const key = request.get('idempotency-key');
  if (!key) return transaction(db, work);
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(key)) {
    throw new HttpError(422, 'Некорректный ключ повтора запроса.');
  }
  const identity = [request.account.id, request.path, key.toLowerCase()];
  const digest = createHash('sha256').update(JSON.stringify(input));
  if (bytes) digest.update('\0').update(bytes);
  const signature = digest.digest('hex');

  return transaction(db, () => {
    const now = Date.now();
    db.prepare('DELETE FROM request_receipts WHERE expires<=?').run(now);
    const previous = db.prepare(`SELECT signature,result FROM request_receipts
      WHERE user_id=? AND route=? AND request_key=?`).get(...identity);
    if (previous) {
      if (previous.signature !== signature) throw new HttpError(409, 'Запрос с этим ключом уже использован для других данных.');
      return previous.result;
    }
    const result = work() ?? null;
    db.prepare('INSERT INTO request_receipts(user_id,route,request_key,signature,expires,result) VALUES (?,?,?,?,?,?)')
      .run(...identity, signature, now + 24 * 60 * 60 * 1000, result);
    return result;
  });
}
