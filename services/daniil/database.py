"""Configuration, pooled PostgreSQL access and local .env loading."""
import os
from pathlib import Path
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

ROOT = Path(__file__).resolve().parent
def load_env():
    path = ROOT / '.env'
    if path.exists():
        for line in path.read_text(encoding='utf-8-sig').splitlines():
            if line.strip() and not line.startswith('#') and '=' in line:
                k,v = line.split('=',1)
                os.environ.setdefault(k.strip(),v.strip())
load_env()
pool = ConnectionPool(os.environ['DATABASE_URL'], min_size=2, max_size=24,
                      timeout=10, kwargs={'row_factory':dict_row}, open=False)
def open_pool():
    if pool.closed: pool.open(wait=True)
def initialize():
    open_pool()
    with pool.connection() as c:
        script=(ROOT/'sql/schema.sql').read_text(encoding='utf-8')
        c.execute(script.removeprefix('BEGIN;').rsplit('COMMIT;',1)[0])
