//! cargo run --release -p toberune-storage --example performance
use rusqlite::Connection;
use std::{env, error::Error, hint::black_box, process::Command, time::Instant};
use toberune_storage::{ItemInput, ItemKind, ListQuery, SortKey, Store};

const SIZES: [usize; 5] = [0, 100, 1_000, 10_000, 100_000];
const SAMPLES: usize = 21;

fn fixture(index: usize) -> ItemInput {
    ItemInput {
        name: format!("業務資料 {index:06}"),
        target: format!("https://example.invalid/projects/{index:06}"),
        kind: ItemKind::Web,
        folder_id: None,
        memo: if index % 23 == 0 { "設計仕様" } else { "議事録" }.into(),
        tags: vec![format!("分類{:02}", index % 40)],
        aliases: vec![format!("索引{index:06}")],
        favorite: index % 7 == 0,
        pinned: false,
        args: Vec::new(),
    }
}

fn measure(
    db: &Store,
    count: usize,
    operation: &str,
    query: ListQuery,
    db_bytes: u64,
) -> Result<(), Box<dyn Error>> {
    for _ in 0..3 {
        black_box(db.list(&query)?);
    }
    let mut samples = Vec::with_capacity(SAMPLES);
    let mut hits = 0;
    for _ in 0..SAMPLES {
        let start = Instant::now();
        let page = black_box(db.list(black_box(&query))?);
        samples.push(start.elapsed().as_secs_f64() * 1_000.0);
        hits = page.total;
    }
    samples.sort_by(f64::total_cmp);
    let p95 = (SAMPLES * 95).div_ceil(100) - 1;
    println!(
        "{count},{operation},{hits},{db_bytes},{:.3},{:.3},{:.3},{:.3}",
        samples[0], samples[SAMPLES / 2], samples[p95], samples[SAMPLES - 1],
    );
    Ok(())
}

fn main() -> Result<(), Box<dyn Error>> {
    let rustc = Command::new("rustc").arg("--version").output()?;
    let cpu = env::var("PROCESSOR_IDENTIFIER").ok().or_else(|| {
        let info = std::fs::read_to_string("/proc/cpuinfo").ok()?;
        info.lines().find(|line| line.starts_with("model name"))?
            .split_once(':').map(|(_, name)| name.trim().to_owned())
    }).unwrap_or_else(|| "unknown".to_string());
    println!(
        "# Toberune {} | {}-{} | {} | {} | SQLite {} | {} | three warmups, {SAMPLES} samples, 100-row pages (relevance: 7 rows)",
        env!("CARGO_PKG_VERSION"), env::consts::OS, env::consts::ARCH, cpu,
        String::from_utf8_lossy(&rustc.stdout).trim(), rusqlite::version(),
        if cfg!(debug_assertions) { "debug" } else { "release" },
    );
    println!("records,operation,hits,db_bytes,min_ms,median_ms,p95_ms,max_ms");
    for count in SIZES {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("measurement.sqlite3");
        let mut db = Store::open(&path)?;
        for start in (0..count).step_by(1_000) {
            let chunk = (start..count.min(start + 1_000)).map(fixture).collect::<Vec<_>>();
            db.create_items(&chunk)?;
        }
        let conn = Connection::open(&path)?;
        let db_bytes = conn.query_row(
            "SELECT page_count * page_size FROM pragma_page_count(), pragma_page_size()",
            [], |r| r.get(0),
        )?;
        drop(conn);
        let last_page = ListQuery {
            offset: count.saturating_sub(100) as u32, ..Default::default()
        };
        measure(&db, count, "first_page", ListQuery::default(), db_bytes)?;
        measure(&db, count, "last_page", last_page, db_bytes)?;
        for (label, term) in [
            ("substring_selective", format!("索引{:06}", count / 2)),
            ("substring_common", "業務資料".to_string()),
            ("two_char_japanese", "仕様".to_string()),
        ] {
            let query = ListQuery { text: term, ..Default::default() };
            measure(&db, count, label, query, db_bytes)?;
        }
        // Quick search ranks every match and shows seven candidates per page.
        for (label, term) in [
            ("relevance_selective", format!("索引{:06}", count / 2)),
            ("relevance_common", "業務資料".to_string()),
            ("relevance_two_char", "仕様".to_string()),
            ("relevance_empty", String::new()),
        ] {
            let query = ListQuery { text: term, sort: SortKey::Relevance, limit: 7, ..Default::default() };
            measure(&db, count, label, query, db_bytes)?;
        }
    }
    Ok(())
}
