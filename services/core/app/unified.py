"""Additive integration schema and authenticated identity adapters."""
import os
import secrets
from fastapi import Depends, HTTPException, Request
from sqlalchemy import Column, ForeignKey, Integer, String, select
from sqlalchemy.exc import IntegrityError
from .unified_identity import verify

def install(m):
    if not os.getenv('UNIFIED_SERVICE_KEY'):
        return
    class Identity(m.Base):
        __tablename__ = 'unified_identities'
        subject = Column(String(100), primary_key=True)
        user_id = Column(Integer, ForeignKey('users.id'), unique=True, nullable=False)
    class IdeaLink(m.Base):
        __tablename__ = 'unified_idea_links'
        source_id = Column(Integer, primary_key=True)
        task_id = Column(Integer, ForeignKey('technical_tasks.id'), unique=True, nullable=False)
    m.Base.metadata.create_all(m.engine)
    original_user = m.current_user
    original_scope = m.owner_or_staff

    def unified_user(request: Request, credentials=Depends(m.security), db=Depends(m.get_db)):
        token = request.headers.get('X-Unified-Identity')
        if token:
            try:
                claim = verify(token, 'core', request.method, request.url.path)
            except (ValueError, KeyError, TypeError):
                raise HTTPException(401, 'Недействительное удостоверение шлюза')
            record = db.get(Identity, claim['sub'])
            if record:
                user = db.get(m.User, record.user_id)
            else:
                user = m.User(email=secrets.token_hex(16) + '@unified.invalid',
                    password_hash=m.hash_password(secrets.token_urlsafe(32)),
                    full_name=claim['name'], role='student')
                db.add(user)
                db.flush()
                db.add(Identity(subject=claim['sub'], user_id=user.id))
                db.add(m.Profile(user_id=user.id, description=''))
                try:
                    db.commit()
                except IntegrityError:
                    db.rollback()
                    record = db.get(Identity, claim['sub'])
                    if not record:
                        raise HTTPException(409, 'Повторите вход')
                    user = db.get(m.User, record.user_id)
            user.role = {'student': 'student', 'teacher': 'supervisor', 'admin': 'admin'}[claim['role']]
            user.full_name = claim['name']
            db.commit()
            subjects = claim.get('students', []) if claim['role'] == 'teacher' else [claim['sub']]
            user._unified_allowed = set(db.scalars(select(Identity.user_id).where(Identity.subject.in_(subjects))).all())
            user._unified_claim = claim
            return user
        if os.getenv('UNIFIED_SERVICE_KEY'):
            raise HTTPException(401, 'Войдите через единый интерфейс')
        return original_user(credentials, db)

    def scope(user, task):
        original_scope(user, task)
        if hasattr(user, '_unified_allowed') and user.role != 'admin' and task.author_id not in user._unified_allowed:
            raise HTTPException(403, 'ТЗ не назначено этому пользователю')
    m.owner_or_staff = scope
    m.app.dependency_overrides[original_user] = unified_user

    @m.app.middleware('http')
    async def guard(request, call_next):
        if os.getenv('UNIFIED_SERVICE_KEY') and request.url.path in ('/auth/register', '/auth/login'):
            from fastapi.responses import JSONResponse
            return JSONResponse({'detail': 'Вход и учётные записи обслуживает единый интерфейс'}, status_code=403)
        return await call_next(request)

    def detail(db, task):
        versions = db.scalars(select(m.TaskVersion).where(m.TaskVersion.task_id == task.id).order_by(m.TaskVersion.version)).all()
        identity = db.scalar(select(Identity).where(Identity.user_id == task.author_id))
        link = db.scalar(select(IdeaLink).where(IdeaLink.task_id == task.id))
        return {'id': task.id, 'project_id': task.project_id, 'status': task.status,
            'current_version': task.current_version, 'author_subject': identity.subject if identity else None,
            'source_idea_id': link.source_id if link else None,
            'versions': [{k: getattr(v, k) for k in m.TaskIn.model_fields} | {'version': v.version} for v in versions]}

    @m.app.get('/integration/tasks')
    def tasks(user=Depends(unified_user), db=Depends(m.get_db)):
        query = select(m.TechnicalTask).order_by(m.TechnicalTask.id.desc())
        if user.role != 'admin':
            query = query.where(m.TechnicalTask.author_id.in_(user._unified_allowed))
        return [detail(db, t) for t in db.scalars(query).all()]

    @m.app.get('/integration/tasks/{ident}')
    def task_detail(ident: int, user=Depends(unified_user), db=Depends(m.get_db)):
        t = m.get_task(db, ident)
        scope(user, t)
        return detail(db, t)

    @m.app.post('/integration/ideas/{source_id}')
    def idea_to_task(source_id: int, data: m.TaskIn, user=Depends(unified_user), db=Depends(m.get_db)):
        if user.role != 'student':
            raise HTTPException(403, 'Черновик создаёт студент')
        link = db.get(IdeaLink, source_id)
        if link:
            t = m.get_task(db, link.task_id)
            if t.author_id != user.id:
                raise HTTPException(403, 'Идея другого автора')
            return detail(db, t)
        p = m.Project(owner_id=user.id, name=data.title, description='Проект из идеи')
        db.add(p); db.flush()
        t = m.TechnicalTask(project_id=p.id, author_id=user.id)
        db.add(t); db.flush()
        db.add(m.TaskVersion(task_id=t.id, version=1, **data.model_dump()))
        db.add(IdeaLink(source_id=source_id, task_id=t.id))
        m.audit(db, user, 'idea_imported', t.id)
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            link = db.get(IdeaLink, source_id)
            if not link:
                raise HTTPException(409, 'Повторите преобразование идеи')
            t = m.get_task(db, link.task_id)
            if t.author_id != user.id:
                raise HTTPException(403, 'Идея другого автора')
        return detail(db, t)
