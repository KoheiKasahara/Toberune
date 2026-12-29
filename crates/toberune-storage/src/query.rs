use crate::{Item, ItemInput, ItemKind, ItemPage, ListQuery, Result, Scope, SortKey, Store};
use rusqlite::types::{Type, Value};
use rusqlite::{params_from_iter, Connection, OptionalExtension, Row};
use serde_json::from_str;
use std::cmp::{Ordering, Reverse};
use std::collections::BinaryHeap;
use toberune_core::fold;

pub(super) const COLUMNS: &str = "id, folder_id, name, target, kind, memo, tags, aliases, favorite, position, pinned, args, deleted_at";
/// The final tie-breakers of the usage and relevance orders.
const MANUAL: &str = "position ASC, id ASC";
/// Upper bound of offset + limit for single-pass Rust Top-K extraction.
const TOP_K_LIMIT: usize = 256;

fn decode_error(column: usize, error: serde_json::Error) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(column, Type::Text, Box::new(error))
}

pub(super) fn row_str<'a>(row: &'a Row<'_>, column: usize) -> rusqlite::Result<&'a str> {
    row.get_ref(column)?
        .as_str()
        .map_err(|e| rusqlite::Error::FromSqlConversionFailure(column, Type::Text, Box::new(e)))
}

fn decode_str_vec(row: &Row<'_>, column: usize) -> rusqlite::Result<Vec<String>> {
    let raw = row_str(row, column)?;
    if raw == "[]" {
        return Ok(Vec::new());
    }
    from_str(raw).map_err(|e| decode_error(column, e))
}

pub(super) fn read_item(row: &Row<'_>) -> rusqlite::Result<Item> {
    let kind_str = row_str(row, 4)?;
    let kind = ItemKind::from_str(kind_str).ok_or_else(|| {
        rusqlite::Error::FromSqlConversionFailure(
            4,
            Type::Text,
            Box::new(std::io::Error::new(std::io::ErrorKind::InvalidData, "invalid item kind")),
        )
    })?;
    Ok(Item {
        id: row.get(0)?,
        input: ItemInput {
            folder_id: row.get(1)?,
            name: row.get(2)?,
            target: row.get(3)?,
            kind,
            memo: row.get(5)?,
            tags: decode_str_vec(row, 6)?,
            aliases: decode_str_vec(row, 7)?,
            favorite: row.get(8)?,
            pinned: row.get(10)?,
            args: decode_str_vec(row, 11)?,
        },
        position: row.get(9)?,
        deleted_at: row.get(12)?,
    })
}

pub(super) fn item_by_id(conn: &Connection, id: &str) -> Result<Item> {
    let sql = format!("SELECT {COLUMNS} FROM items WHERE id = ?");
    conn.prepare_cached(&sql)?
        .query_row([id], read_item)
        .optional()?
        .ok_or(crate::StoreError::ItemNotFound)
}

fn items_by_rowids(conn: &Connection, rowids: &[i64]) -> Result<Vec<Item>> {
    if rowids.is_empty() {
        return Ok(Vec::new());
    }
    let sql = format!("SELECT {COLUMNS} FROM items WHERE item_rowid = ?");
    let mut stmt = conn.prepare_cached(&sql)?;
    let mut items = Vec::with_capacity(rowids.len());
    for &rowid in rowids {
        items.push(stmt.query_row([rowid], read_item)?);
    }
    Ok(items)
}

#[derive(Eq, PartialEq)]
struct RelevanceKey {
    rank: u8,
    favorite: Reverse<bool>,
    launch_count: Reverse<i64>,
    last_launch: Reverse<Option<i64>>,
    position: i64,
    id: String,
    rowid: i64,
}

impl Ord for RelevanceKey {
    fn cmp(&self, other: &Self) -> Ordering {
        (
            self.rank,
            self.favorite,
            self.launch_count,
            self.last_launch,
            self.position,
            &self.id,
        )
            .cmp(&(
                other.rank,
                other.favorite,
                other.launch_count,
                other.last_launch,
                other.position,
                &other.id,
            ))
    }
}

impl PartialOrd for RelevanceKey {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

#[derive(Eq, PartialEq)]
struct ManualKey {
    position: i64,
    id: String,
    rowid: i64,
}

impl Ord for ManualKey {
    fn cmp(&self, other: &Self) -> Ordering {
        (self.position, &self.id).cmp(&(other.position, &other.id))
    }
}

impl PartialOrd for ManualKey {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

fn relevance_rank(
    name_key: &str,
    aliases_key: &str,
    phrase: &str,
    phrase_has_us: bool,
    terms: &[&str],
) -> u8 {
    if name_key == phrase {
        return 0;
    }
    let alias_prefix = if aliases_key.is_empty() {
        false
    } else if !phrase_has_us {
        aliases_key.split('\u{1f}').any(|alias| alias.starts_with(phrase))
    } else {
        let mut hay = String::with_capacity(1 + aliases_key.len());
        hay.push('\u{1f}');
        hay.push_str(aliases_key);
        let mut needle = String::with_capacity(1 + phrase.len());
        needle.push('\u{1f}');
        needle.push_str(phrase);
        hay.contains(&needle)
    };
    if name_key.starts_with(phrase) || alias_prefix {
        return 1;
    }
    if name_key.contains(phrase) || aliases_key.contains(phrase) {
        return 2;
    }
    let all_terms = terms.iter().all(|term| {
        if !term.contains('\u{1f}') {
            name_key.contains(term) || aliases_key.contains(term)
        } else {
            let mut combined = String::with_capacity(name_key.len() + 1 + aliases_key.len());
            combined.push_str(name_key);
            combined.push('\u{1f}');
            combined.push_str(aliases_key);
            combined.contains(term)
        }
    });
    if all_terms { 3 } else { 4 }
}

impl Store {
    pub fn get_item(&self, id: &str) -> Result<Item> {
        item_by_id(&self.conn, id)
    }

    /// Count and page use a single SQLite read snapshot even with another writer.
    pub fn list(&self, query: &ListQuery) -> Result<ItemPage> {
        let mut base_predicates = Vec::new();
        let mut base_values: Vec<Value> = Vec::new();
        if let Some(ws) = &query.workspace_id {
            base_predicates.push("workspace_id = ?");
            base_values.push(ws.clone().into());
        }
        match query.scope {
            Scope::Trash => base_predicates.push("deleted_at IS NOT NULL"),
            _ => {
                base_predicates.push("deleted_at IS NULL");
                match query.scope {
                    Scope::All => {}
                    Scope::Folder => {
                        base_predicates.push("folder_id IS ?");
                        base_values.push(query.folder_id.clone().into());
                    }
                    Scope::Favorites => base_predicates.push("favorite = 1"),
                    Scope::Pinned => base_predicates.push("pinned = 1"),
                    // Each condition leads the index of the view's order.
                    Scope::Recent => base_predicates.push("last_launch IS NOT NULL"),
                    Scope::Frequent => base_predicates.push("launch_count > 0"),
                    Scope::Trash => unreachable!(),
                }
            }
        }
        if let Some(tag) = &query.tag {
            base_predicates.push("instr(char(31) || items.tags_key || char(31), char(31) || ? || char(31)) > 0");
            base_values.push(fold(tag).into());
        }
        if let Some(target) = &query.exact_target {
            base_predicates.push("items.target = ?");
            base_values.push(target.clone().into());
        }
        if let Some(kind) = query.kind {
            base_predicates.push("kind = ?");
            base_values.push(kind.as_str().to_owned().into());
        }

        let normalized = fold(&query.text);
        let mut short_terms: Vec<&str> = Vec::new();
        let mut indexed_terms = Vec::new();
        for term in normalized.split_whitespace() {
            if term.chars().count() < 3 || term.contains('\0') {
                short_terms.push(term);
            } else {
                // FTS operators, punctuation and quote characters are literal user text.
                indexed_terms.push(format!("\"{}\"", term.replace('"', "\"\"")));
            }
        }

        // The recent and frequent views always use their own order.
        let sort = match query.scope {
            Scope::Recent => SortKey::Recent,
            Scope::Frequent => SortKey::Frequent,
            _ => query.sort,
        };
        let want = (query.offset as usize).saturating_add(query.limit as usize);
        let tx = self.conn.unchecked_transaction()?;

        // Single-pass Rust scan for short-term-only queries (e.g. 2-char Japanese)
        // in Manual or Relevance order: avoids scanning the table twice and uses
        // byte-level substring search instead of SQLite's UTF-8 character-counting instr().
        if indexed_terms.is_empty() && !short_terms.is_empty() && want <= TOP_K_LIMIT {
            if sort == SortKey::Relevance {
                let page = list_relevance_single_pass(
                    &tx,
                    "items",
                    &base_predicates,
                    &base_values,
                    &short_terms,
                    &normalized,
                    query.offset as usize,
                    query.limit as usize,
                )?;
                tx.commit()?;
                return Ok(page);
            }
            if sort == SortKey::Manual && !query.descending {
                let page = list_manual_short_single_pass(
                    &tx,
                    &base_predicates,
                    &base_values,
                    &short_terms,
                    query.offset as usize,
                    query.limit as usize,
                )?;
                tx.commit()?;
                return Ok(page);
            }
        }

        // When only FTS terms are active on all non-trashed items and the trash is empty,
        // FTS rowids match active items 1:1, so we can count directly on item_search.
        let pure_all_active_fts = !indexed_terms.is_empty()
            && short_terms.is_empty()
            && query.workspace_id.is_none()
            && query.scope == Scope::All
            && query.kind.is_none() && query.tag.is_none() && query.exact_target.is_none();
        let fts_only_count = pure_all_active_fts
            && !tx
                .prepare_cached("SELECT EXISTS(SELECT 1 FROM items WHERE deleted_at IS NOT NULL)")?
                .query_row([], |row| row.get::<_, bool>(0))?;

        let mut predicates = base_predicates;
        let mut values = base_values;
        for &term in &short_terms {
            predicates.push("instr(items.search_text, ?) > 0");
            values.push(term.to_owned().into());
        }

        let mut page_source = "items";
        let fts_match = if !indexed_terms.is_empty() {
            page_source = "item_search JOIN items ON items.item_rowid = item_search.rowid";
            let expr = indexed_terms.join(" AND ");
            predicates.push("item_search MATCH ?");
            values.push(expr.clone().into());
            Some(expr)
        } else {
            None
        };

        let mut filter = if predicates.is_empty() {
            String::new()
        } else {
            format!(" WHERE {}", predicates.join(" AND "))
        };

        // Single-pass Relevance Top-K when searching with FTS terms and a small window.
        if sort == SortKey::Relevance && !normalized.is_empty() && want > 0 && want <= TOP_K_LIMIT {
            if fts_only_count {
                let expr = fts_match.as_deref().unwrap();
                let total: u64 = tx
                    .prepare_cached("SELECT COUNT(*) FROM item_search WHERE item_search MATCH ?")?
                    .query_row([expr], |row| row.get(0))?;
                if u64::from(query.offset) >= total {
                    tx.commit()?;
                    return Ok(ItemPage { items: Vec::new(), total });
                }
                if total > u64::from(query.limit) {
                    let registered: u64 = tx
                        .prepare_cached("SELECT COUNT(*) FROM items WHERE deleted_at IS NULL")?
                        .query_row([], |row| row.get(0))?;
                    if total == registered {
                        let items = list_relevance_full_match_early_exit(
                            &tx,
                            &normalized,
                            query.offset as usize,
                            query.limit as usize,
                        )?;
                        tx.commit()?;
                        return Ok(ItemPage { items, total });
                    }
                }
                let mut page = list_relevance_single_pass(
                    &tx,
                    page_source,
                    &predicates,
                    &values,
                    &[],
                    &normalized,
                    query.offset as usize,
                    query.limit as usize,
                )?;
                page.total = total;
                tx.commit()?;
                return Ok(page);
            } else if !indexed_terms.is_empty() {
                let page = list_relevance_single_pass(
                    &tx,
                    page_source,
                    &predicates,
                    &values,
                    &[],
                    &normalized,
                    query.offset as usize,
                    query.limit as usize,
                )?;
                tx.commit()?;
                return Ok(page);
            }
        }

        let total: u64 = if fts_only_count {
            tx.prepare_cached("SELECT COUNT(*) FROM item_search WHERE item_search MATCH ?")?
                .query_row([fts_match.as_deref().unwrap()], |row| row.get(0))?
        } else {
            let count_sql = format!("SELECT COUNT(*) FROM {page_source}{filter}");
            tx.prepare_cached(&count_sql)?
                .query_row(params_from_iter(&values), |row| row.get(0))?
        };

        let mut items = Vec::new();
        if query.limit > 0 && u64::from(query.offset) < total {
            // If every active item matched the FTS query, the ordered items index already
            // describes the result. Avoid joining and sorting every posting for a page.
            if fts_only_count && total > u64::from(query.limit) {
                let registered: u64 = tx
                    .prepare_cached("SELECT COUNT(*) FROM items WHERE deleted_at IS NULL")?
                    .query_row([], |row| row.get(0))?;
                if total == registered {
                    page_source = "items";
                    filter = " WHERE deleted_at IS NULL".to_owned();
                    values.clear();
                }
            }
            let order = match sort {
                SortKey::Relevance => relevance_order(&normalized, &mut values),
                // Items never launched have no last launch and follow in manual order.
                SortKey::Recent => format!("last_launch DESC, {MANUAL}"),
                SortKey::Frequent => format!("launch_count DESC, last_launch DESC, {MANUAL}"),
                column => {
                    let sort_column = match column {
                        SortKey::Name => "name_key",
                        SortKey::Kind => "kind",
                        SortKey::Target => "target_key",
                        SortKey::Tags => "tags_key",
                        _ => "position",
                    };
                    let direction = if query.descending { "DESC" } else { "ASC" };
                    format!("{sort_column} {direction}, id {direction}")
                }
            };
            let sql = format!("SELECT {COLUMNS} FROM {page_source}{filter} ORDER BY {order} LIMIT ? OFFSET ?");
            values.push(i64::from(query.limit).into());
            values.push(i64::from(query.offset).into());
            items = tx.prepare_cached(&sql)?
                .query_map(params_from_iter(&values), read_item)?
                .collect::<rusqlite::Result<_>>()?;
        }
        tx.commit()?;
        Ok(ItemPage { items, total })
    }
}

/// When every active item matches an FTS query, probe exact-name (rank 0) via
/// `items_name` and then walk `items_active_relevance` in exact tie-break order.
/// Because rows arrive pre-sorted within each rank, scanning stops immediately
/// once enough rank-1 rows fill the requested window.
fn list_relevance_full_match_early_exit(
    conn: &Connection,
    normalized: &str,
    offset: usize,
    limit: usize,
) -> Result<Vec<Item>> {
    let want = offset.saturating_add(limit);
    if want == 0 {
        return Ok(Vec::new());
    }
    let terms: Vec<&str> = normalized.split_whitespace().collect();
    let phrase = terms.join(" ");
    let phrase_has_us = phrase.contains('\u{1f}');

    // Rank 0 (exact name_key match) via items_name index in O(log N).
    let mut rank0: Vec<i64> = {
        let mut stmt = conn.prepare_cached(
            "SELECT item_rowid FROM items WHERE deleted_at IS NULL AND name_key = ?1 \
             ORDER BY favorite DESC, launch_count DESC, last_launch DESC, position ASC, id ASC LIMIT ?2",
        )?;
        let ids = stmt
            .query_map(rusqlite::params![phrase, want as i64], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        ids
    };
    if rank0.len() >= want {
        return items_by_rowids(conn, &rank0[offset..want.min(rank0.len())]);
    }

    let need = want - rank0.len();
    let mut buckets: [Vec<i64>; 4] = [
        Vec::with_capacity(need),
        Vec::with_capacity(need),
        Vec::with_capacity(need),
        Vec::with_capacity(need),
    ];
    let mut stmt = conn.prepare_cached(
        "SELECT item_rowid, name_key, aliases_key FROM items WHERE deleted_at IS NULL \
         ORDER BY favorite DESC, launch_count DESC, last_launch DESC, position ASC, id ASC",
    )?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let name_key = row_str(row, 1)?;
        let aliases_key = row_str(row, 2)?;
        let rank = relevance_rank(name_key, aliases_key, &phrase, phrase_has_us, &terms);
        if rank == 0 {
            continue;
        }
        let bucket = &mut buckets[(rank - 1) as usize];
        if bucket.len() < need {
            bucket.push(row.get(0)?);
            if rank == 1 && bucket.len() == need {
                break;
            }
        }
    }
    drop(rows);

    for bucket in buckets {
        for rowid in bucket {
            rank0.push(rowid);
            if rank0.len() == want {
                break;
            }
        }
        if rank0.len() == want {
            break;
        }
    }
    let slice = if offset < rank0.len() {
        &rank0[offset..want.min(rank0.len())]
    } else {
        &[]
    };
    items_by_rowids(conn, slice)
}

#[allow(clippy::too_many_arguments)]
fn list_relevance_single_pass(
    conn: &Connection,
    source: &str,
    predicates: &[&str],
    values: &[Value],
    short_terms: &[&str],
    normalized: &str,
    offset: usize,
    limit: usize,
) -> Result<ItemPage> {
    let want = offset.saturating_add(limit);
    let terms: Vec<&str> = normalized.split_whitespace().collect();
    let phrase = terms.join(" ");
    let phrase_has_us = phrase.contains('\u{1f}');
    let filter = if predicates.is_empty() {
        String::new()
    } else {
        format!(" WHERE {}", predicates.join(" AND "))
    };
    let select_cols = if short_terms.is_empty() {
        "items.item_rowid, items.name_key, items.aliases_key, items.favorite, items.launch_count, items.last_launch, items.position, items.id"
    } else {
        "items.item_rowid, items.name_key, items.aliases_key, items.favorite, items.launch_count, items.last_launch, items.position, items.id, items.search_text"
    };
    let sql = format!("SELECT {select_cols} FROM {source}{filter}");
    let mut stmt = conn.prepare_cached(&sql)?;
    let mut rows = stmt.query(params_from_iter(values))?;

    let mut total: u64 = 0;
    let mut heap: BinaryHeap<RelevanceKey> = BinaryHeap::with_capacity(want.saturating_add(1));
    let check_short = !short_terms.is_empty();

    while let Some(row) = rows.next()? {
        if check_short {
            let hay = row_str(row, 8)?;
            if !short_terms.iter().all(|term| hay.contains(term)) {
                continue;
            }
        }
        total += 1;
        if want == 0 {
            continue;
        }
        let name_key = row_str(row, 1)?;
        let aliases_key = row_str(row, 2)?;
        let rank = relevance_rank(name_key, aliases_key, &phrase, phrase_has_us, &terms);
        let favorite = Reverse(row.get::<_, bool>(3)?);
        let launch_count = Reverse(row.get::<_, i64>(4)?);
        let last_launch = Reverse(row.get::<_, Option<i64>>(5)?);
        let position: i64 = row.get(6)?;

        if heap.len() == want {
            if let Some(worst) = heap.peek() {
                let cmp = (rank, favorite, launch_count, last_launch, position).cmp(&(
                    worst.rank,
                    worst.favorite,
                    worst.launch_count,
                    worst.last_launch,
                    worst.position,
                ));
                if cmp == Ordering::Greater {
                    continue;
                }
                if cmp == Ordering::Equal && row_str(row, 7)? >= worst.id.as_str() {
                    continue;
                }
            }
            heap.pop();
        }
        heap.push(RelevanceKey {
            rank,
            favorite,
            launch_count,
            last_launch,
            position,
            id: row.get(7)?,
            rowid: row.get(0)?,
        });
    }
    drop(rows);

    let sorted = heap.into_sorted_vec();
    let rowids: Vec<i64> = sorted
        .into_iter()
        .skip(offset)
        .take(limit)
        .map(|entry| entry.rowid)
        .collect();
    let items = items_by_rowids(conn, &rowids)?;
    Ok(ItemPage { items, total })
}

fn list_manual_short_single_pass(
    conn: &Connection,
    predicates: &[&str],
    values: &[Value],
    short_terms: &[&str],
    offset: usize,
    limit: usize,
) -> Result<ItemPage> {
    let want = offset.saturating_add(limit);
    let filter = if predicates.is_empty() {
        String::new()
    } else {
        format!(" WHERE {}", predicates.join(" AND "))
    };
    let sql = format!("SELECT items.item_rowid, items.position, items.id, items.search_text FROM items{filter}");
    let mut stmt = conn.prepare_cached(&sql)?;
    let mut rows = stmt.query(params_from_iter(values))?;

    let mut total: u64 = 0;
    let mut heap: BinaryHeap<ManualKey> = BinaryHeap::with_capacity(want.saturating_add(1));

    while let Some(row) = rows.next()? {
        let hay = row_str(row, 3)?;
        if !short_terms.iter().all(|term| hay.contains(term)) {
            continue;
        }
        total += 1;
        if want == 0 {
            continue;
        }
        let position: i64 = row.get(1)?;
        if heap.len() == want {
            if let Some(worst) = heap.peek() {
                if position > worst.position {
                    continue;
                }
                if position == worst.position && row_str(row, 2)? >= worst.id.as_str() {
                    continue;
                }
            }
            heap.pop();
        }
        heap.push(ManualKey {
            position,
            id: row.get(2)?,
            rowid: row.get(0)?,
        });
    }
    drop(rows);

    let sorted = heap.into_sorted_vec();
    let rowids: Vec<i64> = sorted
        .into_iter()
        .skip(offset)
        .take(limit)
        .map(|entry| entry.rowid)
        .collect();
    let items = items_by_rowids(conn, &rowids)?;
    Ok(ItemPage { items, total })
}

/// Name and alias matches come first: exact name, then a name or alias that
/// starts with the phrase, then one that contains it, then one containing every
/// term. Favorites, the launch count, the latest launch and the manual order
/// break ties.
fn relevance_order(normalized: &str, values: &mut Vec<Value>) -> String {
    let ties = format!("favorite DESC, launch_count DESC, last_launch DESC, {MANUAL}");
    let terms: Vec<&str> = normalized.split_whitespace().collect();
    if terms.is_empty() {
        return ties;
    }
    let phrase = terms.join(" ");
    // Six placeholders below take the whole phrase, then one per term.
    values.extend(std::iter::repeat_n(Value::from(phrase), 6));
    values.extend(terms.iter().map(|term| Value::from((*term).to_owned())));
    let every_term = vec!["instr(name_key || char(31) || aliases_key, ?) > 0"; terms.len()].join(" AND ");
    format!(
        "CASE WHEN name_key = ? THEN 0 \
         WHEN substr(name_key, 1, length(?)) = ? OR instr(char(31) || aliases_key, char(31) || ?) > 0 THEN 1 \
         WHEN instr(name_key, ?) > 0 OR instr(aliases_key, ?) > 0 THEN 2 \
         WHEN {every_term} THEN 3 ELSE 4 END, {ties}"
    )
}
