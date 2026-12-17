"""Isolated live integration check. Needs PostgreSQL binaries and installed dependencies.
Creates and removes its own temporary PostgreSQL cluster; never uses user databases.
"""
import json, os, platform, re, secrets, shutil, socket, subprocess, sys, tempfile, time
from pathlib import Path
import requests
import psycopg

ROOT = Path(__file__).resolve().parents[1]
BIN = Path(os.environ.get('UNIFIED_PG_BIN', '/usr/lib/postgresql/16/bin'))
RESULTS = []

def check(name, condition):
    if not condition: raise AssertionError(name)
    RESULTS.append(name)
    print('PASS ' + name, flush=True)

def port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0)); return s.getsockname()[1]

def main():
    children=[]; logs=[]
    env=os.environ.copy()
    env.pop('UNIFIED_SERVICE_KEY',None)
    with tempfile.TemporaryDirectory(prefix='spbieiu-check-') as tmp:
        folder=Path(tmp)
        def start(args,cwd,variables,name):
            log=open(folder/(name+'.log'),'w+',encoding='utf-8',errors='replace');logs.append((name,log))
            p=subprocess.Popen(args,cwd=cwd,env=variables,stdout=log,stderr=subprocess.STDOUT)
            children.append(p);return p
        def run(args,cwd,variables,name):
            r=subprocess.run(args,cwd=cwd,env=variables,capture_output=True,text=True,timeout=240)
            if r.returncode:
                (ROOT/'verification').mkdir(exist_ok=True)
                (ROOT/'verification/failed-check.log').write_text(r.stdout+r.stderr,encoding='utf-8')
                raise RuntimeError(name+' failed; details in verification/failed-check.log')
            print(name+': '+r.stdout[-350:].strip(),flush=True)
            return r.stdout
        def wait(url,p):
            for _ in range(160):
                if p.poll() is not None:raise RuntimeError('Server exited: '+url)
                try:
                    r=requests.get(url,timeout=.5)
                    if r.status_code<500:return
                except requests.RequestException:pass
                time.sleep(.15)
            raise RuntimeError('Readiness timeout: '+url)
        try:
            pgport=port()
            run([str(BIN/'initdb'),'-D',str(folder/'pg'),'-A','trust','-U','agent','--no-locale','--encoding=UTF8'],ROOT,env,'Initialize isolated PostgreSQL')
            pgargs=[str(BIN/'postgres'),'-D',str(folder/'pg'),'-h','127.0.0.1','-p',str(pgport)]
            if os.name != 'nt': pgargs += ['-k','']
            pg=start(pgargs,ROOT,env,'postgres')
            dsn=f'postgresql://agent@127.0.0.1:{pgport}/postgres'
            for _ in range(100):
                try:
                    with psycopg.connect(dsn,autocommit=True) as c:
                        for name in ('unified_core','unified_ideas','upstream_ideas','spbtech_tests'):c.execute('CREATE DATABASE '+name)
                    break
                except psycopg.OperationalError:time.sleep(.1)
            else:raise RuntimeError('PostgreSQL unavailable')
            ideascwd=ROOT/'services/daniil';corecwd=ROOT/'services/core'
            native={**env,'SECRET_KEY':secrets.token_hex(32),'DATABASE_URL':dsn.replace('/postgres','/upstream_ideas'),'RATE_LOGIN_LIMIT':'1000','RATE_WRITE_LIMIT':'1000'}
            run([sys.executable,'seed.py'],ideascwd,native,'Seed isolated upstream fixtures')
            output=run([sys.executable,'-m','pytest','tests','-q'],ideascwd,native,'Daniil original tests')
            check('Daniil original workflow and local notification contract tests', '20 passed' in output)
            coretest={**env,'TEST_DATABASE_URL':dsn.replace('postgresql://','postgresql+psycopg://').replace('/postgres','/spbtech_tests')}
            output=run([sys.executable,'-m','pytest','tests','-q'],corecwd,coretest,'Core original PostgreSQL tests')
            check('Core original workflow and regression tests on PostgreSQL', 'passed' in output and 'failed' not in output)
            ep,cp,ip=port(),port(),port()
            secret=secrets.token_hex(32)
            shared={**env,'UNIFIED_SERVICE_KEY':secret,'APP_SECRET':secret,'SECRET_KEY':secret,'RATE_WRITE_LIMIT':'1000','RATE_LOGIN_LIMIT':'1000'}
            ideaenv={**shared,'DATABASE_URL':dsn.replace('/postgres','/unified_ideas'),'PORT':str(ip),'HOST':'127.0.0.1'}
            run([sys.executable,'-c','from database import initialize; initialize()'],ideascwd,ideaenv,'Initialize integration schema')
            coreenv={**shared,'DATABASE_URL':dsn.replace('postgresql://','postgresql+psycopg://').replace('/postgres','/unified_core'),'UPLOAD_DIR':str(folder/'uploads')}
            core=start([sys.executable,'-m','uvicorn','app.main:app','--host','127.0.0.1','--port',str(cp)],corecwd,coreenv,'core')
            ideas=start([sys.executable,'app.py'],ideascwd,ideaenv,'ideas')
            base=f'http://127.0.0.1:{ep}'
            gateway=start(['node','server/index.mjs'],ROOT,{**shared,'PORT':str(ep),'DATA_DIR':str(folder/'gateway'),'CORE_URL':f'http://127.0.0.1:{cp}','IDEAS_URL':f'http://127.0.0.1:{ip}'},'gateway')
            wait(f'http://127.0.0.1:{cp}/health',core);wait(f'http://127.0.0.1:{ip}/health',ideas);wait(base+'/api/session',gateway)
            def call(s,method,path,body=None,status=200,**kw):
                r=s.request(method,base+path,json=body,timeout=20,**kw)
                if r.status_code!=status:raise AssertionError(f'{method} {path}: expected {status}, got {r.status_code}: {r.text[:700]}')
                return r.json() if r.content and 'application/json' in r.headers.get('content-type','') else r
            def session(email,password):
                s=requests.Session();s.headers['X-Spbieiu-Request']='1'
                call(s,'POST','/api/session',{'email':email,'password':password})
                return s
            credentials={}
            for name in ('demo-accounts.txt','admin-account.txt'):
                for line in (folder/'gateway'/name).read_text().splitlines():
                    match=re.match(r'(\S+@\S+):\s*(\S+)',line)
                    if match:credentials[match[1]]=match[2]
            student=session('student@demo.local',credentials['student@demo.local'])
            teacher=session('teacher@demo.local',credentials['teacher@demo.local'])
            admin=session('admin@demo.local',credentials['admin@demo.local'])
            anon=requests.Session()
            call(anon,'GET','/api/integrations/core/me',status=401)
            check('Anonymous integration access rejected',True)
            check('Single login reaches both backend identities',call(student,'GET','/api/integrations/core/me')['role']=='student' and call(student,'GET','/api/integrations/ideas/api/session')['user']['role']=='student')
            check('Direct backend access and forged assertion rejected',requests.get(f'http://127.0.0.1:{cp}/me').status_code==401 and requests.get(f'http://127.0.0.1:{ip}/api/teams').status_code==401 and requests.get(f'http://127.0.0.1:{cp}/me',headers={'X-Unified-Identity':'forged'}).status_code==401)
            call(student,'POST','/api/proposals',{},status=409)
            check('Second writable proposal source disabled',True)
            teacherid=call(teacher,'GET','/api/session')['id']
            for email,role in [('member@example.org','student'),('outsider@example.org','student'),('otherteacher@example.org','teacher')]:
                call(admin,'POST','/api/admin/users',{'email':email,'role':role,'fullName':'Integration Test User','password':'SyntheticTestPass123!','teacherId':teacherid},status=201)
            member=session('member@example.org','SyntheticTestPass123!'); outsider=session('outsider@example.org','SyntheticTestPass123!'); otherteacher=session('otherteacher@example.org','SyntheticTestPass123!')
            pre='/api/integrations/ideas/api'
            profile=call(member,'GET','/api/session')['profile']
            call(member,'PUT','/api/profile',{**profile,'faculty':'IT','course':'3','skills':['Python','SQL'],'freeHours':6,'emailEnabled':True})
            mapped=call(member,'GET',pre+'/session')['user']['id']
            found=call(student,'GET',pre+'/students?skill=python&course=3&hours=6')['items']
            check('Common profile course, skills and availability reach team search',any(u['id']==mapped and u['free_hours']==6 for u in found))
            with psycopg.connect(ideaenv['DATABASE_URL']) as c:
                check('Notification email comes from the signed account profile',c.execute('SELECT email,email_enabled FROM users WHERE id=%s',(mapped,)).fetchone()==('member@example.org',True))
            call(member,'PATCH',pre+'/profile',{'skills':['python'],'free_hours':'8','email_enabled':False})
            saved=call(member,'GET','/api/session')['profile']
            check('Embedded profile saves back to common account',saved['freeHours']==8 and saved['skills']==['python'] and saved['emailEnabled'] is False)
            check('Profile remains consistent on following module request',call(member,'GET',pre+'/profile')['free_hours']==8)
            before=call(student,'GET','/api/session')['profile']
            call(admin,'PATCH',pre+'/profile',{'skills':['forged'],'free_hours':40,'email_enabled':True},status=403)
            check('Admin profile request cannot overwrite a student with the same numeric id',call(student,'GET','/api/session')['profile']==before)
            idea=call(student,'POST',pre+'/ideas',{'title':'Unified project integration','body':'A complete integration scenario with team collaboration.','tags':['python','web']},status=201)['id']
            call(outsider,'POST',f'{pre}/ideas/{idea}/convert',{},status=403)
            call(outsider,'POST',f'/api/integrations/core/integration/ideas/{idea}',{'title':'Forged idea binding','description':'Must be blocked'},status=404)
            check('Internal idea binding endpoint cannot be called by browser',True)
            converted=call(student,'POST',f'{pre}/ideas/{idea}/convert',{},status=201)
            repeat=call(student,'POST',f'{pre}/ideas/{idea}/convert',{})
            tid=converted['technical_task_id'];teamid=converted['team_id']
            check('Idea conversion creates one team and one technical task',repeat['technical_task_id']==tid and repeat['team_id']==teamid)
            corepre='/api/integrations/core'
            check('Converted draft visible in unified task list',any(t['id']==tid for t in call(student,'GET',corepre+'/integration/tasks')))
            call(outsider,'GET',f'{corepre}/tasks/{tid}',status=403)
            call(student,'POST',f'{corepre}/tasks/{tid}/submit',{})
            call(student,'PATCH',f'{corepre}/tasks/{tid}/status',{'status':'accepted'},status=403)
            call(otherteacher,'PATCH',f'{corepre}/tasks/{tid}/status',{'status':'accepted'},status=403)
            call(teacher,'PATCH',f'{corepre}/tasks/{tid}/status',{'status':'revision'})
            fields={'title':'Unified project approved','description':'Reviewed detailed description','goals':'Working integration','requirements':'Access control and versioning','tech_stack':'React, Express, FastAPI, Flask','deadline':'2027-06-01','expected_result':'Working platform','team_roles':'Developer and tester'}
            call(student,'PUT',f'{corepre}/tasks/{tid}/version',fields)
            call(teacher,'POST',f'{corepre}/tasks/{tid}/comments',{'text':'Integration review comment'},status=201)
            call(student,'POST',f'{corepre}/tasks/{tid}/submit',{})
            call(teacher,'PATCH',f'{corepre}/tasks/{tid}/status',{'status':'accepted'})
            detail=call(student,'GET',f'{corepre}/integration/tasks/{tid}')
            check('Assigned teacher review, revision and complete version history',detail['current_version']==2 and detail['status']=='accepted' and len(detail['versions'])==2 and all(detail['versions'][-1][k]==v for k,v in fields.items()))
            call(student,'POST',f'{corepre}/tasks/{tid}/attachments',status=201,files={'file':('sample.pdf',b'%PDF-1.4\nSynthetic integration attachment','application/pdf')})
            attachments=call(teacher,'GET',f'{corepre}/tasks/{tid}/attachments')
            aid=attachments[0]['id']
            download=call(teacher,'GET',f'{corepre}/tasks/{tid}/attachments/{aid}')
            check('Multipart attachment upload and authorized download',download.content.startswith(b'%PDF-'))
            call(outsider,'GET',f'{corepre}/tasks/{tid}/attachments/{aid}',status=403)
            wid=call(student,'POST',f'/api/unified/tasks/{tid}/publish',{},status=201)['workspace_id']
            check('Accepted task publishes one project workspace',call(student,'POST',f'/api/unified/tasks/{tid}/publish',{},status=201)['workspace_id']==wid)
            call(outsider,'GET',f'/api/projects/{wid}',status=404)
            opening=call(student,'POST',pre+'/openings',{'team_id':teamid,'title':'Integration tester','skills':['python'],'min_hours':0},status=201)['id']
            recommended=call(student,'GET',f'{pre}/openings/{opening}/recommendations')['items']
            check('Recommendations use synchronized candidate skills and hours',any(u['id']==mapped and u['free_hours']==8 for u in recommended))
            application=call(member,'POST',f'{pre}/openings/{opening}/applications',{'message':'I can test the integration'},status=201)['id']
            call(outsider,'POST',f'{pre}/applications/{application}/decision',{'status':'accepted'},status=403)
            call(student,'POST',f'{pre}/applications/{application}/decision',{'status':'accepted'})
            check('Accepted team membership grants project board access',any(p['id']==wid for p in call(member,'GET','/api/projects')))
            proposalid=call(member,'GET',f'/api/projects/{wid}')['proposalId']
            check('Team member can read agreed task snapshot from project board',call(member,'GET',f'/api/proposals/{proposalid}')['status']=='accepted')
            call(outsider,'GET',f'/api/proposals/{proposalid}',status=404)
            board=call(member,'POST',f'/api/projects/{wid}/stages',{'title':'Integration verification','due':'2027-05-01'},status=201)
            check('Team member can collaborate on stages; outsider cannot',len(board['stages'])==1)
            call(outsider,'POST',f'/api/projects/{wid}/stages',{'title':'Forbidden','due':'2027-05-01'},status=404)
            check('Original ideas interface served behind common login',student.get(base+'/community/').status_code==200 and anon.get(base+'/community/',allow_redirects=False).status_code in (302,303))
            script=student.get(base+'/community/static/app.js').text
            check('Ideas UI uses authenticated same-origin gateway', '/api/integrations/ideas' in script and 'X-Spbieiu-Request' in script)
            report={'passed':len(RESULTS),'failed':0,'checks':RESULTS,'environment':platform.system()+', Node 24, PostgreSQL; isolated synthetic fixtures','checked_at':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime()),'upstreams':json.loads((ROOT/'docs/UPSTREAMS.json').read_text())}
            (ROOT/'verification').mkdir(exist_ok=True)
            (ROOT/'verification/live-check.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')
            print(f'TOTAL PASS={len(RESULTS)} FAIL=0',flush=True)
        except Exception:
            for name,log in logs:
                log.flush();log.seek(0)
                print('\nLOG '+name+'\n'+log.read()[-5500:],flush=True)
            raise
        finally:
            for p in reversed(children):
                if p.poll() is None:p.terminate()
            for p in reversed(children):
                try:p.wait(timeout=10)
                except subprocess.TimeoutExpired:p.kill();p.wait()
            for _,log in logs:log.close()
if __name__=='__main__':main()
