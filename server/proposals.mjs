import { randomUUID } from 'node:crypto';
import multer from 'multer';
import { appendActivity, transaction } from './database.mjs';
import { writeOnce } from './receipts.mjs';
import { requireRole } from './security.mjs';
import { fileInfo, HttpError, proposalData, textField } from './validation.mjs';

const reviewStates = { revision: 'На доработке', accepted: 'Принято', rejected: 'Отклонено' };

export function proposalRoutes(api, db, limits) {
  const parseUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: limits.maxBytes, files: 1, fields: 0, parts: 2 }
  }).single('file');

  let activeUploads = 0;
  function boundedUpload(request, response, next) {
    if (activeUploads >= 4) return next(new HttpError(503, 'Слишком много загрузок. Попробуй ещё раз.'));
    activeUploads += 1;
    let active = true;
    const release = () => {
      if (!active) return;
      active = false;
      activeUploads -= 1;
    };
    response.once('close', release);
    parseUpload(request, response, (error) => {
      release();
      next(error);
    });
  }

  function readable(request) {
    const proposal = db.prepare('SELECT * FROM proposals WHERE id = ?').get(request.params.id);
    if (!proposal) throw new HttpError(404, 'ТЗ не найдено.');
    const { id, role } = request.account;
    const visible = role === 'student' ? (proposal.owner_id === id || (proposal.status === 'accepted' && request.unifiedProposalIds?.includes(proposal.id)))
      : proposal.teacher_id === id && proposal.status !== 'draft';
    if (!visible) throw new HttpError(404, 'ТЗ не найдено.');
    return proposal;
  }

  function editable(request) {
    requireRole(request, 'student');
    const proposal = readable(request);
    if (!['draft', 'revision'].includes(proposal.status)) {
      throw new HttpError(409, 'Редактировать можно черновик или ТЗ на доработке.');
    }
    return proposal;
  }

  const currentTimestamp = () => new Date().toISOString();
  const proposalSelect = `SELECT p.*, pr.id AS project_id FROM proposals p
    LEFT JOIN projects pr ON pr.proposal_id=p.id`;
  const view = (row) => ({
    id: row.id, fields: JSON.parse(row.fields), status: row.status, decision: row.decision,
    updatedAt: row.updated_at, projectId: row.project_id ?? null
  });
  const attachmentColumns = 'id,name,mime,size';
  const detail = (id) => ({
    ...view(db.prepare(`${proposalSelect} WHERE p.id=?`).get(id)),
    attachments: db.prepare(`SELECT ${attachmentColumns} FROM attachments WHERE proposal_id=? ORDER BY id`).all(id),
    limits
  });

  api.get('/proposals', (request, response) => {
    const own = request.account.role === 'student' ? 'p.owner_id=?' : "p.teacher_id=? AND p.status<>'draft'";
    response.json(db.prepare(`${proposalSelect} WHERE ${own} ORDER BY p.updated_at DESC,p.id DESC`)
      .all(request.account.id).map(view));
  });

  api.post('/proposals', (request, response) => {
    requireRole(request, 'student');
    const fields = proposalData(request.body);
    const id = writeOnce(db, request, fields, () => {
      const teacher = db.prepare(`SELECT t.id FROM teacher_assignments a JOIN users t ON t.id=a.teacher_id
        WHERE a.student_id=? AND t.role='teacher'`).get(request.account.id);
      if (!teacher) throw new HttpError(409, 'Для студента ещё не назначен преподаватель.');
      return Number(db.prepare(`INSERT INTO proposals(owner_id,teacher_id,fields,status,updated_at)
        VALUES (?,?,?,'draft',?)`)
        .run(request.account.id, teacher.id, JSON.stringify(fields), currentTimestamp()).lastInsertRowid);
    });
    response.status(201).json(detail(id));
  });

  api.get('/proposals/:id', (request, response) => response.json(detail(readable(request).id)));

  api.put('/proposals/:id', (request, response) => {
    const proposal = editable(request);
    const result = db.prepare("UPDATE proposals SET fields=?,updated_at=? WHERE id=? AND status IN ('draft','revision')")
      .run(JSON.stringify(proposalData(request.body)), currentTimestamp(), proposal.id);
    if (!result.changes) throw new HttpError(409, 'Статус изменился. Обнови карточку.');
    response.json(detail(proposal.id));
  });

  api.post('/proposals/:id/submit', (request, response) => {
    const proposal = editable(request);
    const fields = proposalData(request.body ?? JSON.parse(proposal.fields), true);
    const result = db.prepare("UPDATE proposals SET fields=?,status='review',updated_at=? WHERE id=? AND status IN ('draft','revision')")
      .run(JSON.stringify(fields), currentTimestamp(), proposal.id);
    if (!result.changes) throw new HttpError(409, 'ТЗ уже отправлено.');
    response.json(detail(proposal.id));
  });

  api.post('/proposals/:id/decision', (request, response) => {
    requireRole(request, 'teacher');
    const proposal = readable(request);
    const status = request.body?.status;
    if (typeof status !== 'string' || !Object.hasOwn(reviewStates, status)) throw new HttpError(422, 'Выбери допустимое решение.');
    const comment = textField(request.body?.comment, 'Комментарий', 2400, false);
    transaction(db, () => {
      const result = db.prepare("UPDATE proposals SET status=?,decision=?,updated_at=? WHERE id=? AND status='review'")
        .run(status, comment, currentTimestamp(), proposal.id);
      if (!result.changes) throw new HttpError(409, 'Решение доступно для ТЗ на проверке.');
      if (status === 'accepted') {
        const fields = JSON.parse(proposal.fields);
        const id = Number(db.prepare(`INSERT INTO projects(proposal_id,owner_id,teacher_id,title)
          VALUES (?,?,?,?)`).run(proposal.id, proposal.owner_id, proposal.teacher_id, fields.title).lastInsertRowid);
        appendActivity(db, id, request.account.id, 'Техническое задание принято. Создан проект.');
      }
    });
    response.json(detail(proposal.id));
  });

  api.post('/proposals/:id/attachments', (request, _response, next) => {
    editable(request);
    next();
  }, boundedUpload, (request, response) => {
    const proposal = editable(request);
    const info = fileInfo(request.file);
    writeOnce(db, request, { proposalId: proposal.id, ...info }, () => {
      editable(request);
      const { count } = db.prepare('SELECT count(*) AS count FROM attachments WHERE proposal_id=?').get(proposal.id);
      if (count >= limits.maxFiles) throw new HttpError(422, `Допустимо до ${limits.maxFiles} вложений.`);
      const { lastInsertRowid } = db.prepare('INSERT INTO attachments(proposal_id,name,mime,size,storage_key) VALUES (?,?,?,?,?)')
        .run(proposal.id, info.name, info.mime, request.file.size, randomUUID());
      db.prepare('INSERT INTO attachment_contents(attachment_id,content) VALUES (?,?)')
        .run(lastInsertRowid, request.file.buffer);
      db.prepare('UPDATE proposals SET updated_at=? WHERE id=?').run(currentTimestamp(), proposal.id);
    }, request.file.buffer);
    response.status(201).json(detail(proposal.id));
  });

  function attachment(request, proposalId) {
    const file = db.prepare('SELECT id,name,mime,size FROM attachments WHERE id=? AND proposal_id=?')
      .get(request.params.fileId, proposalId);
    if (!file) throw new HttpError(404, 'Вложение не найдено.');
    return file;
  }

  api.get('/proposals/:id/attachments/:fileId', (request, response) => {
    const file = attachment(request, readable(request).id);
    response.attachment(file.name).set({
      'Content-Type': file.mime, 'Content-Length': String(file.size),
      'Content-Security-Policy': "sandbox; default-src 'none'"
    });
    if (request.method === 'HEAD') return response.end();
    const { content } = db.prepare('SELECT content FROM attachment_contents WHERE attachment_id=?').get(file.id) ?? {};
    if (!content || content.length !== file.size) {
      response.removeHeader('Content-Length');
      response.removeHeader('Content-Disposition');
      throw new Error('В базе отсутствует содержимое вложения.');
    }
    response.send(Buffer.from(content.buffer, content.byteOffset, content.byteLength));
  });

  api.delete('/proposals/:id/attachments/:fileId', (request, response) => {
    const proposal = editable(request);
    transaction(db, () => {
      editable(request);
      const file = attachment(request, proposal.id);
      db.prepare('DELETE FROM attachments WHERE id=?').run(file.id);
      db.prepare('UPDATE proposals SET updated_at=? WHERE id=?').run(currentTimestamp(), proposal.id);
    });
    response.json(detail(proposal.id));
  });
}
