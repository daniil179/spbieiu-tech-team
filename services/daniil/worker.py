"""Notification outbox worker restored during integration: local SMTP and Telegram API.
External channels are opt-in: ENABLE_NOTIFICATIONS=1 starts this worker.
"""
import os
import smtplib
import ssl
import time
from email.message import EmailMessage
import requests
from database import pool, open_pool

def telegram(method, payload):
    token = os.environ.get('TELEGRAM_TOKEN')
    if not token:
        raise RuntimeError('TELEGRAM_TOKEN is not configured')
    base = os.getenv('TELEGRAM_API_BASE', 'https://api.telegram.org').rstrip('/')
    result = requests.post(f'{base}/bot{token}/{method}', json=payload, timeout=35).json()
    if not result.get('ok'):
        raise RuntimeError('Telegram request failed')
    return result['result']

def dispatch_once():
    open_pool()
    with pool.connection() as c:
        row = c.execute('''SELECT d.*, n.text, u.email, u.email_enabled, u.telegram_chat_id
            FROM deliveries d JOIN notifications n ON n.id=d.notification_id
            JOIN users u ON u.id=n.user_id
            WHERE d.state='pending' AND d.next_attempt_at<=now()
            ORDER BY d.id FOR UPDATE OF d SKIP LOCKED LIMIT 1''').fetchone()
        if not row:
            return 0
        attempts = row['attempts'] + 1
        try:
            skip = ((row['channel'] == 'email' and not row['email_enabled']) or
                    (row['channel'] == 'telegram' and
                     (not row['telegram_chat_id'] or not os.getenv('TELEGRAM_TOKEN'))))
            if skip:
                c.execute("UPDATE deliveries SET state='skipped',attempts=%s,error='' WHERE id=%s",
                          (attempts, row['id']))
                return 1
            if row['channel'] == 'email':
                msg = EmailMessage()
                msg['Subject'] = 'СПбИЭиУ Tech: уведомление'
                msg['From'] = os.getenv('SMTP_FROM', 'noreply@unified.invalid')
                msg['To'] = row['email']
                msg.set_content(row['text'])
                client = smtplib.SMTP_SSL if os.getenv('SMTP_SSL') == '1' else smtplib.SMTP
                options = {'context': ssl.create_default_context()} if client is smtplib.SMTP_SSL else {}
                with client(os.getenv('SMTP_HOST', '127.0.0.1'), int(os.getenv('SMTP_PORT', '1025')), timeout=10, **options) as smtp:
                    if os.getenv('SMTP_STARTTLS') == '1':
                        smtp.starttls(context=ssl.create_default_context())
                    if os.getenv('SMTP_USER'):
                        smtp.login(os.environ['SMTP_USER'], os.environ['SMTP_PASSWORD'])
                    smtp.send_message(msg)
            else:
                telegram('sendMessage', {'chat_id': row['telegram_chat_id'], 'text': row['text']})
            c.execute("UPDATE deliveries SET state='sent',attempts=%s,error='',sent_at=now() WHERE id=%s",
                      (attempts, row['id']))
        except Exception as e:
            c.execute('''UPDATE deliveries SET state=%s,attempts=%s,error=%s,
                next_attempt_at=now()+(%s * interval '1 second') WHERE id=%s''',
                ('failed' if attempts >= 3 else 'pending', attempts, type(e).__name__, 2 ** attempts, row['id']))
        return 1

if __name__ == '__main__':
    while True:
        dispatch_once()
        time.sleep(1)
