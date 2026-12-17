-- PostgreSQL: начальная схема объединённого модуля; только для пустой БД.

CREATE TABLE users (
	id SERIAL NOT NULL,
	email VARCHAR(200) NOT NULL,
	password_hash VARCHAR(250) NOT NULL,
	role VARCHAR(30) NOT NULL,
	full_name VARCHAR(200) NOT NULL,
	PRIMARY KEY (id),
	CONSTRAINT ck_user_role CHECK (role IN ('student','supervisor','moderator','admin'))
);

CREATE UNIQUE INDEX ix_users_email ON users (email);

CREATE TABLE skills (
	id SERIAL NOT NULL,
	name VARCHAR(100) NOT NULL,
	PRIMARY KEY (id),
	UNIQUE (name)
);

CREATE TABLE profiles (
	id SERIAL NOT NULL,
	user_id INTEGER NOT NULL,
	description TEXT NOT NULL,
	PRIMARY KEY (id),
	UNIQUE (user_id),
	FOREIGN KEY(user_id) REFERENCES users (id) ON DELETE CASCADE
);

CREATE TABLE user_skills (
	user_id INTEGER NOT NULL,
	skill_id INTEGER NOT NULL,
	PRIMARY KEY (user_id, skill_id),
	FOREIGN KEY(user_id) REFERENCES users (id) ON DELETE CASCADE,
	FOREIGN KEY(skill_id) REFERENCES skills (id) ON DELETE CASCADE
);

CREATE TABLE projects (
	id SERIAL NOT NULL,
	owner_id INTEGER NOT NULL,
	name VARCHAR(200) NOT NULL,
	description TEXT NOT NULL,
	PRIMARY KEY (id),
	FOREIGN KEY(owner_id) REFERENCES users (id)
);

CREATE INDEX ix_projects_owner ON projects (owner_id);

CREATE TABLE audit_events (
	id SERIAL NOT NULL,
	actor_id INTEGER NOT NULL,
	action VARCHAR(80) NOT NULL,
	target_id INTEGER NOT NULL,
	at TIMESTAMP WITH TIME ZONE NOT NULL,
	PRIMARY KEY (id),
	FOREIGN KEY(actor_id) REFERENCES users (id)
);

CREATE TABLE unified_identities (
	subject VARCHAR(100) NOT NULL,
	user_id INTEGER NOT NULL,
	PRIMARY KEY (subject),
	UNIQUE (user_id),
	FOREIGN KEY(user_id) REFERENCES users (id)
);

CREATE TABLE technical_tasks (
	id SERIAL NOT NULL,
	project_id INTEGER NOT NULL,
	author_id INTEGER NOT NULL,
	status VARCHAR(30) NOT NULL,
	current_version INTEGER NOT NULL,
	PRIMARY KEY (id),
	CONSTRAINT ck_task_status CHECK (status IN ('draft','review','revision','accepted','rejected')),
	CONSTRAINT ck_current_version CHECK (current_version > 0),
	FOREIGN KEY(project_id) REFERENCES projects (id),
	FOREIGN KEY(author_id) REFERENCES users (id)
);

CREATE INDEX ix_tasks_project ON technical_tasks (project_id);

CREATE TABLE task_versions (
	id SERIAL NOT NULL,
	task_id INTEGER NOT NULL,
	version INTEGER NOT NULL,
	title VARCHAR(200) NOT NULL,
	description TEXT NOT NULL,
	goals TEXT NOT NULL,
	requirements TEXT NOT NULL,
	tech_stack VARCHAR(300) NOT NULL,
	deadline VARCHAR(50) NOT NULL,
	expected_result TEXT NOT NULL,
	team_roles TEXT NOT NULL,
	PRIMARY KEY (id),
	CONSTRAINT uq_task_version UNIQUE (task_id, version),
	CONSTRAINT ck_version CHECK (version > 0),
	FOREIGN KEY(task_id) REFERENCES technical_tasks (id) ON DELETE CASCADE
);

CREATE INDEX ix_task_versions_task_id ON task_versions (task_id);

CREATE TABLE comments (
	id SERIAL NOT NULL,
	task_id INTEGER NOT NULL,
	author_id INTEGER NOT NULL,
	text TEXT NOT NULL,
	PRIMARY KEY (id),
	FOREIGN KEY(task_id) REFERENCES technical_tasks (id),
	FOREIGN KEY(author_id) REFERENCES users (id)
);

CREATE INDEX ix_comments_task ON comments (task_id);

CREATE TABLE attachments (
	id SERIAL NOT NULL,
	task_id INTEGER NOT NULL,
	filename VARCHAR(255) NOT NULL,
	stored_name VARCHAR(255) NOT NULL,
	content_type VARCHAR(120) NOT NULL,
	size INTEGER NOT NULL,
	PRIMARY KEY (id),
	CONSTRAINT ck_attachment_size CHECK (size > 0 AND size <= 2097152),
	CONSTRAINT uq_stored_name UNIQUE (stored_name),
	FOREIGN KEY(task_id) REFERENCES technical_tasks (id)
);

CREATE TABLE unified_idea_links (
	source_id SERIAL NOT NULL,
	task_id INTEGER NOT NULL,
	PRIMARY KEY (source_id),
	UNIQUE (task_id),
	FOREIGN KEY(task_id) REFERENCES technical_tasks (id)
);
