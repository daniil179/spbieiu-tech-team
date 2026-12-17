"""Synthetic profiles: no real personal data. Idempotent demo data."""
from werkzeug.security import generate_password_hash
from database import initialize,pool,open_pool

def seed():
    open_pool()
    with pool.connection() as check:
        present=check.execute("SELECT to_regclass('public.users') present").fetchone()['present']
    if not present:initialize()
    demos=[('daniil','Даниил','student',['python','postgresql','git'],3,8),
           ('anna','Анна','student',['python','ui','git'],3,6),
           ('maxim','Максим','student',['javascript','ui'],2,4),
           ('elena','Елена','student',['postgresql','тестирование','git'],3,10),
           ('moderator','Модератор','moderator',['модерация'],4,6)]
    ph=generate_password_hash('Practice2026!')
    with pool.connection() as c:
        for username,name,role,skills,course,hours in demos:
            c.execute('INSERT INTO users(username,display_name,password_hash,role,email,course,free_hours,skills,consent_at) VALUES(%s,%s,%s,%s,%s,%s,%s,%s,now()) ON CONFLICT(username) DO NOTHING',
            (username,name,ph,role,username+'@students.example',course,hours,skills))
        if c.execute('SELECT count(*) n FROM ideas').fetchone()['n']:return
        uid=c.execute("SELECT id FROM users WHERE username='daniil'").fetchone()['id']
        aid=c.execute("SELECT id FROM users WHERE username='anna'").fetchone()['id']
        items=[('Навигатор студенческих проектов','Предлагаю объединить учебные проекты, идеи и команды в одном каталоге. Нужен разработчик API и тестировщик.',['python','postgresql']),
        ('Карта доступных аудиторий','Сервис покажет свободные аудитории для встреч команд. Начнем с расписания и фильтра по корпусу.',['web','ui']),
        ('Бот взаимопомощи перед сессией','Бот объединит студентов по предметам и будет напоминать о встречах учебных групп.',['telegram','python'])]
        mid=c.execute("SELECT id FROM users WHERE username='maxim'").fetchone()['id']
        for item_index,(title,body,tags) in enumerate(items):
            i=c.execute('INSERT INTO ideas(author_id,title,body,tags) VALUES(%s,%s,%s,%s) RETURNING id',(uid,title,body,tags)).fetchone()['id']
            if item_index>0:c.execute('UPDATE ideas SET author_id=%s WHERE id=%s',(aid if item_index==1 else mid,i))
            c.execute('INSERT INTO subscriptions VALUES(%s,%s),(%s,%s)',(i,uid,i,aid))
        first=c.execute('SELECT min(id) id FROM ideas').fetchone()['id']
        c.execute("INSERT INTO comments(idea_id,author_id,body) VALUES(%s,%s,'Готова помочь с интерфейсом и обсуждением API. @daniil, какие экраны нужны сначала?')",(first,aid))
        pr=c.execute('INSERT INTO projects(idea_id,owner_id,title) VALUES(%s,%s,%s) RETURNING id',(first,uid,items[0][0])).fetchone()['id']
        team=c.execute('INSERT INTO teams(project_id,name) VALUES(%s,%s) RETURNING id',(pr,'Команда навигатора')).fetchone()['id']
        c.execute("INSERT INTO team_members VALUES(%s,%s,'Руководитель')",(team,uid))
        c.execute('INSERT INTO openings(team_id,title,skills,course,min_hours) VALUES(%s,%s,%s,3,4)',(team,'Python-разработчик',['python','git']))
    print('Demo: daniil / anna / maxim / elena / moderator; password Practice2026!')
if __name__=='__main__':seed()
