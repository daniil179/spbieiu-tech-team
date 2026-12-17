"""Gateway identity provisioning; local auth remains available outside unified mode."""
import os
import secrets
import re
from flask import request, g, abort
from werkzeug.security import generate_password_hash
from unified_identity import verify

def install(app, pool):
    if os.getenv('UNIFIED_SERVICE_KEY'):
        with pool.connection() as c:
            c.execute('ALTER TABLE users ADD COLUMN IF NOT EXISTS external_subject text')
            c.execute('CREATE UNIQUE INDEX IF NOT EXISTS users_external_subject ON users(external_subject)')

    @app.before_request
    def identity():
        token = request.headers.get('X-Unified-Identity')
        if not token:
            if os.getenv('UNIFIED_SERVICE_KEY') and request.path.startswith('/api/'):
                abort(401, description='Войдите через единый интерфейс')
            return
        try:
            claim = verify(token, 'ideas', request.method, request.path)
        except (ValueError, TypeError, KeyError):
            abort(401, description='Недействительное удостоверение шлюза')
        if request.path in ('/api/login', '/api/logout', '/api/register'):
            abort(403, description='Используйте единый вход')
        role = 'moderator' if claim['role'] in ('teacher', 'admin') else 'student'
        # Dedicated service namespace avoids matching existing users by email or numeric ID.
        suffix = claim['sub'].replace(':', '_')
        profile = claim.get('profile')
        if profile is not None:
            if (not isinstance(profile, dict)
                or not isinstance(profile.get('email'), str)
                or not re.fullmatch(r'[^@\s]+@[^@\s]+\.[^@\s]+', profile['email'])
                or type(profile.get('course')) is not int or not 1 <= profile['course'] <= 6
                or type(profile.get('free_hours')) is not int or not 0 <= profile['free_hours'] <= 40
                or type(profile.get('email_enabled')) is not bool
                or not isinstance(profile.get('skills'), list) or len(profile['skills']) > 12
                or any(not isinstance(s, str) or not 1 <= len(s) <= 30 for s in profile['skills'])):
                abort(401, description='Некорректный профиль общего аккаунта')
        with pool.connection() as c:
            u = c.execute('SELECT id,username,display_name,role FROM users WHERE external_subject=%s',
                          (claim['sub'],)).fetchone()
            if not u:
                u = c.execute('''INSERT INTO users(username,display_name,password_hash,role,email,course,
                    free_hours,skills,consent_at,email_enabled,external_subject)
                    VALUES(%s,%s,%s,%s,%s,1,0,'{}',now(),false,%s)
                    ON CONFLICT(external_subject) DO UPDATE SET display_name=EXCLUDED.display_name,
                    role=EXCLUDED.role RETURNING id,username,display_name,role''',
                    (suffix, claim['name'], generate_password_hash(secrets.token_urlsafe(32)),
                     role, suffix + '@unified.invalid', claim['sub'])).fetchone()
            else:
                u = c.execute('''UPDATE users SET display_name=%s,role=%s WHERE external_subject=%s
                    RETURNING id,username,display_name,role''', (claim['name'], role, claim['sub'])).fetchone()
            if profile is not None:
                c.execute('''UPDATE users SET email=%s,course=%s,skills=%s,free_hours=%s,
                    email_enabled=%s WHERE id=%s''', (profile['email'], profile['course'],
                    profile['skills'], profile['free_hours'], profile['email_enabled'], u['id']))
        g.user = u
        g.unified = True
