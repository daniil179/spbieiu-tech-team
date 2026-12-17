"""Каждый сценарий получает отдельные данные и не зависит от порядка запуска."""
import io
import zipfile
import pytest
from fastapi.testclient import TestClient
from app.main import app, Base, engine, SessionLocal, User, hash_password

@pytest.fixture
def scenario():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    client = TestClient(app)
    headers = []
    for index, role in enumerate(('student', 'student', 'moderator', 'admin', 'supervisor')):
        email = f'u{index}@example.org'
        response = client.post('/auth/register', json={
            'email': email, 'password': 'TestPass123', 'full_name': 'Учебный Пользователь'})
        with SessionLocal() as db:
            user = db.get(User, response.json()['id'])
            user.role = role
            db.commit()
        token = client.post('/auth/login', json={'email': email, 'password': 'TestPass123'}).json()
        headers.append({'Authorization': 'Bearer ' + token['access_token']})
    pid = client.post('/projects', headers=headers[0], json={'name': 'Учебный проект'}).json()['id']
    tid = client.post(f'/projects/{pid}/tasks', headers=headers[0], json={
        'title': 'Учебное ТЗ', 'description': 'Описание задания'}).json()['id']
    yield client, headers, pid, tid
    client.close()

def test_projects_private(scenario):
    c, h, pid, tid = scenario
    assert len(c.get('/projects', headers=h[0]).json()) == 1
    assert c.get('/projects', headers=h[1]).json() == []
    assert c.post(f'/projects/{pid}/tasks', headers=h[1], json={
        'title': 'Чужой проект', 'description': 'Описание'}).status_code == 403

@pytest.mark.parametrize('path,method,body', [
    ('', 'get', None), ('/comments', 'get', None),
    ('/comments', 'post', {'text': 'Чужой комментарий'}),
    ('/attachments', 'get', None), ('/submit', 'post', None),
    ('/version', 'put', {'title': 'Новая версия', 'description': 'Описание'}),
])
def test_stranger_forbidden(scenario, path, method, body):
    c, h, pid, tid = scenario
    kwargs = {'headers': h[1]}
    if body is not None:
        kwargs['json'] = body
    assert c.request(method, f'/tasks/{tid}' + path, **kwargs).status_code == 403

@pytest.mark.parametrize('reviewer', [2, 3, 4])
@pytest.mark.parametrize('status', ['revision', 'accepted', 'rejected'])
def test_full_review(scenario, reviewer, status):
    c, h, pid, tid = scenario
    assert c.post(f'/tasks/{tid}/submit', headers=h[0]).json()['status'] == 'review'
    assert c.patch(f'/tasks/{tid}/status', headers=h[reviewer],
                   json={'status': status}).json()['status'] == status
    r = c.put(f'/tasks/{tid}/version', headers=h[0], json={
        'title': 'Вторая версия', 'description': 'Доработка'})
    assert r.status_code == (200 if status == 'revision' else 409)
    if status == 'revision':
        assert r.json()['version'] == 2
        assert len(c.get(f'/tasks/{tid}', headers=h[0]).json()['versions']) == 2
        assert c.post(f'/tasks/{tid}/submit', headers=h[0]).status_code == 200

@pytest.mark.parametrize('name,body,mime,expected', [
    ('bad.docx', b'PK\x03\x04bad',
     'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 415),
    ('big.pdf', b'%PDF-' + b'x' * (2 * 1024 * 1024), 'application/pdf', 413),
    ('sample.pdf', b'%PDF-1.4\nexample', 'application/pdf', 201),
    ('image.jpeg', b'\xff\xd8\xfftest', 'image/jpeg', 201),
], ids=['invalid-docx', 'oversized-pdf', 'valid-pdf', 'valid-jpeg'])
def test_upload_and_download(scenario, name, body, mime, expected):
    c, h, pid, tid = scenario
    r = c.post(f'/tasks/{tid}/attachments', headers=h[0], files={'file': (name, body, mime)})
    assert r.status_code == expected
    if expected == 201:
        aid = c.get(f'/tasks/{tid}/attachments', headers=h[0]).json()[0]['id']
        assert c.get(f'/tasks/{tid}/attachments/{aid}', headers=h[0]).content == body
        assert c.get(f'/tasks/{tid}/attachments/{aid}', headers=h[1]).status_code == 403

def test_zip_is_not_docx(scenario):
    c, h, pid, tid = scenario
    data = io.BytesIO()
    with zipfile.ZipFile(data, 'w') as archive:
        archive.writestr('unrelated.txt', 'test')
    assert c.post(f'/tasks/{tid}/attachments', headers=h[0], files={
        'file': ('bad.docx', data.getvalue(),
                 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    }).status_code == 415

def test_admin_roles_and_audit(scenario):
    c, h, pid, tid = scenario
    assert c.get('/admin/audit', headers=h[0]).status_code == 403
    assert c.get('/admin/audit', headers=h[3]).json()[0]['action'] == 'task_created'
    assert c.patch('/admin/users/1/role', headers=h[0], json={'role': 'admin'}).status_code == 403
    assert c.patch('/admin/users/1/role', headers=h[3], json={'role': 'unknown'}).status_code == 422
    assert c.patch('/admin/users/1/role', headers=h[3], json={'role': 'supervisor'}).status_code == 200

def test_unique_version_constraint(scenario):
    from app.main import TaskVersion
    from sqlalchemy.exc import IntegrityError
    c, h, pid, tid = scenario
    with SessionLocal() as db:
        db.add(TaskVersion(task_id=tid, version=1, title='Дубль', description='Дубль'))
        with pytest.raises(IntegrityError):
            db.commit()
        db.rollback()
