# HTTP API

Базовый адрес — `http://127.0.0.1:3000/api`. `GET /health` открыт. Для остальных чтений нужна cookie `spbieiu_session`. `POST /session` создаёт сессию. Изменяющие запросы передают `X-Spbieiu-Request: 1`. Для клиента с другого origin задайте `APP_ORIGINS` и передачу cookie. Идентификаторы объектов — числа, даты — `YYYY-MM-DD`.

| Метод и путь | Тело запроса | Успешный результат |
|---|---|---|
| `GET /health` | — | `200`, `{"status":"ok"}` |
| `POST /session` | `email`, `password` | `200`, пользователь и `Set-Cookie` |
| `GET /session` | — | `200`, текущий пользователь |
| `DELETE /session` | — | `204`, cookie очищается |
| `PUT /profile` | `fullName`, `faculty`, `course`, `skills`, `portfolio`, `links` | `200`, обновлённый пользователь |
| `GET /limits` | — | `200`, `maxFiles` и `maxBytes` |
| `GET /proposals` | — | `200`, доступные ТЗ. Преподаватель не видит черновики |
| `POST /proposals` | Поля черновика | `201`, карточка ТЗ. Нужно назначение преподавателя |
| `GET /proposals/:id` | — | `200`, карточка, вложения и лимиты |
| `PUT /proposals/:id` | Поля ТЗ | `200`, карточка. Студент редактирует свой черновик или ТЗ на доработке |
| `POST /proposals/:id/submit` | Полный набор полей ТЗ | `200`, карточка со статусом `review` |
| `POST /proposals/:id/decision` | `status` и необязательный `comment` | `200`, карточка с решением назначенного преподавателя |
| `POST /proposals/:id/attachments` | `multipart/form-data`, одно поле `file` | `201`, карточка с вложением |
| `GET /proposals/:id/attachments/:fileId` | — | `200`, скачиваемый файл |
| `DELETE /proposals/:id/attachments/:fileId` | — | `200`, карточка без вложения |
| `GET /projects` | — | `200`, проекты, краткий прогресс и сроки |
| `GET /projects/:id` | — | `200`, доска проекта |
| `GET /projects/:id/bootstrap` | — | `200`, `{ user, project }` |
| `POST /projects/:id/stages` | `title`, `due` | `201`, доска с новым этапом |
| `PATCH /projects/:id/stages/:stageId` | `done`, boolean | `200`, доска |
| `POST /projects/:id/stages/:stageId/milestones` | `title`, `due` | `201`, доска с контрольной точкой |
| `PATCH /projects/:id/milestones/:milestoneId` | `done`, boolean | `200`, доска |
| `POST /projects/:id/tasks` | `stageId`, `title`, необязательный `due` | `201`, доска с новой задачей |
| `PATCH /projects/:id/tasks/:taskId` | `status` | `200`, доска |
| `PUT /projects/:id/stages/:stageId/report` | `description`, `repository`, `demo` | `200`, доска с отчётом по этапу |

Поля ТЗ — `title`, `description`, `goals`, `requirements`, `stack`, `due`, `outcome`, `roles`. Решение принимает значения `revision`, `accepted` или `rejected`. Статусы задачи — `todo`, `doing`, `done`. Типы ответов находятся в [src/model.ts](../src/model.ts), ограничения строк и URL — в [server/validation.mjs](../server/validation.mjs).

Изменения доски доступны студенту-владельцу. Для создания ТЗ, вложений, этапов, контрольных точек и задач можно передать `Idempotency-Key` в формате UUID. При сетевом сбое повторяйте тот же запрос с тем же ключом. Другие данные с этим же ключом вызывают `409` в пределах 24 часов.

## Администрирование

Маршруты доступны только учётной записи администратора. Пароли в ответах API отсутствуют.

| Метод и путь | Тело запроса | Успешный результат |
|---|---|---|
| `GET /admin/users` | — | `200`, список студентов и преподавателей |
| `POST /admin/users` | `role`, `fullName`, `email`, `password`, необязательные `faculty`, `course`; для студента `teacherId` | `201`, созданная учётная запись |
| `PUT /admin/users/:id/password` | `password` | `204`, прежние сессии пользователя удалены |

Администратор не получает доступа к маршрутам учебных проектов и ТЗ. Учебная учётная запись администратора создаётся только в демонстрационном режиме. Её пароль хранится в закрытом файле `admin-account.txt`.

## Ошибки

| Код | Значение |
|---|---|
| `400` | Некорректный JSON |
| `401` | Нет действующей сессии или не прошёл вход |
| `403` | Действие запрещено роли или запрос не прошёл проверку источника |
| `404` | Маршрут, объект или файл отсутствует либо недоступен |
| `409` | Конфликт статуса, назначения или ключа повтора |
| `413` | Превышен допустимый размер тела или вложения |
| `422` | Недопустимые поля, формат или число вложений |
| `429` | Временное ограничение входа, ориентируйтесь на `Retry-After` |
| `500` | Внутренняя ошибка, используйте идентификатор инцидента при диагностике |

Ответ с ошибкой обычно содержит `message`. При ошибках полей ТЗ возвращается объект `fields`. Если произошла внутренняя ошибка, `incident` связывает её с серверным журналом.

## Пример через cURL

В Bash из каталога проекта с запущенным учебным API. Пример использует временный файл cookie и считывает тестовый пароль из локального файла.

~~~bash
api=http://127.0.0.1:3000/api
jar=$(mktemp)
trap 'rm -f -- "$jar"' EXIT

curl -fsS "$api/health"

node --input-type=module -e '
  import { readFileSync } from "node:fs";
  const data = readFileSync(".data/demo-accounts.txt", "utf8");
  const email = "student@demo.local";
  const row = data.split(/\r?\n/).find(line => line.startsWith(email + ": "));
  if (!row) throw new Error("Запустите локальный стенд");
  console.log(JSON.stringify({email, password:row.slice(email.length + 2)}));
' | curl -fsS -X POST -c "$jar" \
  -H 'Content-Type: application/json' \
  -H 'X-Spbieiu-Request: 1' \
  --data-binary @- "$api/session"

curl -fsS -b "$jar" "$api/projects"
curl -fsS -X DELETE -b "$jar" -H 'X-Spbieiu-Request: 1' "$api/session"
~~~

После входа ответ содержит профиль демонстрационного пользователя. Запрос проектов возвращает список. После выхода прежняя сессия становится недействительной.
