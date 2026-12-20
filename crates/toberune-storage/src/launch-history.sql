-- Launch history. Each successful launch adds an entry and the oldest entries
-- beyond the retention limit are removed. Deleting an item removes its entries.
CREATE TABLE launch_history (
    entry_id INTEGER PRIMARY KEY,
    item_rowid INTEGER NOT NULL REFERENCES items(item_rowid) ON DELETE CASCADE,
    launched_at INTEGER NOT NULL
);
CREATE INDEX launch_history_item ON launch_history(item_rowid, entry_id);

-- The retained entries per item, kept by the triggers below so the recent and
-- frequent orders read an index. last_launch is the newest entry_id: entry IDs
-- only grow, so the order stays correct if the system clock is changed.
ALTER TABLE items ADD COLUMN launch_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE items ADD COLUMN last_launch INTEGER;
CREATE INDEX items_recent ON items(last_launch DESC, position, id);
CREATE INDEX items_frequent ON items(launch_count DESC, last_launch DESC, position, id);

CREATE TRIGGER launch_history_insert AFTER INSERT ON launch_history BEGIN
    UPDATE items SET launch_count = launch_count + 1, last_launch = new.entry_id
    WHERE item_rowid = new.item_rowid;
END;
CREATE TRIGGER launch_history_delete AFTER DELETE ON launch_history BEGIN
    UPDATE items SET launch_count = launch_count - 1,
        last_launch = (SELECT MAX(entry_id) FROM launch_history WHERE item_rowid = old.item_rowid)
    WHERE item_rowid = old.item_rowid;
END;
PRAGMA user_version = 5;
