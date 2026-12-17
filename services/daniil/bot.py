"""Long polling bot: /start CODE, /help, /ideas, /notifications."""
import time
from database import pool, open_pool
from worker import telegram

def handle_message(message):
    if message.get('chat',{}).get('type')!='private':return
    chat_id=message['chat']['id']; parts=message.get('text','').split(maxsplit=1)
    cmd=parts[0].split('@')[0] if parts else ''
    with pool.connection() as c:
        if cmd=='/start' and len(parts)==2:
            link=c.execute('SELECT * FROM bot_links WHERE code=%s AND used_at IS NULL AND expires_at>now() FOR UPDATE',(parts[1],)).fetchone()
            if not link:answer='Код недействителен. Создайте новый код в профиле.'
            else:
                c.execute('UPDATE users SET telegram_chat_id=%s WHERE id=%s',(chat_id,link['user_id']))
                c.execute('UPDATE bot_links SET used_at=now() WHERE code=%s',(parts[1],));answer='Профиль привязан. Доступны /ideas и /notifications.'
        elif cmd=='/ideas':
            items=c.execute('SELECT id,title FROM ideas WHERE NOT hidden ORDER BY created_at DESC,id DESC LIMIT 5').fetchall()
            answer='Последние идеи:\n'+'\n'.join(f'{r["id"]}. {r["title"]}' for r in items)
        elif cmd=='/notifications':
            user=c.execute('SELECT id FROM users WHERE telegram_chat_id=%s',(chat_id,)).fetchone()
            if not user:answer='Сначала привяжите профиль через /start КОД.'
            else:
                ns=c.execute('SELECT text FROM notifications WHERE user_id=%s ORDER BY id DESC LIMIT 5',(user['id'],)).fetchall()
                answer='\n\n'.join(n['text'] for n in ns) or 'Новых уведомлений нет.'
        else:answer='Создайте код в профиле сайта и отправьте /start КОД. Команды: /ideas, /notifications, /help.'
    telegram('sendMessage',{'chat_id':chat_id,'text':answer})

def main():
    open_pool()
    with pool.connection() as c:
        row=c.execute("SELECT value FROM settings WHERE key='telegram_offset'").fetchone()
    offset=int(row['value']) if row else 0
    while True:
        try:
            for update in telegram('getUpdates',{'offset':offset,'timeout':25,'allowed_updates':['message']}):
                if update.get('message'):handle_message(update['message'])
                offset=update['update_id']+1
                with pool.connection() as c:c.execute("INSERT INTO settings VALUES('telegram_offset',%s) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value",(str(offset),))
        except Exception as e:
            print('Telegram polling:',type(e).__name__,flush=True);time.sleep(5)
if __name__=='__main__':main()
