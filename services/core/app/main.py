"""СПбИЭиУ Tech: учебный сервер REST API для проектов и технических заданий."""
import hashlib
import hmac
import os
import secrets
import time
import io
import zipfile
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from fastapi import Depends, FastAPI, File, HTTPException, UploadFile
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import (Column, DateTime, ForeignKey, Integer, String, Text,
                        create_engine, event, select, update, text,
                        UniqueConstraint, CheckConstraint, Index)
from sqlalchemy.orm import Session, declarative_base, sessionmaker
from sqlalchemy.exc import IntegrityError
from fastapi.responses import FileResponse

DATABASE_URL = os.getenv('DATABASE_URL', 'sqlite:///./spbtech_demo.db')
# Без APP_SECRET сеансы действуют только до перезапуска процесса.
SECRET_KEY = os.getenv('APP_SECRET') or secrets.token_hex(32)
MAX_FILE_SIZE = 2 * 1024 * 1024
FILE_EXTENSIONS = {'.pdf': 'application/pdf', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg'}
engine = create_engine(DATABASE_URL, connect_args={'check_same_thread': False} if DATABASE_URL.startswith('sqlite') else {}, pool_pre_ping=True)
if DATABASE_URL.startswith('sqlite'):
    @event.listens_for(engine, 'connect')
    def enable_fk(dbapi_connection, connection_record):
        cursor = dbapi_connection.cursor()
        cursor.execute('PRAGMA foreign_keys=ON')
        cursor.close()
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
Base = declarative_base()

class User(Base):
    __tablename__ = 'users'
    __table_args__ = (CheckConstraint("role IN ('student','supervisor','moderator','admin')", name='ck_user_role'),)
    id = Column(Integer, primary_key=True)
    email = Column(String(200), unique=True, nullable=False, index=True)
    password_hash = Column(String(250), nullable=False)
    role = Column(String(30), nullable=False, default='student')
    full_name = Column(String(200), nullable=False)

class Profile(Base):
    __tablename__ = 'profiles'
    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey('users.id', ondelete='CASCADE'), unique=True, nullable=False)
    description = Column(Text, nullable=False, default='')

class Skill(Base):
    __tablename__ = 'skills'
    id = Column(Integer, primary_key=True)
    name = Column(String(100), unique=True, nullable=False)

class UserSkill(Base):
    __tablename__ = 'user_skills'
    user_id = Column(Integer, ForeignKey('users.id', ondelete='CASCADE'), primary_key=True)
    skill_id = Column(Integer, ForeignKey('skills.id', ondelete='CASCADE'), primary_key=True)

class Project(Base):
    __tablename__ = 'projects'
    __table_args__ = (Index('ix_projects_owner', 'owner_id'),)
    id = Column(Integer, primary_key=True)
    owner_id = Column(Integer, ForeignKey('users.id'), nullable=False)
    name = Column(String(200), nullable=False)
    description = Column(Text, nullable=False, default='')

class TechnicalTask(Base):
    __tablename__ = 'technical_tasks'
    __table_args__ = (
        CheckConstraint("status IN ('draft','review','revision','accepted','rejected')", name='ck_task_status'),
        CheckConstraint('current_version > 0', name='ck_current_version'),
        Index('ix_tasks_project', 'project_id'),
    )
    id = Column(Integer, primary_key=True)
    project_id = Column(Integer, ForeignKey('projects.id'), nullable=False)
    author_id = Column(Integer, ForeignKey('users.id'), nullable=False)
    status = Column(String(30), nullable=False, default='draft')
    current_version = Column(Integer, nullable=False, default=1)

class TaskVersion(Base):
    __tablename__ = 'task_versions'
    __table_args__ = (UniqueConstraint('task_id', 'version', name='uq_task_version'),
                      CheckConstraint('version > 0', name='ck_version'),
                      Index('ix_task_versions_task_id', 'task_id'))
    id = Column(Integer, primary_key=True)
    task_id = Column(Integer, ForeignKey('technical_tasks.id', ondelete='CASCADE'), nullable=False)
    version = Column(Integer, nullable=False)
    title = Column(String(200), nullable=False)
    description = Column(Text, nullable=False)
    goals = Column(Text, nullable=False, default='')
    requirements = Column(Text, nullable=False, default='')
    tech_stack = Column(String(300), nullable=False, default='')
    deadline = Column(String(50), nullable=False, default='')
    expected_result = Column(Text, nullable=False, default='')
    team_roles = Column(Text, nullable=False, default='')

class Comment(Base):
    __tablename__ = 'comments'
    __table_args__ = (Index('ix_comments_task', 'task_id'),)
    id = Column(Integer, primary_key=True)
    task_id = Column(Integer, ForeignKey('technical_tasks.id'), nullable=False)
    author_id = Column(Integer, ForeignKey('users.id'), nullable=False)
    text = Column(Text, nullable=False)

class Attachment(Base):
    __tablename__ = 'attachments'
    __table_args__ = (CheckConstraint('size > 0 AND size <= 2097152', name='ck_attachment_size'),
                      UniqueConstraint('stored_name', name='uq_stored_name'))
    id = Column(Integer, primary_key=True)
    task_id = Column(Integer, ForeignKey('technical_tasks.id'), nullable=False)
    filename = Column(String(255), nullable=False)
    stored_name = Column(String(255), nullable=False)
    content_type = Column(String(120), nullable=False)
    size = Column(Integer, nullable=False)

class AuditEvent(Base):
    __tablename__ = 'audit_events'
    id = Column(Integer, primary_key=True)
    actor_id = Column(Integer, ForeignKey('users.id'), nullable=False)
    action = Column(String(80), nullable=False)
    target_id = Column(Integer, nullable=False)
    at = Column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc))

Base.metadata.create_all(bind=engine)
app = FastAPI(title='СПбИЭиУ Tech — API', description='Учебная серверная часть: аккаунты, проекты, ТЗ с версиями, рассмотрение и файлы.', version='1.0.0')
security = HTTPBearer(auto_error=False)

class Registration(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=100)
    full_name: str = Field(min_length=2, max_length=200)

class Login(BaseModel):
    email: EmailStr
    password: str

class ProjectIn(BaseModel):
    name: str = Field(min_length=2, max_length=200)
    description: str = ''

class TaskIn(BaseModel):
    title: str = Field(min_length=3, max_length=200)
    description: str = Field(min_length=3)
    goals: str = ''
    requirements: str = ''
    tech_stack: str = ''
    deadline: str = ''
    expected_result: str = ''
    team_roles: str = ''

class StatusIn(BaseModel):
    status: str

class CommentIn(BaseModel):
    text: str = Field(min_length=1, max_length=5000)

class ProfileIn(BaseModel):
    description: str = Field(max_length=1000)

class SkillIn(BaseModel):
    name: str = Field(min_length=2, max_length=100)

class RoleIn(BaseModel):
    role: str

def get_db():
    with SessionLocal() as db:
        yield db

def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), salt, 200000)
    return salt.hex() + ':' + digest.hex()

def check_password(password: str, stored: str) -> bool:
    try:
        salt, expected = stored.split(':')
        result = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), bytes.fromhex(salt), 200000)
        return hmac.compare_digest(result, bytes.fromhex(expected))
    except (ValueError, TypeError):
        return False

def create_token(user_id: int) -> str:
    # Подписанный токен со сроком 2 часа; демонстрационный вариант без JWT.
    data = f'{user_id}:{int(time.time()) + 7200}'
    signature = hmac.new(SECRET_KEY.encode(), data.encode(), hashlib.sha256).hexdigest()
    return data + ':' + signature

def current_user(credentials: Optional[HTTPAuthorizationCredentials] = Depends(security), db: Session = Depends(get_db)) -> User:
    if not credentials:
        raise HTTPException(401, 'Требуется авторизация')
    try:
        user_id, expiry, signature = credentials.credentials.split(':')
        data = user_id + ':' + expiry
        correct = hmac.new(SECRET_KEY.encode(), data.encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(correct, signature) or int(expiry) < time.time():
            raise ValueError('invalid token')
        user = db.get(User, int(user_id))
        if user is None:
            raise ValueError('unknown user')
        return user
    except (ValueError, TypeError):
        raise HTTPException(401, 'Недействительный токен')

def require_roles(user: User, roles):
    if user.role not in roles:
        raise HTTPException(403, 'Недостаточно прав')

def get_task(db: Session, task_id: int) -> TechnicalTask:
    task = db.get(TechnicalTask, task_id)
    if not task:
        raise HTTPException(404, 'ТЗ не найдено')
    return task

def owner_or_staff(user: User, task: TechnicalTask):
    if task.author_id != user.id and user.role not in ('supervisor', 'moderator', 'admin'):
        raise HTTPException(403, 'Недостаточно прав')

def audit(db: Session, user: User, action: str, target: int):
    db.add(AuditEvent(actor_id=user.id, action=action, target_id=target))

@app.get('/health')
def health(db: Session = Depends(get_db)):
    db.execute(text('SELECT 1'))
    return {'status': 'ok', 'service': 'spbtech'}

@app.post('/auth/register', status_code=201)
def register(data: Registration, db: Session = Depends(get_db)):
    if db.scalar(select(User).where(User.email == data.email)):
        raise HTTPException(409, 'E-mail уже зарегистрирован')
    user = User(email=data.email, password_hash=hash_password(data.password), full_name=data.full_name, role='student')
    db.add(user)
    db.flush()
    db.add(Profile(user_id=user.id, description=''))
    db.commit()
    return {'id': user.id, 'role': user.role}

@app.post('/auth/login')
def login(data: Login, db: Session = Depends(get_db)):
    user = db.scalar(select(User).where(User.email == data.email))
    if not user or not check_password(data.password, user.password_hash):
        raise HTTPException(401, 'Неверный логин или пароль')
    return {'access_token': create_token(user.id), 'token_type': 'bearer', 'role': user.role}

@app.get('/me')
def me(user: User = Depends(current_user)):
    return {'id': user.id, 'email': user.email, 'role': user.role, 'full_name': user.full_name}

@app.put('/me/profile')
def update_profile(data: ProfileIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    profile = db.scalar(select(Profile).where(Profile.user_id == user.id))
    profile.description = data.description
    db.commit()
    return {'description': profile.description}

@app.post('/me/skills')
def add_skill(data: SkillIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    skill = db.scalar(select(Skill).where(Skill.name == data.name))
    if not skill:
        skill = Skill(name=data.name)
        db.add(skill)
        db.flush()
    if not db.get(UserSkill, (user.id, skill.id)):
        db.add(UserSkill(user_id=user.id, skill_id=skill.id))
    db.commit()
    return {'name': skill.name}

@app.post('/projects', status_code=201)
def create_project(data: ProjectIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    project = Project(owner_id=user.id, name=data.name, description=data.description)
    db.add(project)
    db.commit()
    db.refresh(project)
    return {'id': project.id, 'name': project.name}

@app.get('/projects')
def list_projects(user: User = Depends(current_user), db: Session = Depends(get_db)):
    query = select(Project).order_by(Project.id)
    if user.role == 'student':
        query = query.where(Project.owner_id == user.id)
    elif hasattr(user, '_unified_allowed') and user.role != 'admin':
        query = query.where(Project.owner_id.in_(user._unified_allowed))
    return [{'id': p.id, 'name': p.name, 'description': p.description}
            for p in db.scalars(query).all()]

@app.post('/projects/{project_id}/tasks', status_code=201)
def create_task(project_id: int, data: TaskIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    project = db.get(Project, project_id)
    if not project:
        raise HTTPException(404, 'Проект не найден')
    if project.owner_id != user.id and user.role != 'admin':
        raise HTTPException(403, 'Недостаточно прав')
    task = TechnicalTask(project_id=project_id, author_id=user.id)
    db.add(task)
    db.flush()
    db.add(TaskVersion(task_id=task.id, version=1, **data.model_dump()))
    audit(db, user, 'task_created', task.id)
    db.commit()
    return {'id': task.id, 'status': task.status, 'version': 1}

@app.get('/tasks/{task_id}')
def read_task(task_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    task = get_task(db, task_id)
    owner_or_staff(user, task)
    versions = db.scalars(select(TaskVersion).where(TaskVersion.task_id == task_id).order_by(TaskVersion.version)).all()
    return {'id': task.id, 'status': task.status, 'current_version': task.current_version,
            'versions': [{'version': v.version, 'title': v.title, 'description': v.description, 'goals': v.goals,
                          'requirements': v.requirements, 'tech_stack': v.tech_stack, 'deadline': v.deadline,
                          'expected_result': v.expected_result, 'team_roles': v.team_roles} for v in versions]}

@app.put('/tasks/{task_id}/version')
def new_version(task_id: int, data: TaskIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    task = get_task(db, task_id)
    if task.author_id != user.id:
        raise HTTPException(403, 'Редактировать может автор')
    if task.status not in ('draft', 'revision'):
        raise HTTPException(409, 'ТЗ нельзя редактировать в этом статусе')
    previous = task.current_version
    result = db.execute(update(TechnicalTask).where(
        TechnicalTask.id == task_id, TechnicalTask.current_version == previous,
        TechnicalTask.status.in_(('draft', 'revision'))
    ).values(current_version=previous + 1), execution_options={'synchronize_session': False})
    if result.rowcount != 1:
        db.rollback()
        raise HTTPException(409, 'ТЗ уже изменено; обновите данные')
    db.add(TaskVersion(task_id=task_id, version=previous + 1, **data.model_dump()))
    audit(db, user, 'task_version_added', task_id)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, 'Конфликт версии')
    return {'id': task_id, 'version': previous + 1}

@app.post('/tasks/{task_id}/submit')
def submit_task(task_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    task = get_task(db, task_id)
    if task.author_id != user.id:
        raise HTTPException(403, 'Отправить может автор')
    if task.status not in ('draft', 'revision'):
        raise HTTPException(409, 'Отправка недоступна')
    changed = db.execute(update(TechnicalTask).where(
        TechnicalTask.id == task_id, TechnicalTask.status.in_(('draft', 'revision'))
    ).values(status='review'), execution_options={'synchronize_session': False})
    if changed.rowcount != 1:
        db.rollback()
        raise HTTPException(409, 'Статус уже изменён')
    audit(db, user, 'task_submitted', task.id)
    db.commit()
    return {'status': 'review'}

@app.patch('/tasks/{task_id}/status')
def change_status(task_id: int, data: StatusIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_roles(user, ('supervisor', 'moderator', 'admin'))
    if data.status not in ('revision', 'accepted', 'rejected'):
        raise HTTPException(422, 'Недопустимый статус')
    task = get_task(db, task_id)
    owner_or_staff(user, task)
    if task.status != 'review':
        raise HTTPException(409, 'ТЗ не находится на проверке')
    changed = db.execute(update(TechnicalTask).where(
        TechnicalTask.id == task_id, TechnicalTask.status == 'review'
    ).values(status=data.status), execution_options={'synchronize_session': False})
    if changed.rowcount != 1:
        db.rollback()
        raise HTTPException(409, 'Статус уже изменён')
    audit(db, user, 'task_status_' + data.status, task.id)
    db.commit()
    return {'status': data.status}

@app.post('/tasks/{task_id}/comments', status_code=201)
def comment(task_id: int, data: CommentIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    task = get_task(db, task_id)
    owner_or_staff(user, task)
    comment = Comment(task_id=task.id, author_id=user.id, text=data.text)
    db.add(comment)
    audit(db, user, 'comment_added', task.id)
    db.commit()
    return {'text': comment.text}

@app.get('/tasks/{task_id}/comments')
def list_comments(task_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    task = get_task(db, task_id)
    owner_or_staff(user, task)
    return [{'author_id': c.author_id, 'text': c.text} for c in db.scalars(select(Comment).where(Comment.task_id == task_id)).all()]

@app.post('/tasks/{task_id}/attachments', status_code=201)
async def upload_attachment(task_id: int, file: UploadFile = File(...), user: User = Depends(current_user), db: Session = Depends(get_db)):
    task = get_task(db, task_id)
    owner_or_staff(user, task)
    extension = Path(file.filename or '').suffix.lower()
    if extension not in FILE_EXTENSIONS or file.content_type != FILE_EXTENSIONS[extension]:
        raise HTTPException(415, 'Недопустимый тип файла')
    body = await file.read(MAX_FILE_SIZE + 1)
    if len(body) > MAX_FILE_SIZE:
        raise HTTPException(413, 'Превышен размер файла')
    # Проверяем сигнатуры, а не только расширение.
    valid = (extension == '.pdf' and body.startswith(b'%PDF-')) or (extension == '.docx' and body.startswith(b'PK\x03\x04')) or (extension == '.png' and body.startswith(b'\x89PNG\r\n\x1a\n')) or (extension in ('.jpg', '.jpeg') and body.startswith(b'\xff\xd8\xff'))
    if extension == '.docx' and valid:
        try:
            with zipfile.ZipFile(io.BytesIO(body)) as archive:
                names = archive.namelist()
                if sum(i.file_size for i in archive.infolist()) > 10 * MAX_FILE_SIZE:
                    raise ValueError('Слишком большой распакованный DOCX')
                if '[Content_Types].xml' not in names or 'word/document.xml' not in names:
                    raise ValueError('Не DOCX')
                document = ET.fromstring(archive.read('word/document.xml'))
                valid = document.tag == '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}document'
        except (zipfile.BadZipFile, ValueError, KeyError, ET.ParseError, RuntimeError):
            valid = False
    if not valid:
        raise HTTPException(415, 'Содержимое файла не соответствует типу')
    directory = Path(os.getenv('UPLOAD_DIR', './uploads'))
    directory.mkdir(parents=True, exist_ok=True)
    stored_name = secrets.token_hex(16) + extension
    path = directory / stored_name
    path.write_bytes(body)
    db.add(Attachment(task_id=task.id, filename=Path(file.filename).name[:255], stored_name=stored_name, content_type=file.content_type, size=len(body)))
    audit(db, user, 'attachment_uploaded', task.id)
    try:
        db.commit()
    except Exception:
        db.rollback()
        path.unlink(missing_ok=True)
        raise
    return {'filename': Path(file.filename).name[:255], 'size': len(body)}

@app.get('/admin/audit')
def read_audit(user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_roles(user, ('admin',))
    return [{'actor_id': e.actor_id, 'action': e.action, 'target_id': e.target_id} for e in db.scalars(select(AuditEvent).order_by(AuditEvent.id.desc()).limit(100)).all()]

@app.patch('/admin/users/{user_id}/role')
def change_role(user_id: int, data: RoleIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_roles(user, ('admin',))
    if data.role not in ('student', 'supervisor', 'moderator', 'admin'):
        raise HTTPException(422, 'Недопустимая роль')
    target = db.get(User, user_id)
    if not target:
        raise HTTPException(404, 'Пользователь не найден')
    target.role = data.role
    audit(db, user, 'role_changed', user_id)
    db.commit()
    return {'id': target.id, 'role': target.role}

@app.get('/tasks/{task_id}/attachments')
def list_attachments(task_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    owner_or_staff(user, get_task(db, task_id))
    return [{'id': a.id, 'filename': a.filename, 'size': a.size}
            for a in db.scalars(select(Attachment).where(Attachment.task_id == task_id)).all()]

@app.get('/tasks/{task_id}/attachments/{attachment_id}')
def download_attachment(task_id: int, attachment_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    owner_or_staff(user, get_task(db, task_id))
    item = db.get(Attachment, attachment_id)
    if not item or item.task_id != task_id:
        raise HTTPException(404, 'Вложение не найдено')
    path = Path(os.getenv('UPLOAD_DIR', './uploads')) / item.stored_name
    if not path.is_file():
        raise HTTPException(404, 'Файл не найден')
    return FileResponse(path, filename=item.filename, media_type=item.content_type,
                        headers={'X-Content-Type-Options': 'nosniff'})

# Integration is additive; native tests run without UNIFIED_SERVICE_KEY.
import sys as _sys
from .unified import install as _install_unified
_install_unified(_sys.modules[__name__])
