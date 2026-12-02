CREATE TABLE folders (
    id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
    parent_id TEXT REFERENCES folders(id) ON DELETE RESTRICT,
    name TEXT NOT NULL,
    position INTEGER NOT NULL
);
CREATE INDEX folders_parent ON folders(parent_id, position, id);

CREATE TABLE items (
    item_rowid INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE DEFAULT (lower(hex(randomblob(16)))),
    folder_id TEXT REFERENCES folders(id) ON DELETE RESTRICT,
    name TEXT NOT NULL,
    target TEXT NOT NULL,
    kind TEXT NOT NULL,
    memo TEXT NOT NULL,
    tags TEXT NOT NULL,
    aliases TEXT NOT NULL,
    favorite INTEGER NOT NULL CHECK (favorite IN (0, 1)),
    position INTEGER NOT NULL,
    name_key TEXT NOT NULL,
    target_key TEXT NOT NULL,
    tags_key TEXT NOT NULL,
    search_text TEXT NOT NULL
);
CREATE INDEX items_manual ON items(position, id);
CREATE INDEX items_folder ON items(folder_id, position, id);
CREATE INDEX items_name ON items(name_key, id);
CREATE INDEX items_target ON items(target_key, id);
CREATE INDEX items_tags ON items(tags_key, id);
CREATE INDEX items_kind ON items(kind, position, id);
CREATE INDEX items_favorites ON items(position, id) WHERE favorite = 1;

-- Short (one or two character) terms are handled separately using instr().
CREATE VIRTUAL TABLE item_search USING fts5(
    search_text, content = 'items', content_rowid = 'rowid', tokenize = 'trigram'
);
CREATE TRIGGER items_search_insert AFTER INSERT ON items BEGIN
    INSERT INTO item_search(rowid, search_text) VALUES (new.rowid, new.search_text);
END;
CREATE TRIGGER items_search_delete AFTER DELETE ON items BEGIN
    INSERT INTO item_search(item_search, rowid, search_text)
        VALUES ('delete', old.rowid, old.search_text);
END;
CREATE TRIGGER items_search_update AFTER UPDATE OF search_text ON items
WHEN old.search_text <> new.search_text BEGIN
    INSERT INTO item_search(item_search, rowid, search_text)
        VALUES ('delete', old.rowid, old.search_text);
    INSERT INTO item_search(rowid, search_text) VALUES (new.rowid, new.search_text);
END;
PRAGMA user_version = 1;
