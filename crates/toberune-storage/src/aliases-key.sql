-- Search keys are recomputed in Rust after this step: kana now folds to katakana.
ALTER TABLE items ADD COLUMN aliases_key TEXT NOT NULL DEFAULT '';
PRAGMA user_version = 4;
