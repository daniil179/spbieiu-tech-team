import { appendActivity, transaction } from './database.mjs';
import { writeOnce } from './receipts.mjs';
import { requireRole } from './security.mjs';
import { dateField, HttpError, linkField, textField } from './validation.mjs';

const taskStates = { todo: 'К выполнению', doing: 'В работе', done: 'Готово' };
const moscowDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit'
});

function planning({ stages, tasks, milestones }, reminderDays) {
  const now = new Date();
  const today = moscowDate.format(now);
  now.setUTCDate(now.getUTCDate() + reminderDays);
  const upper = moscowDate.format(now);
  const openStages = stages.filter((stage) => !stage.done);
  const openPoints = milestones.filter((point) => !point.done);
  const openTasks = tasks.filter((task) => task.status !== 'done').sort((a, b) =>
    Number(b.status === 'doing') - Number(a.status === 'doing') ||
    (a.due ?? '9999-12-31').localeCompare(b.due ?? '9999-12-31') || a.id - b.id);
  const nextTask = openTasks[0] ?? null;
  const currentStage = openStages.find((stage) => stage.id === nextTask?.stageId) ?? openStages[0] ?? null;
  const datedItems = [
    ...openStages.map((stage) => ({ id: stage.id, title: stage.title, due: stage.due, kind: 'stage' })),
    ...openPoints.map((point) => ({ id: point.id, title: point.title, due: point.due, kind: 'milestone' })),
    ...openTasks.map((task) => ({ id: task.id, title: task.title, due: task.due, kind: 'task' }))
  ].filter((item) => item.due).sort((a, b) => a.due.localeCompare(b.due));
  const reminders = datedItems.filter((item) => item.due <= upper)
    .map((item) => ({ ...item, overdue: item.due < today }));
  return {
    nextTask, currentStage, nextMilestone: openPoints[0] ?? null, nextDue: datedItems[0]?.due ?? null, reminders,
    taskStageTitle: stages.find((stage) => stage.id === nextTask?.stageId)?.title ?? null
  };
}

export function projectRoutes(api, db, reminderDays) {
  function accessible(request) {
    const project = db.prepare('SELECT * FROM projects WHERE id=?').get(request.params.id);
    if (!project) throw new HttpError(404, 'Проект не найден.');
    const { id, role } = request.account;
    if ((role === 'student' ? project.owner_id : project.teacher_id) !== id &&
        !(role === 'student' && request.unifiedProjectIds?.includes(project.id))) {
      throw new HttpError(404, 'Проект не найден.');
    }
    return project;
  }

  function editable(request) {
    requireRole(request, 'student');
    return accessible(request);
  }

  function stageFor(projectId, id) {
    const stage = db.prepare('SELECT * FROM stages WHERE id=? AND project_id=?').get(id, projectId);
    if (!stage) throw new HttpError(404, 'Этап не найден в этом проекте.');
    return stage;
  }

  const readStages = db.prepare('SELECT id,title,due,done FROM stages WHERE project_id=? ORDER BY due,id');
  const readTasks = db.prepare(`SELECT t.id,t.stage_id AS stageId,t.title,t.due,t.status FROM tasks t
    JOIN stages s ON s.id=t.stage_id WHERE s.project_id=? ORDER BY t.id`);
  const readMilestones = db.prepare(`SELECT m.id,m.stage_id AS stageId,m.title,m.due,m.done FROM milestones m
    JOIN stages s ON s.id=m.stage_id WHERE s.project_id=? ORDER BY m.due,m.id`);
  const readDue = db.prepare("SELECT json_extract(fields,'$.due') AS due FROM proposals WHERE id=?");

  function workItems(id) {
    return { stages: readStages.all(id), tasks: readTasks.all(id), milestones: readMilestones.all(id) };
  }

  function progress(tasks) {
    const done = tasks.filter((task) => task.status === 'done').length;
    return { done, percent: tasks.length ? Math.round(done / tasks.length * 100) : 0 };
  }

  function view(project) {
    const items = workItems(project.id);
    const reports = db.prepare(`SELECT r.stage_id AS stageId,r.description,r.repository,r.demo,r.updated_at AS updatedAt
      FROM reports r JOIN stages s ON s.id=r.stage_id WHERE s.project_id=? ORDER BY s.id`).all(project.id);
    const activity = db.prepare(`SELECT a.id,a.message,a.occurred_at AS occurredAt,
      json_extract(u.profile,'$.fullName') AS actor FROM activity a JOIN users u ON u.id=a.actor_id
      WHERE a.project_id=? ORDER BY a.id DESC LIMIT 50`).all(project.id);
    return {
      id: project.id, title: project.title, proposalId: project.proposal_id,
      due: readDue.get(project.proposal_id)?.due ?? null,
      reminderDays, ...progress(items.tasks), ...planning(items, reminderDays), ...items, reports, activity
    };
  }

  function record(project, request, response, work, input) {
    const change = () => {
      const message = work();
      if (message) appendActivity(db, project.id, request.account.id, message);
    };
    if (input) writeOnce(db, request, input, change);
    else transaction(db, change);
    response.status(input ? 201 : 200).json(view(project));
  }

  api.get('/projects', (request, response) => {
    const criterion = request.account.role === 'student' ? 'p.owner_id' : 'p.teacher_id';
    const projects = db.prepare(`SELECT p.id,p.title,p.proposal_id AS proposalId,
      json_extract(q.fields,'$.due') AS due,q.status AS proposalStatus,q.decision,q.updated_at AS decisionAt
      FROM projects p JOIN proposals q ON q.id=p.proposal_id
      WHERE (${criterion}=? OR p.id IN (SELECT value FROM json_each(?))) ORDER BY p.id DESC`)
      .all(request.account.id, JSON.stringify(request.unifiedProjectIds || []));
    response.json(projects.map((project) => {
      const items = workItems(project.id);
      return { ...project, taskCount: items.tasks.length, ...progress(items.tasks), ...planning(items, reminderDays) };
    }));
  });

  api.get('/projects/:id/bootstrap', (request, response) => {
    response.json({ user: request.account, project: view(accessible(request)) });
  });

  api.get('/projects/:id', (request, response) => response.json(view(accessible(request))));

  api.post('/projects/:id/stages', (request, response) => {
    const project = editable(request);
    const title = textField(request.body?.title, 'Название этапа', 140);
    const due = dateField(request.body?.due, 'Срок этапа');
    record(project, request, response, () => {
      db.prepare('INSERT INTO stages(project_id,title,due) VALUES (?,?,?)').run(project.id, title, due);
      return `Добавлен этап «${title}».`;
    }, { projectId: project.id, title, due });
  });

  api.patch('/projects/:id/stages/:stageId', (request, response) => {
    const project = editable(request);
    const stage = stageFor(project.id, request.params.stageId);
    const done = request.body?.done;
    if (typeof done !== 'boolean') throw new HttpError(422, 'Укажи состояние этапа.');
    if (Boolean(stage.done) === done) return response.json(view(project));
    record(project, request, response, () => {
      db.prepare('UPDATE stages SET done=? WHERE id=?').run(Number(done), stage.id);
      return done ? `Завершён этап «${stage.title}».` : `Возобновлён этап «${stage.title}».`;
    });
  });

  api.post('/projects/:id/stages/:stageId/milestones', (request, response) => {
    const project = editable(request);
    const stage = stageFor(project.id, request.params.stageId);
    const title = textField(request.body?.title, 'Название контрольной точки', 140);
    const due = dateField(request.body?.due, 'Дата контрольной точки');
    record(project, request, response, () => {
      db.prepare('INSERT INTO milestones(stage_id,title,due) VALUES (?,?,?)').run(stage.id, title, due);
      return `Добавлена контрольная точка «${title}».`;
    }, { stageId: stage.id, title, due });
  });

  api.patch('/projects/:id/milestones/:milestoneId', (request, response) => {
    const project = editable(request);
    const milestone = db.prepare(`SELECT m.* FROM milestones m JOIN stages s ON m.stage_id=s.id
      WHERE m.id=? AND s.project_id=?`).get(request.params.milestoneId, project.id);
    if (!milestone) throw new HttpError(404, 'Контрольная точка не найдена.');
    const done = request.body?.done;
    if (typeof done !== 'boolean') throw new HttpError(422, 'Укажи состояние контрольной точки.');
    if (Boolean(milestone.done) === done) return response.json(view(project));
    record(project, request, response, () => {
      db.prepare('UPDATE milestones SET done=? WHERE id=?').run(Number(done), milestone.id);
      return done ? `Достигнута контрольная точка «${milestone.title}».`
        : `Возобновлена контрольная точка «${milestone.title}».`;
    });
  });

  api.post('/projects/:id/tasks', (request, response) => {
    const project = editable(request);
    const stageId = request.body?.stageId;
    if (!Number.isSafeInteger(stageId) || stageId < 1) throw new HttpError(422, 'Выбери этап задачи.');
    const stage = stageFor(project.id, stageId);
    const title = textField(request.body?.title, 'Название задачи', 160);
    const due = dateField(request.body?.due, 'Срок задачи', false);
    record(project, request, response, () => {
      db.prepare("INSERT INTO tasks(stage_id,title,due,status) VALUES (?,?,?,'todo')").run(stage.id, title, due);
      return `Создана задача «${title}».`;
    }, { stageId: stage.id, title, due });
  });

  api.patch('/projects/:id/tasks/:taskId', (request, response) => {
    const project = editable(request);
    const task = db.prepare(`SELECT t.* FROM tasks t JOIN stages s ON t.stage_id=s.id
      WHERE t.id=? AND s.project_id=?`).get(request.params.taskId, project.id);
    if (!task) throw new HttpError(404, 'Задача не найдена.');
    const status = request.body?.status;
    if (typeof status !== 'string' || !Object.hasOwn(taskStates, status)) throw new HttpError(422, 'Выбери корректный статус задачи.');
    if (task.status === status) return response.json(view(project));
    record(project, request, response, () => {
      db.prepare('UPDATE tasks SET status=? WHERE id=?').run(status, task.id);
      return `Задача «${task.title}» переведена в статус «${taskStates[status]}».`;
    });
  });

  api.put('/projects/:id/stages/:stageId/report', (request, response) => {
    const project = editable(request);
    const stage = stageFor(project.id, request.params.stageId);
    const description = textField(request.body?.description, 'Результат этапа', 4000);
    const repository = linkField(request.body?.repository, 'Репозиторий');
    const demo = linkField(request.body?.demo, 'Демо');
    record(project, request, response, () => {
      const previous = db.prepare('SELECT description,repository,demo FROM reports WHERE stage_id=?').get(stage.id);
      if (previous?.description === description && previous.repository === repository && previous.demo === demo) return;
      db.prepare(`INSERT INTO reports(stage_id,description,repository,demo,updated_at) VALUES (?,?,?,?,?)
        ON CONFLICT(stage_id) DO UPDATE SET description=excluded.description,repository=excluded.repository,
        demo=excluded.demo,updated_at=excluded.updated_at`)
        .run(stage.id, description, repository, demo, new Date().toISOString());
      return `Сохранён отчёт по этапу «${stage.title}».`;
    });
  });
}
