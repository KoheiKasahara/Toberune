-- Partial indexes for active (non-trashed) items so default list, relevance,
-- and history views avoid scanning soft-deleted predicates in the main table.
CREATE INDEX IF NOT EXISTS items_active_manual
    ON items(position, id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS items_active_relevance
    ON items(favorite DESC, launch_count DESC, last_launch DESC, position ASC, id ASC)
    WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS items_active_favorites
    ON items(position, id) WHERE deleted_at IS NULL AND favorite = 1;
CREATE INDEX IF NOT EXISTS items_active_pinned
    ON items(position, id) WHERE deleted_at IS NULL AND pinned = 1;
CREATE INDEX IF NOT EXISTS items_active_recent
    ON items(last_launch DESC, position, id) WHERE deleted_at IS NULL AND last_launch IS NOT NULL;
CREATE INDEX IF NOT EXISTS items_active_frequent
    ON items(launch_count DESC, last_launch DESC, position, id) WHERE deleted_at IS NULL AND launch_count > 0;
PRAGMA user_version = 7;
