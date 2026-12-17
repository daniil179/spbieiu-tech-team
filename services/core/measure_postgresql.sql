-- Выполнять на отдельной учебной БД после наполнения данными.
SELECT version();
SELECT pg_database_size(current_database()) AS database_bytes;
SELECT relname, n_live_tup FROM pg_stat_user_tables ORDER BY relname;
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, name FROM projects WHERE owner_id = 1 ORDER BY id;
EXPLAIN (ANALYZE, BUFFERS)
SELECT version, title FROM task_versions WHERE task_id = 1 ORDER BY version;
