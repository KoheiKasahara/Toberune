ALTER TABLE folders ADD COLUMN workspace_id TEXT NOT NULL DEFAULT 'default';
ALTER TABLE items ADD COLUMN workspace_id TEXT NOT NULL DEFAULT 'default';
ALTER TABLE items ADD COLUMN deleted_at INTEGER;

CREATE INDEX folders_workspace ON folders(workspace_id, parent_id, position, id);
CREATE INDEX items_workspace_active ON items(workspace_id, position, id) WHERE deleted_at IS NULL;
CREATE INDEX items_trash ON items(workspace_id, deleted_at DESC, id) WHERE deleted_at IS NOT NULL;

CREATE TABLE workspaces (
    id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
    name TEXT NOT NULL,
    position INTEGER NOT NULL
);
INSERT OR IGNORE INTO workspaces(id, name, position) VALUES ('default', '個人ワークスペース', 0);

CREATE TABLE smart_folders (
    id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
    workspace_id TEXT NOT NULL DEFAULT 'default' REFERENCES workspaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    criteria TEXT NOT NULL,
    position INTEGER NOT NULL
);
CREATE INDEX smart_folders_ws ON smart_folders(workspace_id, position, id);

CREATE TABLE launch_groups (
    id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
    workspace_id TEXT NOT NULL DEFAULT 'default' REFERENCES workspaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    entries TEXT NOT NULL,
    position INTEGER NOT NULL
);
CREATE INDEX launch_groups_ws ON launch_groups(workspace_id, position, id);

PRAGMA user_version = 6;
