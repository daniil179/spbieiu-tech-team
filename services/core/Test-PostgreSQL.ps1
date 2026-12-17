$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
if (-not $env:TEST_DATABASE_URL) {
  throw 'Задайте TEST_DATABASE_URL для отдельной пустой тестовой БД: таблицы будут удаляться!'
}
if ($env:TEST_DATABASE_URL -notmatch 'spbtech_tests(?:\?|$)') {
  throw 'Для защиты рабочих данных имя базы в TEST_DATABASE_URL должно быть spbtech_tests'
}
& .\.venv\Scripts\python.exe -m pytest -q
exit $LASTEXITCODE
