"""Ideas and teams API. All mutations require session authentication and CSRF."""
import json, os, re, secrets, time, threading
from datetime import timedelta
from functools import wraps
from flask import Flask, request, session, jsonify, g, render_template, abort
from werkzeug.security import generate_password_hash, check_password_hash
from psycopg.errors import UniqueViolation, CheckViolation, ForeignKeyViolation
from database import ROOT, pool, open_pool

app = Flask(__name__)
secret = os.getenv('SECRET_KEY','')
if len(secret)<32: raise RuntimeError('Set a random SECRET_KEY (32+ characters) in .env')
app.config.update(SECRET_KEY=secret, MAX_CONTENT_LENGTH=64*1024,
 SESSION_COOKIE_HTTPONLY=True,SESSION_COOKIE_SAMESITE='Lax',
 SESSION_COOKIE_SECURE=os.getenv('COOKIE_SECURE')=='1',PERMANENT_SESSION_LIFETIME=timedelta(hours=8))
open_pool()
from unified import install as install_unified
install_unified(app, pool)

def config(): return json.loads((ROOT/'config.json').read_text(encoding='utf-8'))
recommendation_cache={}
recommendation_lock=threading.Lock()
def rows(c,sql,args=()): return c.execute(sql,args).fetchall()
def one(c,sql,args=()): return c.execute(sql,args).fetchone()
def number(v,lo=1,hi=2**31-1):
    try: n=int(v)
    except (ValueError,TypeError): abort(400,description='Нужно целое число')
    if not lo<=n<=hi: abort(400,description='Число вне допустимого диапазона')
    return n
def text(v,lo=1,hi=2000):
    if not isinstance(v,str) or not lo<=len(v.strip())<=hi: abort(400,description=f'Текст: от {lo} до {hi} символов')
    return v.strip()
def tags(v):
    if not isinstance(v,list) or len(v)>12: abort(400,description='Не более 12 тегов')
    return sorted(set(text(x,1,30).lower() for x in v))
def limit(c,key,max_count,seconds=60):
    bucket=int(time.time())//seconds
    r=one(c,"""INSERT INTO rate_limits(key,bucket,count) VALUES(%s,%s,1)
      ON CONFLICT(key) DO UPDATE SET count=CASE WHEN rate_limits.bucket=EXCLUDED.bucket
      THEN rate_limits.count+1 ELSE 1 END,bucket=EXCLUDED.bucket RETURNING count""",(key,bucket))
    return r['count']<=max_count

@app.before_request
def prepare():
    if getattr(g, 'unified', False):
        if request.method in ('POST','PATCH','DELETE','PUT'):
            with pool.connection() as c:
                allowed=limit(c,f'write:{g.user["id"]}',int(os.getenv('RATE_WRITE_LIMIT','30')))
            if not allowed:abort(429,description='Слишком много действий, подождите минуту')
        return
    g.user=None
    if session.get('uid'):
        with pool.connection() as c:
            g.user=one(c,'SELECT id,username,display_name,role FROM users WHERE id=%s',(session['uid'],))
    if request.path.startswith('/api/') and request.method in ('POST','PATCH','DELETE','PUT'):
        if request.headers.get('X-CSRF-Token')!=session.get('csrf') or not session.get('csrf'):
            abort(403,description='Неверный CSRF-токен; обновите страницу')
        if request.path not in ('/api/login','/api/register'):
            if not g.user: abort(401,description='Войдите в систему')
            with pool.connection() as c:
                allowed=limit(c,f'write:{g.user["id"]}',int(os.getenv('RATE_WRITE_LIMIT','30')))
            if not allowed: abort(429,description='Слишком много действий, подождите минуту')

@app.after_request
def headers(r):
    if request.method in ('POST','PATCH','DELETE','PUT') and r.status_code<400:
        with recommendation_lock:recommendation_cache.clear()
    r.headers['X-Content-Type-Options']='nosniff'
    r.headers['X-Frame-Options']='DENY'
    r.headers['Referrer-Policy']='same-origin'
    r.headers['Content-Security-Policy']="default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; frame-ancestors 'none'"
    if request.path.startswith('/api/'): r.headers['Cache-Control']='no-store'
    if r.status_code==429:r.headers['Retry-After']='60'
    return r

@app.errorhandler(400)
@app.errorhandler(401)
@app.errorhandler(403)
@app.errorhandler(404)
@app.errorhandler(409)
@app.errorhandler(413)
@app.errorhandler(429)
def error(e):
    defaults={400:'Некорректный запрос',401:'Войдите в систему',403:'Недостаточно прав для этого действия',404:'Запись не найдена',409:'Конфликт данных',413:'Запрос слишком большой',429:'Слишком много действий, подождите минуту'}
    message=e.description if re.search('[А-Яа-я]',e.description) else defaults.get(e.code,'Ошибка запроса')
    return jsonify(error=message),e.code
@app.errorhandler(UniqueViolation)
def duplicate(e): return jsonify(error='Такая запись уже существует'),409
@app.errorhandler(CheckViolation)
@app.errorhandler(ForeignKeyViolation)
def invalid(e): return jsonify(error='Нарушена целостность данных'),400
@app.errorhandler(500)
def internal(e): return jsonify(error='Внутренняя ошибка, обратитесь к администратору'),500

def login_required(f):
    @wraps(f)
    def wrapped(*a,**kw):
        if not g.user: abort(401,description='Войдите в систему')
        return f(*a,**kw)
    return wrapped
def idea(c,i):
    r=one(c,'SELECT * FROM ideas WHERE id=%s',(i,))
    if not r or (r['hidden'] and (not g.user or g.user['role']!='moderator')): abort(404)
    return r
def owned_team(c,t):
    r=one(c,'SELECT t.*,p.owner_id FROM teams t JOIN projects p ON p.id=t.project_id WHERE t.id=%s',(t,))
    if not r:abort(404)
    if r['owner_id']!=g.user['id']:abort(403)
    return r
def notification(c,uid,kind,**values):
    message=config()['templates'].get(kind,'{title}').format(**values)
    n=one(c,'INSERT INTO notifications(user_id,text) VALUES(%s,%s) RETURNING id',(uid,message))
    c.execute("INSERT INTO deliveries(notification_id,channel) VALUES(%s,'email'),(%s,'telegram')",(n['id'],n['id']))
    return n['id']

@app.get('/')
def home():return render_template('index.html')
@app.get('/health')
def health():
    with pool.connection() as c:one(c,'SELECT 1')
    return jsonify(status='ok',component='ideas-teams',version='1.0.0')
@app.get('/api/session')
def current():
    session.setdefault('csrf',secrets.token_urlsafe(32))
    return jsonify(user=g.user,csrf=session['csrf'])
@app.post('/api/register')
def register():
    d=request.get_json(); user=text(d.get('username'),3,40)
    with pool.connection() as c:
        allowed=limit(c,'register:'+request.remote_addr,5,3600)
    if not allowed:abort(429,description='Превышен лимит регистрации')
    if not re.fullmatch(r'[a-z0-9_]+',user):abort(400,description='Логин: a-z, цифры, _')
    if d.get('consent') is not True:abort(400,description='Требуется согласие на обработку данных профиля')
    email=text(d.get('email'),5,120)
    if not re.fullmatch(r'[^@\s]+@[^@\s]+\.[^@\s]+',email):abort(400,description='Некорректный e-mail')
    password=text(d.get('password'),10,128)
    with pool.connection() as c:
        uid=one(c,"""INSERT INTO users(username,display_name,password_hash,email,course,free_hours,skills,consent_at)
         VALUES(%s,%s,%s,%s,%s,%s,%s,now()) RETURNING id""",
         (user,text(d.get('display_name'),2,80),generate_password_hash(password),email,
          number(d.get('course'),1,6),number(d.get('free_hours'),0,40),tags(d.get('skills',[]))))['id']
    session.clear();session.update(uid=uid,csrf=secrets.token_urlsafe(32));session.permanent=True
    return jsonify(id=uid,csrf=session['csrf']),201
@app.post('/api/login')
def login():
    with pool.connection() as c:
        allowed=limit(c,'login:'+request.remote_addr,int(os.getenv('RATE_LOGIN_LIMIT','10')))
        u=one(c,'SELECT * FROM users WHERE username=%s',(str(request.get_json().get('username','')),))
    if not allowed:abort(429,description='Слишком много попыток входа')
    if not u or not check_password_hash(u['password_hash'],str(request.get_json().get('password',''))):abort(401,description='Неверный логин или пароль')
    session.clear();session.update(uid=u['id'],csrf=secrets.token_urlsafe(32));session.permanent=True
    return jsonify(user={k:u[k] for k in ('id','username','display_name','role')},csrf=session['csrf'])
@app.post('/api/logout')
def logout():session.clear();return jsonify(ok=True)

@app.get('/api/ideas')
def feed():
    offset=number(request.args.get('offset',0),0,1000000); size=number(request.args.get('limit',20),1,50)
    tag=request.args.get('tag','').lower()[:30]; query=request.args.get('q','')[:100]
    with pool.connection() as c:
        result=rows(c,"""SELECT i.*,u.display_name,COALESCE(v.score,0)::int score,
           COALESCE(cm.total,0)::int comments_count FROM
           (SELECT * FROM ideas WHERE NOT hidden AND (%s='' OR %s=ANY(tags))
           AND (%s='' OR title ILIKE %s) ORDER BY created_at DESC,id DESC LIMIT %s OFFSET %s) i
           JOIN users u ON u.id=i.author_id
           LEFT JOIN LATERAL (SELECT sum(value) score FROM votes WHERE idea_id=i.id) v ON true
           LEFT JOIN LATERAL (SELECT count(*) total FROM comments WHERE idea_id=i.id AND NOT hidden) cm ON true
           ORDER BY i.created_at DESC,i.id DESC""",(tag,tag,query,'%'+query+'%',size,offset))
    return jsonify(items=result,offset=offset,limit=size)
@app.post('/api/ideas')
def add_idea():
    d=request.get_json()
    with pool.connection() as c:
        r=one(c,'INSERT INTO ideas(author_id,title,body,tags) VALUES(%s,%s,%s,%s) RETURNING *',
           (g.user['id'],text(d.get('title'),3,160),text(d.get('body'),10,5000),tags(d.get('tags',[]))))
        c.execute('INSERT INTO subscriptions VALUES(%s,%s)',(r['id'],g.user['id']))
    return jsonify(r),201
@app.get('/api/ideas/<int:i>')
def detail(i):
    with pool.connection() as c:
        r=idea(c,i)
        r['comments']=rows(c,'SELECT c.*,u.display_name,u.username FROM comments c JOIN users u ON u.id=c.author_id WHERE idea_id=%s AND NOT hidden ORDER BY id',(i,))
        r['project']=one(c,'SELECT p.*,t.id team_id FROM projects p JOIN teams t ON t.project_id=p.id WHERE idea_id=%s',(i,))
    return jsonify(r)
@app.post('/api/ideas/<int:i>/vote')
def vote(i):
    value=number(request.get_json().get('value'),-1,1)
    if value==0:abort(400,description='Голос: 1 или -1')
    with pool.connection() as c:
        idea(c,i)
        c.execute('INSERT INTO votes VALUES(%s,%s,%s) ON CONFLICT(idea_id,user_id) DO UPDATE SET value=EXCLUDED.value',(i,g.user['id'],value))
        score=one(c,'SELECT sum(value)::int score FROM votes WHERE idea_id=%s',(i,))
    return jsonify(score)
@app.post('/api/ideas/<int:i>/subscribe')
def subscribe(i):
    with pool.connection() as c:
        idea(c,i)
        if request.get_json().get('enabled',True):c.execute('INSERT INTO subscriptions VALUES(%s,%s) ON CONFLICT DO NOTHING',(i,g.user['id']))
        else:c.execute('DELETE FROM subscriptions WHERE idea_id=%s AND user_id=%s',(i,g.user['id']))
    return jsonify(ok=True)
@app.post('/api/ideas/<int:i>/comments')
def comment(i):
    d=request.get_json();body=text(d.get('body'),1,2000)
    with pool.connection() as c:
        it=idea(c,i);parent=d.get('parent_id')
        if parent is not None:
            parent=number(parent)
            if not one(c,'SELECT id FROM comments WHERE id=%s AND idea_id=%s AND NOT hidden',(parent,i)):abort(400,description='Родительский комментарий относится к другой идее или скрыт')
        r=one(c,'INSERT INTO comments(idea_id,author_id,parent_id,body) VALUES(%s,%s,%s,%s) RETURNING *',(i,g.user['id'],parent,body))
        mentions=rows(c,'SELECT id FROM users WHERE username=ANY(%s)',(re.findall(r'@([a-z0-9_]{3,40})',body),))
        mentioned={u['id'] for u in mentions}; subscribers={s['user_id'] for s in rows(c,'SELECT user_id FROM subscriptions WHERE idea_id=%s',(i,))}
        for uid in (mentioned|subscribers)-{g.user['id']}:
            notification(c,uid,'mention' if uid in mentioned else 'comment',actor=g.user['display_name'],title=it['title'])
    return jsonify(r),201
@app.post('/api/ideas/<int:i>/convert')
def convert(i):
    with pool.connection() as c:
        it=one(c,'SELECT * FROM ideas WHERE id=%s FOR UPDATE',(i,))
        if not it or it['hidden']:abort(404)
        if it['author_id']!=g.user['id']:abort(403)
        old=one(c,'SELECT p.id,t.id team_id FROM projects p JOIN teams t ON t.project_id=p.id WHERE p.idea_id=%s',(i,))
        if old:return jsonify(old)
        p=one(c,'INSERT INTO projects(idea_id,owner_id,title) VALUES(%s,%s,%s) RETURNING id',(i,g.user['id'],it['title']))
        t=one(c,'INSERT INTO teams(project_id,name) VALUES(%s,%s) RETURNING id',(p['id'],it['title']))
        c.execute("INSERT INTO team_members VALUES(%s,%s,'Руководитель')",(t['id'],g.user['id']))
        c.execute("INSERT INTO audit_log(actor_id,action,target) VALUES(%s,'convert',%s)",(g.user['id'],str(i)))
    return jsonify(id=p['id'],team_id=t['id']),201

@app.get('/api/students')
@login_required
def students():
    skill=request.args.get('skill','').lower()[:30];course=number(request.args.get('course',0),0,6);hours=number(request.args.get('hours',0),0,40)
    with pool.connection() as c:
        r=rows(c,"""SELECT id,username,display_name,course,free_hours,skills FROM users
         WHERE (%s='' OR %s=ANY(skills)) AND (%s=0 OR course=%s) AND free_hours>=%s
         ORDER BY display_name,id LIMIT 100""",(skill,skill,course,course,hours))
    return jsonify(items=r)
@app.get('/api/openings')
@login_required
def openings():
    with pool.connection() as c:
        r=rows(c,'SELECT o.*,t.name team_name,p.owner_id FROM openings o JOIN teams t ON t.id=o.team_id JOIN projects p ON p.id=t.project_id WHERE NOT o.closed ORDER BY o.id DESC LIMIT 100')
    return jsonify(items=r)
@app.post('/api/openings')
def add_opening():
    d=request.get_json()
    with pool.connection() as c:
        owned_team(c,number(d.get('team_id')))
        r=one(c,'INSERT INTO openings(team_id,title,skills,course,min_hours) VALUES(%s,%s,%s,%s,%s) RETURNING *',
          (d['team_id'],text(d.get('title'),3,100),tags(d.get('skills',[])),number(d['course'],1,6) if d.get('course') else None,number(d.get('min_hours',2),0,40)))
    return jsonify(r),201
@app.get('/api/openings/<int:o>/recommendations')
@login_required
def recommend(o):
    cfg=config()['recommendations']
    with pool.connection() as c:
        op=one(c,'SELECT * FROM openings WHERE id=%s AND NOT closed',(o,))
        if not op:abort(404)
        owned_team(c,op['team_id'])
        key=(o,json.dumps(cfg,sort_keys=True))
        with recommendation_lock:
            cached=recommendation_cache.get(key)
            if cached and time.monotonic()-cached[0]<5:return jsonify(items=cached[1],rules=cfg)
        r=rows(c,"""SELECT u.id,u.username,u.display_name,u.skills,u.course,u.free_hours,m.matched_skills,
          m.matched_skills*%s+CASE WHEN u.course=%s THEN %s ELSE 0 END+LEAST(u.free_hours/2,5)*%s score
          FROM users u CROSS JOIN LATERAL
          (SELECT count(*)::int matched_skills FROM unnest(u.skills) s WHERE s=ANY(%s)) m
          WHERE u.role='student' AND m.matched_skills>0 AND u.free_hours>=%s AND NOT EXISTS
          (SELECT 1 FROM team_members tm WHERE tm.team_id=%s AND tm.user_id=u.id)
          ORDER BY score DESC,u.id LIMIT 20""",(cfg['skill_weight'],op['course'],cfg['course_weight'],cfg['free_hours_weight'],op['skills'],max(op['min_hours'],cfg['minimum_hours']),op['team_id']))
    for u in r:
        u['reason']=f"Совпало навыков: {u['matched_skills']}; курс {u['course']}; свободно {u['free_hours']} ч/нед."
    with recommendation_lock:
        if len(recommendation_cache)>128:recommendation_cache.clear()
        recommendation_cache[key]=(time.monotonic(),r)
    return jsonify(items=r,rules=cfg)
@app.post('/api/openings/<int:o>/applications')
def apply(o):
    d=request.get_json();kind=d.get('kind','application')
    if kind not in ('application','invitation'):abort(400)
    with pool.connection() as c:
        op=one(c,'SELECT o.*,p.owner_id FROM openings o JOIN teams t ON t.id=o.team_id JOIN projects p ON p.id=t.project_id WHERE o.id=%s AND NOT o.closed',(o,))
        if not op:abort(404)
        student=g.user['id']
        if kind=='invitation':
            owned_team(c,op['team_id']);student=number(d.get('student_id'))
        elif op['owner_id']==student:abort(400,description='Нельзя подать заявку в собственную команду')
        if one(c,'SELECT 1 FROM team_members WHERE team_id=%s AND user_id=%s',(op['team_id'],student)):abort(409,description='Участник уже в команде')
        r=one(c,'INSERT INTO applications(opening_id,student_id,kind,message) VALUES(%s,%s,%s,%s) RETURNING *',(o,student,kind,str(d.get('message',''))[:1000]))
        notification(c,student if kind=='invitation' else op['owner_id'],'application',actor=g.user['display_name'],title=op['title'])
    return jsonify(r),201
@app.get('/api/applications')
@login_required
def applications():
    with pool.connection() as c:
        r=rows(c,"""SELECT a.*,o.title,o.team_id,p.owner_id,u.display_name FROM applications a JOIN openings o ON o.id=a.opening_id
         JOIN teams t ON t.id=o.team_id JOIN projects p ON p.id=t.project_id JOIN users u ON u.id=a.student_id
         WHERE a.student_id=%s OR p.owner_id=%s ORDER BY a.id DESC LIMIT 100""",(g.user['id'],g.user['id']))
        for a in r:a['can_decide']=a['status']=='pending' and (g.user['id']==(a['student_id'] if a['kind']=='invitation' else a['owner_id']))
    return jsonify(items=r)
@app.post('/api/applications/<int:a>/decision')
def decide(a):
    status=request.get_json().get('status')
    if status not in ('accepted','declined'):abort(400)
    with pool.connection() as c:
        r=one(c,'SELECT * FROM applications WHERE id=%s FOR UPDATE',(a,))
        if not r:abort(404)
        op=one(c,'SELECT o.*,p.owner_id FROM openings o JOIN teams t ON t.id=o.team_id JOIN projects p ON p.id=t.project_id WHERE o.id=%s',(r['opening_id'],))
        allowed=r['student_id'] if r['kind']=='invitation' else op['owner_id']
        if allowed!=g.user['id']:abort(403)
        if r['status']!='pending':abort(409,description='Решение уже принято')
        if op['closed']:abort(409,description='Объявление закрыто')
        c.execute('UPDATE applications SET status=%s,decided_at=now() WHERE id=%s',(status,a))
        if status=='accepted':c.execute('INSERT INTO team_members VALUES(%s,%s,%s) ON CONFLICT DO NOTHING',(op['team_id'],r['student_id'],op['title']))
        other=op['owner_id'] if r['kind']=='invitation' else r['student_id']
        notification(c,other,'decision',title=op['title'],status='принято' if status=='accepted' else 'отклонено')
    return jsonify(status=status)
@app.get('/api/teams')
@login_required
def teams():
    with pool.connection() as c:
        r=rows(c,'SELECT t.*,p.owner_id FROM teams t JOIN projects p ON p.id=t.project_id WHERE EXISTS(SELECT 1 FROM team_members tm WHERE tm.team_id=t.id AND tm.user_id=%s) ORDER BY t.id',(g.user['id'],))
        for t in r:t['members']=rows(c,'SELECT u.display_name,u.id,m.member_role FROM team_members m JOIN users u ON u.id=m.user_id WHERE m.team_id=%s ORDER BY m.user_id',(t['id'],))
    return jsonify(items=r)
@app.patch('/api/teams/<int:t>')
def team_settings(t):
    url=request.get_json().get('chat_url','')
    if url and not re.fullmatch(r'https://t\.me/[A-Za-z0-9_+/-]{3,150}',url):abort(400,description='Нужна ссылка https://t.me/...')
    with pool.connection() as c:
        owned_team(c,t);c.execute('UPDATE teams SET chat_url=%s WHERE id=%s',(url,t))
    return jsonify(ok=True)

@app.get('/api/notifications')
@login_required
def notifications():
    with pool.connection() as c:
        r=rows(c,"""SELECT n.*,COALESCE((SELECT json_agg(json_build_object('channel',d.channel,'state',d.state,'attempts',d.attempts,'sent_at',d.sent_at))
        FROM deliveries d WHERE d.notification_id=n.id),'[]') deliveries FROM notifications n WHERE user_id=%s ORDER BY id DESC LIMIT 100""",(g.user['id'],))
    return jsonify(items=r)
@app.post('/api/notifications/<int:n>/read')
def read_notification(n):
    with pool.connection() as c:
        r=c.execute('UPDATE notifications SET read_at=now() WHERE id=%s AND user_id=%s',(n,g.user['id']))
        if not r.rowcount:abort(404)
    return jsonify(ok=True)
@app.post('/api/bot/link')
def bot_link():
    code=secrets.token_urlsafe(24)
    with pool.connection() as c:c.execute("INSERT INTO bot_links(code,user_id,expires_at) VALUES(%s,%s,now()+interval '10 minutes')",(code,g.user['id']))
    username=os.getenv('BOT_USERNAME','')
    return jsonify(code=code,expires_minutes=10,url=f'https://t.me/{username}?start={code}' if username else None)
@app.patch('/api/profile')
def profile():
    d=request.get_json()
    with pool.connection() as c:
        c.execute('UPDATE users SET free_hours=%s,skills=%s,email_enabled=%s WHERE id=%s',
          (number(d.get('free_hours'),0,40),tags(d.get('skills',[])),bool(d.get('email_enabled',True)),g.user['id']))
    return jsonify(ok=True)
@app.get('/api/profile')
@login_required
def profile_current():
    with pool.connection() as c:
        r=one(c,'SELECT free_hours,skills,email_enabled,telegram_chat_id IS NOT NULL telegram_linked FROM users WHERE id=%s',(g.user['id'],))
    return jsonify(r)
@app.post('/api/reports')
def report():
    d=request.get_json(); iid=d.get('idea_id');cid=d.get('comment_id')
    if bool(iid)==bool(cid):abort(400,description='Укажите идею или комментарий')
    with pool.connection() as c:
        if iid:idea(c,number(iid))
        else:
            comment_row=one(c,'SELECT * FROM comments WHERE id=%s AND NOT hidden',(number(cid),))
            if not comment_row:abort(404)
            idea(c,comment_row['idea_id'])
        r=one(c,'INSERT INTO reports(reporter_id,idea_id,comment_id,reason) VALUES(%s,%s,%s,%s) RETURNING id',(g.user['id'],iid,cid,text(d.get('reason'),3,500)))
    return jsonify(r),201
@app.get('/api/moderation')
@login_required
def moderation():
    if g.user['role']!='moderator':abort(403)
    with pool.connection() as c:
        r=rows(c,'SELECT r.*,u.display_name,COALESCE(i.title,cm.body) content FROM reports r JOIN users u ON u.id=r.reporter_id LEFT JOIN ideas i ON i.id=r.idea_id LEFT JOIN comments cm ON cm.id=r.comment_id ORDER BY r.id DESC LIMIT 100')
    return jsonify(items=r)
@app.post('/api/moderation/<int:r>')
def moderate(r):
    if g.user['role']!='moderator':abort(403)
    hide=request.get_json().get('hide',True)
    if not isinstance(hide,bool):abort(400)
    with pool.connection() as c:
        row=one(c,'SELECT * FROM reports WHERE id=%s FOR UPDATE',(r,))
        if not row:abort(404)
        if row['idea_id']:c.execute('UPDATE ideas SET hidden=%s WHERE id=%s',(hide,row['idea_id']))
        else:c.execute('UPDATE comments SET hidden=%s WHERE id=%s',(hide,row['comment_id']))
        c.execute("UPDATE reports SET status='resolved' WHERE id=%s",(r,))
        c.execute('INSERT INTO audit_log(actor_id,action,target) VALUES(%s,%s,%s)',(g.user['id'],'hide' if hide else 'restore',f'report:{r}'))
    return jsonify(ok=True)

if __name__=='__main__':
    from waitress import serve
    # Windows select() has a socket limit; pending connects wait in the backlog.
    serve(app,host=os.getenv('HOST','127.0.0.1'),port=int(os.getenv('PORT','8093')),threads=32,connection_limit=400,backlog=1024)
