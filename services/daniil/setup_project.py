"""Interactive first setup of a NEW local practice database only."""
import getpass, os, secrets
from pathlib import Path
import psycopg
from psycopg import sql
from urllib.parse import quote
ROOT=Path(__file__).parent
def main():
    if (ROOT/'.env').exists():
        raise SystemExit('.env already exists. Keep it, or move it aside yourself before a new setup.')
    host=input('PostgreSQL host [127.0.0.1]: ').strip() or '127.0.0.1'
    port=int(input('Port [5432]: ').strip() or '5432')
    admin=input('Administrator [postgres]: ').strip() or 'postgres'
    password=getpass.getpass('Administrator password (not saved): ')
    dbname='tech_practice';user='tech_practice_user';app_password=secrets.token_urlsafe(24)
    with psycopg.connect(host=host,port=port,user=admin,password=password,dbname='postgres',autocommit=True) as c:
        if c.execute('SELECT 1 FROM pg_database WHERE datname=%s',(dbname,)).fetchone():
            raise SystemExit('tech_practice already exists. Nothing changed. Use its .env or choose a separate PostgreSQL server.')
        if c.execute('SELECT 1 FROM pg_roles WHERE rolname=%s',(user,)).fetchone():
            raise SystemExit('tech_practice_user already exists. Nothing changed; consult the administrator.')
        c.execute(sql.SQL('CREATE ROLE {} LOGIN PASSWORD {}').format(sql.Identifier(user),sql.Literal(app_password)))
        c.execute(sql.SQL('CREATE DATABASE {}').format(sql.Identifier(dbname)))
    with psycopg.connect(host=host,port=port,user=admin,password=password,dbname=dbname) as c:
        c.execute((ROOT/'sql/schema.sql').read_text(encoding='utf-8'))
        c.execute(sql.SQL('GRANT CONNECT ON DATABASE {} TO {}').format(sql.Identifier(dbname),sql.Identifier(user)))
        c.execute(sql.SQL('GRANT USAGE ON SCHEMA public TO {}').format(sql.Identifier(user)))
        c.execute(sql.SQL('GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO {}').format(sql.Identifier(user)))
        c.execute(sql.SQL('GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO {}').format(sql.Identifier(user)))
    data=(ROOT/'.env.example').read_text(encoding='utf-8').replace('postgresql://tech_app:CHANGE_ME@127.0.0.1:5432/tech_practice',f'postgresql://{user}:{quote(app_password)}@{host}:{port}/{dbname}').replace('GENERATE_RANDOM_SECRET_AT_LEAST_32_CHARACTERS',secrets.token_hex(32))
    (ROOT/'.env').write_text(data,encoding='utf-8')
    from seed import seed
    seed()
    print('Setup complete. Start: python mail_server.py; python worker.py; python app.py')
if __name__=='__main__':main()
