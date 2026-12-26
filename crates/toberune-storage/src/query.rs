use crate::{Item, ItemInput, ItemPage, ListQuery, Result, Scope, SortKey, Store};
use rusqlite::types::{Type, Value};
use rusqlite::{params_from_iter, Connection, OptionalExtension, Row};
use serde_json::from_str;
use toberune_core::fold;

pub(super) const COLUMNS: &str = "id, folder_id, name, target, kind, memo, tags, aliases, favorite, position, pinned, args, deleted_at";
/// The final tie-breakers of the usage and relevance orders.
const MANUAL: &str = "position ASC, id ASC";

fn decode_error(column: usize, error: serde_json::Error) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(column, Type::Text, Box::new(error))
}

pub(super) fn read_item(row: &Row<'_>) -> rusqlite::Result<Item> {
    let kind = serde_json::Value::String(row.get(4)?);
    Ok(Item {
        id: row.get(0)?,
        input: ItemInput {
            folder_id: row.get(1)?,
            name: row.get(2)?,
            target: row.get(3)?,
            kind: serde_json::from_value(kind).map_err(|e| decode_error(4, e))?,
            memo: row.get(5)?,
            tags: from_str(&row.get::<_, String>(6)?).map_err(|e| decode_error(6, e))?,
            aliases: from_str(&row.get::<_, String>(7)?).map_err(|e| decode_error(7, e))?,
            favorite: row.get(8)?,
            pinned: row.get(10)?,
            args: from_str(&row.get::<_, String>(11)?).map_err(|e| decode_error(11, e))?,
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

impl Store {
    pub fn get_item(&self, id: &str) -> Result<Item> {
        item_by_id(&self.conn, id)
    }

    /// Count and page use a single SQLite read snapshot even with another writer.
    pub fn list(&self, query: &ListQuery) -> Result<ItemPage> {
        let mut predicates = Vec::new();
        let mut values: Vec<Value> = Vec::new();
        if let Some(ws) = &query.workspace_id {
            predicates.push("workspace_id = ?");
            values.push(ws.clone().into());
        }
        match query.scope {
            Scope::Trash => predicates.push("deleted_at IS NOT NULL"),
            _ => {
                predicates.push("deleted_at IS NULL");
                match query.scope {
                    Scope::All => {}
                    Scope::Folder => {
                        predicates.push("folder_id IS ?");
                        values.push(query.folder_id.clone().into());
                    }
                    Scope::Favorites => predicates.push("favorite = 1"),
                    Scope::Pinned => predicates.push("pinned = 1"),
                    // Each condition leads the index of the view's order.
                    Scope::Recent => predicates.push("last_launch IS NOT NULL"),
                    Scope::Frequent => predicates.push("launch_count > 0"),
                    Scope::Trash => unreachable!(),
                }
            }
        }
        if let Some(kind) = query.kind {
            predicates.push("kind = ?");
            values.push(kind.as_str().to_owned().into());
        }

        let normalized = fold(&query.text);
        let mut indexed_terms = Vec::new();
        for term in normalized.split_whitespace() {
            if term.chars().count() < 3 || term.contains('\0') {
                predicates.push("instr(items.search_text, ?) > 0");
                values.push(term.to_owned().into());
            } else {
                // FTS operators, punctuation and quote characters are literal user text.
                indexed_terms.push(format!("\"{}\"", term.replace('"', "\"\"")));
            }
        }
        let mut count_source = "items";
        let mut page_source = "items";
        if !indexed_terms.is_empty() {
            page_source = "item_search JOIN items ON items.item_rowid = item_search.rowid";
            count_source = page_source;
            predicates.push("item_search MATCH ?");
            values.push(indexed_terms.join(" AND ").into());
        }
        let mut filter = if predicates.is_empty() {
            String::new()
        } else {
            format!(" WHERE {}", predicates.join(" AND "))
        };
        let tx = self.conn.unchecked_transaction()?;
        let count_sql = format!("SELECT COUNT(*) FROM {count_source}{filter}");
        let total: u64 = tx.prepare_cached(&count_sql)?
            .query_row(params_from_iter(&values), |row| row.get(0))?;
        let mut items = Vec::new();
        if query.limit > 0 && u64::from(query.offset) < total {
            // If every item matched the FTS query, the ordered items index already
            // describes the result. Avoid joining and sorting every posting for a page.
            if count_source == "item_search" && total > u64::from(query.limit) {
                let registered: u64 = tx.query_row("SELECT COUNT(*) FROM items", [], |row| row.get(0))?;
                if total == registered {
                    page_source = "items";
                    filter.clear();
                    values.clear();
                }
            }
            // The recent and frequent views always use their own order.
            let sort = match query.scope {
                Scope::Recent => SortKey::Recent,
                Scope::Frequent => SortKey::Frequent,
                _ => query.sort,
            };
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
