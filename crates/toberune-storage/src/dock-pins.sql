ALTER TABLE items ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1));
CREATE INDEX items_pinned ON items(position, id) WHERE pinned = 1;
PRAGMA user_version = 2;
