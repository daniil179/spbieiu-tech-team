"""Изоляция данных обязательна даже при запуске одного файла тестов."""
import os
import tempfile
from pathlib import Path
from sqlalchemy.engine import make_url

TEMP = tempfile.TemporaryDirectory()
url = os.getenv('TEST_DATABASE_URL')
if url and make_url(url).database != 'spbtech_tests':
    raise RuntimeError('Тесты удаляют таблицы: разрешена только отдельная БД spbtech_tests')
os.environ['DATABASE_URL'] = url or 'sqlite:///' + str(Path(TEMP.name) / 'test.db')
os.environ['APP_SECRET'] = 'test-secret-unique'
os.environ['UPLOAD_DIR'] = str(Path(TEMP.name) / 'files')
