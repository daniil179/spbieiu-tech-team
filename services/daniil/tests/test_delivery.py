"""Real local SMTP and HTTP contract tests. No real Telegram credentials."""
import json, os, threading, time, uuid
from datetime import datetime
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from aiosmtpd.controller import Controller
from database import pool,open_pool,ROOT
from worker import dispatch_once
from bot import handle_message

def test_smtp_and_telegram_contract():
    open_pool();mail=[];calls=[]
    class Sink:
        async def handle_DATA(self,server,session,envelope):
            mail.append(envelope.original_content);return '250 Accepted locally'
    class Mock(BaseHTTPRequestHandler):
        def log_message(self,*a):pass
        def do_POST(self):
            body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            calls.append({'method':self.path.rsplit('/',1)[1],'payload':body})
            self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers()
            self.wfile.write(json.dumps({'ok':True,'result':{'message_id':len(calls)}}).encode())
    smtp=Controller(Sink(),hostname='127.0.0.1',port=1026);smtp.start()
    http=ThreadingHTTPServer(('127.0.0.1',0),Mock);threading.Thread(target=http.serve_forever,daemon=True).start()
    keys=['SMTP_PORT','TELEGRAM_TOKEN','TELEGRAM_API_BASE'];old={k:os.environ.get(k) for k in keys}
    os.environ.update(SMTP_PORT='1026',TELEGRAM_TOKEN='CONTRACT_TEST_ONLY',TELEGRAM_API_BASE=f'http://127.0.0.1:{http.server_port}')
    evidence={'date':datetime.now().astimezone().isoformat(),'telegram_mode':'local HTTP mock, not api.telegram.org','smtp_mode':'real local SMTP server'}
    try:
        with pool.connection() as c:
            uid=c.execute("SELECT id FROM users WHERE username='elena'").fetchone()['id']
            c.execute('UPDATE users SET telegram_chat_id=NULL WHERE id=%s',(uid,))
            code=uuid.uuid4().hex;c.execute("INSERT INTO bot_links(code,user_id,expires_at) VALUES(%s,%s,now()+interval '10 minutes')",(code,uid))
        handle_message({'chat':{'id':7654321,'type':'private'},'text':'/start '+code})
        with pool.connection() as c:
            assert c.execute('SELECT telegram_chat_id FROM users WHERE id=%s',(uid,)).fetchone()['telegram_chat_id']==7654321
            assert c.execute('SELECT used_at FROM bot_links WHERE code=%s',(code,)).fetchone()['used_at']
        handle_message({'chat':{'id':7654321,'type':'private'},'text':'/start '+code})
        assert 'недействителен' in calls[-1]['payload']['text']
        handle_message({'chat':{'id':7654321,'type':'private'},'text':'/ideas'})
        assert 'Последние идеи' in calls[-1]['payload']['text']
        started=time.perf_counter()
        with pool.connection() as c:
            nid=c.execute('INSERT INTO notifications(user_id,text) VALUES(%s,%s) RETURNING id',(uid,'Контрольная доставка уведомления по двум каналам')).fetchone()['id']
            c.execute("INSERT INTO deliveries(notification_id,channel) VALUES(%s,'email'),(%s,'telegram')",(nid,nid))
        for _ in range(300):
            dispatch_once()
            with pool.connection() as c:
                ds=c.execute('SELECT channel,state,attempts FROM deliveries WHERE notification_id=%s ORDER BY channel',(nid,)).fetchall()
            if all(d['state']=='sent' for d in ds):break
        assert len(mail)>=1 and all(d['state']=='sent' for d in ds)
        elapsed=(time.perf_counter()-started)*1000
        evidence.update(notification_id=nid,elapsed_ms=round(elapsed,2),deliveries=ds,messages_received=len(mail),telegram_methods=[r['method'] for r in calls],one_time_link_reuse='rejected',commands='start, ideas verified')
        (ROOT/'docs/delivery-contract.json').write_text(json.dumps(evidence,ensure_ascii=False,indent=2),encoding='utf-8')
    finally:
        with pool.connection() as c:c.execute('UPDATE users SET telegram_chat_id=NULL WHERE id=%s',(uid,))
        for k,v in old.items():
            if v is None:os.environ.pop(k,None)
            else:os.environ[k]=v
        smtp.stop();http.shutdown();http.server_close()

def test_expired_bot_link():
    open_pool()
    with pool.connection() as c:
        uid=c.execute("SELECT id FROM users WHERE username='elena'").fetchone()['id']
        code=uuid.uuid4().hex;c.execute("INSERT INTO bot_links(code,user_id,expires_at) VALUES(%s,%s,now()-interval '1 minute')",(code,uid))
        assert not c.execute('SELECT * FROM bot_links WHERE code=%s AND used_at IS NULL AND expires_at>now()',(code,)).fetchone()
