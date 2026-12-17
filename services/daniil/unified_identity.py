"""Short-lived, audience/method/path-bound server assertions; never sent to the browser."""
import base64
import hashlib
import hmac
import json
import os
import re
import time

def verify(token, audience, method, path):
    key = os.getenv('UNIFIED_SERVICE_KEY', '')
    if len(key) < 32 or not token or len(token) > 16000:
        raise ValueError('Missing service identity')
    body, signature = token.split('.')
    expected = hmac.new(key.encode(), body.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, signature):
        raise ValueError('Invalid signature')
    data = json.loads(base64.urlsafe_b64decode(body + '=' * (-len(body) % 4)))
    now = int(time.time())
    if (data.get('aud') != audience or data.get('method') != method or data.get('path') != path
        or not isinstance(data.get('exp'), int) or not now <= data['exp'] <= now + 60
        or data.get('role') not in ('student', 'teacher', 'admin')
        or not re.fullmatch(r'egor:(?:user|admin):[1-9][0-9]*', data.get('sub', ''))):
        raise ValueError('Invalid assertion claims')
    return data
