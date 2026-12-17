import os
import tempfile
from pathlib import Path

from fastapi.testclient import TestClient
from app.main import app, SessionLocal, User, hash_password

client = TestClient(app)

def register(email='student@example.org'):
    return client.post('/auth/register', json={'email': email, 'password': 'TestPass123', 'full_name': 'Тестовый Студент'})

def auth(email='student@example.org'):
    response = client.post('/auth/login', json={'email': email, 'password': 'TestPass123'})
    return {'Authorization': 'Bearer ' + response.json()['access_token']}

def step_01_health():
    assert client.get('/health').json()['status'] == 'ok'

def step_02_register():
    assert register().status_code == 201

def step_03_duplicate_email():
    assert register().status_code == 409

def step_04_short_password():
    assert client.post('/auth/register', json={'email':'bad@example.org','password':'123','full_name':'Имя Фамилия'}).status_code == 422

def step_05_wrong_password():
    assert client.post('/auth/login',json={'email':'student@example.org','password':'wrong'}).status_code == 401

def step_06_login_me():
    assert client.get('/me', headers=auth()).json()['role'] == 'student'

def step_07_unauthorized():
    assert client.get('/me').status_code == 401

def step_08_create_project():
    response=client.post('/projects',headers=auth(),json={'name':'Учебная платформа','description':'Сервис ТЗ'})
    assert response.status_code == 201
    assert response.json()['id'] == 1

def step_09_create_task():
    response=client.post('/projects/1/tasks',headers=auth(),json={'title':'ТЗ платформы','description':'Приём заявок'})
    assert response.status_code == 201
    assert response.json()['version'] == 1

def step_10_version():
    response=client.put('/tasks/1/version',headers=auth(),json={'title':'ТЗ платформы v2','description':'История версий'})
    assert response.status_code == 200
    assert response.json()['version'] == 2

def step_11_history():
    response=client.get('/tasks/1',headers=auth())
    assert len(response.json()['versions']) == 2

def step_12_submit():
    assert client.post('/tasks/1/submit',headers=auth()).json()['status'] == 'review'

def step_13_cannot_edit_review():
    assert client.put('/tasks/1/version',headers=auth(),json={'title':'Запрет правки','description':'Текст'}).status_code == 409

def step_14_student_cannot_moderate():
    assert client.patch('/tasks/1/status',headers=auth(),json={'status':'accepted'}).status_code == 403

def step_15_comment():
    assert client.post('/tasks/1/comments',headers=auth(),json={'text':'Комментарий'}).status_code == 201

def step_16_other_user_cannot_access_task():
    assert register('other@example.org').status_code == 201
    assert client.get('/tasks/1',headers=auth('other@example.org')).status_code == 403

def step_17_upload_invalid_file():
    response=client.post('/tasks/1/attachments',headers=auth(),files={'file':('virus.exe',b'xxx','application/octet-stream')})
    assert response.status_code == 415

def step_18_upload_valid_pdf():
    response=client.post('/tasks/1/attachments',headers=auth(),files={'file':('test.pdf',b'%PDF-1.4\nexample','application/pdf')})
    assert response.status_code == 201

def step_19_access_admin_forbidden():
    assert client.get('/admin/audit',headers=auth()).status_code == 403

def step_20_moderator_accepts():
    with SessionLocal() as db:
        moderator=User(email='mod@example.org',password_hash=hash_password('TestPass123'),full_name='Модератор',role='moderator')
        db.add(moderator)
        db.commit()
    response=client.patch('/tasks/1/status',headers=auth('mod@example.org'),json={'status':'accepted'})
    assert response.status_code == 200
    assert response.json()['status']=='accepted'

def step_21_cannot_resubmit_accepted():
    assert client.post('/tasks/1/submit',headers=auth()).status_code == 409

def step_22_profile():
    assert client.put('/me/profile',headers=auth(),json={'description':'Python, PostgreSQL'}).status_code == 200

def step_23_skill():
    assert client.post('/me/skills',headers=auth(),json={'name':'FastAPI'}).status_code == 200

def step_24_missing_task():
    assert client.get('/tasks/999',headers=auth()).status_code == 404


def test_end_to_end_24_steps():
    """Один последовательный сценарий с 24 проверками, база очищается перед ним."""
    from app.main import Base, engine
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    step_01_health()
    step_02_register()
    step_03_duplicate_email()
    step_04_short_password()
    step_05_wrong_password()
    step_06_login_me()
    step_07_unauthorized()
    step_08_create_project()
    step_09_create_task()
    step_10_version()
    step_11_history()
    step_12_submit()
    step_13_cannot_edit_review()
    step_14_student_cannot_moderate()
    step_15_comment()
    step_16_other_user_cannot_access_task()
    step_17_upload_invalid_file()
    step_18_upload_valid_pdf()
    step_19_access_admin_forbidden()
    step_20_moderator_accepts()
    step_21_cannot_resubmit_accepted()
    step_22_profile()
    step_23_skill()
    step_24_missing_task()
