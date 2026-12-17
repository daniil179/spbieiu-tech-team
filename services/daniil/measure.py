"""Reproducible local measurements; JSON includes scope and raw samples."""
import json, os, platform, statistics, time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
import requests
from database import pool,open_pool
open_pool()
BASE=os.getenv('BASE_URL','http://127.0.0.1:8093')
OUT=Path(__file__).parent/'docs';OUT.mkdir(exist_ok=True)
def pct(xs,p):return sorted(xs)[min(len(xs)-1,int((len(xs)-1)*p))]
def stat(samples):
    good=[s['ms'] for s in samples if s['status']==200]
    return {'requests':len(samples),'successful':len(good),'errors':len(samples)-len(good),
        'median_ms':round(statistics.median(good),2),'p95_ms':round(pct(good,.95),2),'max_ms':round(max(good),2)}
def prepare_data():
    with pool.connection() as c:
        ph=c.execute("SELECT password_hash FROM users WHERE username='daniil'").fetchone()['password_hash']
        c.execute("""INSERT INTO users(username,display_name,password_hash,email,course,free_hours,skills,consent_at)
          SELECT 'load_'||n,'Тестовый участник '||n,%s,'load_'||n||'@load.example',1+n%%4,2+n%%15,
          CASE WHEN n%%2=0 THEN ARRAY['python','git'] ELSE ARRAY['postgresql','тестирование'] END,now()
          FROM generate_series(1,500) n ON CONFLICT(username) DO NOTHING""",(ph,))
        c.execute("UPDATE users SET free_hours=2+substring(username from 6)::int % 15 WHERE username ~ '^load_[0-9]+$'")
        uid=c.execute("SELECT id FROM users WHERE username='daniil'").fetchone()['id']
        exists=c.execute("SELECT 1 FROM ideas WHERE title='Нагрузочная идея 1'").fetchone()
        if not exists:
            c.execute("""INSERT INTO ideas(author_id,title,body,tags,created_at)
              SELECT %s,'Нагрузочная идея '||n,'Синтетическое описание предложения для испытания производительности платформы.',
              ARRAY['нагрузка','python'],now()-interval '30 days'-n*interval '1 minute'
              FROM generate_series(1,10000) n""",(uid,))
        c.execute('ANALYZE')
        return {t:c.execute('SELECT count(*) n FROM '+t).fetchone()['n'] for t in ['users','ideas','comments','openings']}
def main():
    counts=prepare_data()
    s=requests.Session();s.trust_env=False
    csrf=s.get(BASE+'/api/session').json()['csrf']
    logged=s.post(BASE+'/api/login',json={'username':'daniil','password':'Practice2026!'},headers={'X-CSRF-Token':csrf})
    logged.raise_for_status();cookies=s.cookies.get_dict()
    endpoints=['/api/ideas?limit=20','/api/openings/1/recommendations']
    warm=[]
    for path in endpoints:
        for _ in range(10):s.get(BASE+path).raise_for_status()
        samples=[]
        for _ in range(50):
            t=time.perf_counter();r=s.get(BASE+path)
            samples.append({'ms':round((time.perf_counter()-t)*1000,3),'status':r.status_code})
        warm.append({'endpoint':path,**stat(samples),'samples':samples})
    def hit(n):
        client=requests.Session();client.trust_env=False
        t=time.perf_counter()
        try:
            r=client.get(BASE+endpoints[n%2],cookies=cookies,timeout=30)
            status=r.status_code
        except requests.RequestException as e:status=0
        finally:client.close()
        return {'endpoint':endpoints[n%2],'status':status,'ms':round((time.perf_counter()-t)*1000,3)}
    started=time.perf_counter()
    with ThreadPoolExecutor(max_workers=500) as ex: raw=list(ex.map(hit,range(1000)))
    elapsed=time.perf_counter()-started
    sql_times={}
    with pool.connection() as c:
        for name,query in [('unbounded','SELECT id,title,body,tags FROM ideas WHERE NOT hidden ORDER BY created_at DESC,id DESC'),
                           ('paginated','SELECT id,title,body,tags FROM ideas WHERE NOT hidden ORDER BY created_at DESC,id DESC LIMIT 20')]:
            values=[]
            for _ in range(20):
                t=time.perf_counter();count=len(c.execute(query).fetchall());values.append((time.perf_counter()-t)*1000)
            sql_times[name]={'rows':count,'median_ms':round(statistics.median(values),3)}
        plans=c.execute('EXPLAIN (ANALYZE,BUFFERS) SELECT * FROM ideas WHERE NOT hidden ORDER BY created_at DESC,id DESC LIMIT 20').fetchall()
    result={'date':datetime.now().astimezone().isoformat(),'platform':platform.platform(),'python':platform.python_version(),
      'logical_cpus':os.cpu_count(),'database':'PostgreSQL 18.7','test_data':counts,'warm':warm,
      'load':{'workers':500,'description':'1000 HTTP requests, up to 500 client threads; two read endpoints, same owner session for recommendations; not 500 real users.',
        'elapsed_seconds':round(elapsed,3),'requests_per_second':round(1000/elapsed,2),**stat(raw),'by_endpoint':[{ 'endpoint':path,**stat([s for s in raw if s['endpoint']==path])} for path in endpoints],'samples':raw},
      'sql_comparison':sql_times,'explain':[next(iter(r.values())) for r in plans]}
    (OUT/'measurements.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps({k:v for k,v in result.items() if k not in ('warm','load')},ensure_ascii=False,indent=2))
    print('WARM',[(w['endpoint'],w['p95_ms']) for w in warm]);print('LOAD',{k:v for k,v in result['load'].items() if k!='samples'})
if __name__=='__main__':main()
