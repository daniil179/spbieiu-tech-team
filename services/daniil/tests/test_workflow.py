import json, os, time, uuid
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import pytest
from app import app, pool

@pytest.fixture(scope='module')
def clients():
    result={}
    for name in ['daniil','anna','maxim','elena','moderator']:
        c=app.test_client();csrf=c.get('/api/session').json['csrf']
        r=c.post('/api/login',json={'username':name,'password':'Practice2026!'},headers={'X-CSRF-Token':csrf})
        assert r.status_code==200
        result[name]=(c,r.json['csrf'],r.json['user']['id'])
    return result
def post(client,url,data):
    c,csrf,_=client
    return c.post(url,json=data,headers={'X-CSRF-Token':csrf})
def create(clients,who='daniil'):
    r=post(clients[who],'/api/ideas',{'title':'Проверка '+uuid.uuid4().hex[:8],'body':'Учебное описание идеи для автоматического испытания.','tags':['python','git']})
    assert r.status_code==201
    return r.json['id']

def test_01_health_and_anonymous_write():
    c=app.test_client();assert c.get('/health').json['status']=='ok'
    csrf=c.get('/api/session').json['csrf']
    assert c.post('/api/ideas',json={},headers={'X-CSRF-Token':csrf}).status_code==401
def test_02_csrf(clients):
    assert clients['daniil'][0].post('/api/ideas',json={'title':'CSRF'}).status_code==403
def test_03_password_not_exposed(clients):
    r=clients['daniil'][0].get('/api/students');assert r.status_code==200
    assert all(not {'password_hash','email','telegram_chat_id'}&set(u) for u in r.json['items'])
def test_04_consent_required():
    c=app.test_client();csrf=c.get('/api/session').json['csrf']
    assert c.post('/api/register',json={'username':'no_consent'},headers={'X-CSRF-Token':csrf}).status_code==400
def test_05_vote_unique_and_change(clients):
    i=create(clients)
    for value in [1,1,-1]:assert post(clients['anna'],f'/api/ideas/{i}/vote',{'value':value}).status_code==200
    with pool.connection() as c:
        row=c.execute('SELECT count(*) n,sum(value) v FROM votes WHERE idea_id=%s',(i,)).fetchone()
    assert row['n']==1 and row['v']==-1
def test_06_comment_thread_mentions(clients):
    i=create(clients);post(clients['anna'],f'/api/ideas/{i}/subscribe',{'enabled':True})
    a=post(clients['maxim'],f'/api/ideas/{i}/comments',{'body':'@anna предлагаю обсудить интерфейс'})
    b=post(clients['anna'],f'/api/ideas/{i}/comments',{'body':'Отвечаю в ветке','parent_id':a.json['id']})
    assert a.status_code==201 and b.status_code==201
    with pool.connection() as c:
        assert c.execute('SELECT count(*) n FROM notifications WHERE user_id=%s',(clients['anna'][2],)).fetchone()['n']>0
def test_07_cross_idea_parent_rejected(clients):
    a=create(clients);b=create(clients)
    parent=post(clients['anna'],f'/api/ideas/{a}/comments',{'body':'Корневой комментарий'}).json['id']
    assert post(clients['anna'],f'/api/ideas/{b}/comments',{'body':'Другой контекст','parent_id':parent}).status_code==400
def test_08_conversion_author_and_idempotence(clients):
    i=create(clients)
    assert post(clients['anna'],f'/api/ideas/{i}/convert',{}).status_code==403
    first=post(clients['daniil'],f'/api/ideas/{i}/convert',{});again=post(clients['daniil'],f'/api/ideas/{i}/convert',{})
    assert first.status_code==201 and again.status_code==200 and first.json==again.json
def setup_opening(clients):
    i=create(clients);t=post(clients['daniil'],f'/api/ideas/{i}/convert',{}).json['team_id']
    o=post(clients['daniil'],'/api/openings',{'team_id':t,'title':'Разработчик Python','skills':['python','git'],'course':3,'min_hours':4})
    assert o.status_code==201
    return t,o.json['id']
def test_09_application_decision_acl_and_membership(clients):
    t,o=setup_opening(clients)
    a=post(clients['anna'],f'/api/openings/{o}/applications',{'message':'Готова помочь'});assert a.status_code==201
    aid=a.json['id']
    assert post(clients['anna'],f'/api/applications/{aid}/decision',{'status':'accepted'}).status_code==403
    assert post(clients['daniil'],f'/api/applications/{aid}/decision',{'status':'accepted'}).status_code==200
    assert post(clients['daniil'],f'/api/applications/{aid}/decision',{'status':'declined'}).status_code==409
    with pool.connection() as c:assert c.execute('SELECT 1 FROM team_members WHERE team_id=%s AND user_id=%s',(t,clients['anna'][2])).fetchone()
def test_10_invitation_recipient_and_decline(clients):
    t,o=setup_opening(clients)
    a=post(clients['daniil'],f'/api/openings/{o}/applications',{'kind':'invitation','student_id':clients['maxim'][2]});assert a.status_code==201
    aid=a.json['id']
    assert post(clients['daniil'],f'/api/applications/{aid}/decision',{'status':'accepted'}).status_code==403
    assert post(clients['maxim'],f'/api/applications/{aid}/decision',{'status':'declined'}).status_code==200
    with pool.connection() as c:assert not c.execute('SELECT 1 FROM team_members WHERE team_id=%s AND user_id=%s',(t,clients['maxim'][2])).fetchone()
def test_11_student_filter(clients):
    r=clients['daniil'][0].get('/api/students?skill=python&course=3&hours=4')
    assert r.status_code==200 and r.json['items']
    assert all('python' in u['skills'] and u['course']==3 and u['free_hours']>=4 for u in r.json['items'])
def test_12_recommendation_rules_and_explanation(clients):
    t,o=setup_opening(clients)
    assert clients['anna'][0].get(f'/api/openings/{o}/recommendations').status_code==403
    r=clients['daniil'][0].get(f'/api/openings/{o}/recommendations').json
    assert r['items'] and all(u['id']!=clients['daniil'][2] for u in r['items'])
    assert [u['score'] for u in r['items']]==sorted([u['score'] for u in r['items']],reverse=True)
    from database import ROOT
    path=ROOT/'config.json';original=path.read_text(encoding='utf-8');cfg=json.loads(original)
    try:
        cfg['recommendations']['skill_weight']=7;path.write_text(json.dumps(cfg,ensure_ascii=False),encoding='utf-8')
        after=clients['daniil'][0].get(f'/api/openings/{o}/recommendations').json
        before={u['id']:u for u in r['items']}
        assert all(u['score']-before[u['id']]['score']==4*u['matched_skills'] for u in after['items'])
    finally:path.write_text(original,encoding='utf-8')
def test_13_moderation_and_hidden_access(clients):
    i=create(clients);r=post(clients['anna'],'/api/reports',{'idea_id':i,'reason':'Проверка модерации'})
    assert r.status_code==201
    assert post(clients['daniil'],f'/api/moderation/{r.json["id"]}',{'hide':True}).status_code==403
    assert post(clients['moderator'],f'/api/moderation/{r.json["id"]}',{'hide':True}).status_code==200
    assert clients['anna'][0].get(f'/api/ideas/{i}').status_code==404
    assert post(clients['moderator'],f'/api/moderation/{r.json["id"]}',{'hide':False}).status_code==200
def test_14_sql_injection_and_invalid_vote(clients):
    assert clients['daniil'][0].get("/api/ideas?q=';DROP%20TABLE%20users;--").status_code==200
    i=create(clients);assert post(clients['anna'],f'/api/ideas/{i}/vote',{'value':0}).status_code==400
def test_15_antispam():
    from app import limit
    key='test:'+uuid.uuid4().hex
    with pool.connection() as c:
        assert [limit(c,key,2) for _ in range(3)]==[True,True,False]
def test_16_chat_validation(clients):
    t,o=setup_opening(clients);c,csrf,_=clients['daniil']
    assert c.patch(f'/api/teams/{t}',json={'chat_url':'javascript:alert(1)'},headers={'X-CSRF-Token':csrf}).status_code==400
    assert c.patch(f'/api/teams/{t}',json={'chat_url':'https://t.me/tech_team_demo'},headers={'X-CSRF-Token':csrf}).status_code==200
def test_17_xss_data_is_inert(clients):
    r=post(clients['anna'],'/api/ideas',{'title':'<script>alert(1)</script>','body':'Ввод HTML должен оставаться текстом.','tags':[]})
    assert r.status_code==201
    assert "script-src 'self'" in r.headers['Content-Security-Policy']
    js=(Path(__file__).parents[1]/'static/app.js').read_text(encoding='utf-8')
    assert 'esc(i.title)' in js and 'esc(c.body)' in js
def test_18_notification_owner_only(clients):
    with pool.connection() as c:
        n=c.execute('INSERT INTO notifications(user_id,text) VALUES(%s,%s) RETURNING id',(clients['anna'][2],'Контроль доступа')).fetchone()['id']
    assert post(clients['maxim'],f'/api/notifications/{n}/read',{}).status_code==404
    assert post(clients['anna'],f'/api/notifications/{n}/read',{}).status_code==200
