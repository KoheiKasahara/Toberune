"""Measure the release app on a disposable interactive Windows Actions runner."""
import argparse
import os
import sqlite3
import subprocess
import time
from pathlib import Path
from statistics import median

if os.name != "nt" or os.getenv("GITHUB_ACTIONS") != "true" or os.getenv("RUNNER_ENVIRONMENT") != "github-hosted":
    raise SystemExit("Requires a fresh GitHub-hosted Windows runner")

from mss import mss
from pywinauto import Desktop, keyboard
import win32clipboard
import win32gui
import win32process

parser = argparse.ArgumentParser()
parser.add_argument("--records", type=int, choices=[100, 100000], default=100000)
records = parser.parse_args().records
exe = Path("target/release/toberune.exe").resolve(strict=True)
db_dir = Path(os.environ["LOCALAPPDATA"]) / "jp.toberune.launcher"
db_dir.mkdir(exist_ok=True)
path = db_dir / "toberune.sqlite3"
schema = Path("crates/toberune-storage/src")
with sqlite3.connect(path) as db:
    if not db.execute("PRAGMA user_version").fetchone()[0]:
        for migration in ("schema.sql", "dock-pins.sql", "args-settings.sql"):
            db.executescript((schema / migration).read_text(encoding="utf-8"))
    if db.execute("SELECT COUNT(*) FROM items").fetchone()[0]:
        raise RuntimeError("Expected empty runner database")
    def fixture(index):
        n = f"{index:06}"
        name = "業務資料 " + n
        target = "https://example.invalid/projects/" + n
        memo = "設計仕様" if index % 23 == 0 else "議事録"
        tag, alias = f"分類{index % 40:02}", "索引" + n
        return (name, target, memo, f'["{tag}"]', f'["{alias}"]', index % 7 == 0,
                index, name, target, tag, "\x1f".join((name, target, memo, tag, alias)))
    db.executemany("""INSERT INTO items(name,target,kind,memo,tags,aliases,favorite,position,
                   name_key,target_key,tags_key,search_text) VALUES(?,?,'web',?,?,?,?,?,?,?,?,?)""",
                   (fixture(i) for i in range(records)))
db.close()

middle = f"{records // 2:06}"
cases = [("索引" + middle, 1, middle), ("業務資料", records, "000001"), ("仕様", (records + 22) // 23, "000023")]
def paste(window, term):
    if win32gui.GetForegroundWindow() != window.handle:
        raise RuntimeError("The benchmark window lost focus")
    win32clipboard.OpenClipboard()
    try:
        win32clipboard.EmptyClipboard()
        win32clipboard.SetClipboardText(term, win32clipboard.CF_UNICODETEXT)
    finally:
        win32clipboard.CloseClipboard()
    keyboard.send_keys("^a", pause=0)
    start = time.perf_counter()
    keyboard.send_keys("^v", pause=0)
    return start

def wait_text(window, name):
    # The same accessible name can occur on both a parent and its text node.
    end = time.monotonic() + 15
    while time.monotonic() < end:
        nodes = window.descendants(title=name)
        if not nodes and name.endswith(" 件"):
            nodes = window.descendants(title=name.removesuffix(" 件"))
        for node in reversed(nodes):
            rect = node.rectangle()
            if rect.width() > 0 and rect.height() > 0:
                return rect
        time.sleep(0.025)
    visible = [(node.element_info.control_type, node.window_text()) for node in window.descendants() if node.window_text()]
    raise RuntimeError(f"Accessible result missing: {name}, UI={visible[:65]}")

app = subprocess.Popen([exe])
try:
    window = Desktop(backend="uia").window(process=app.pid, title="Toberune")
    window.wait("visible", timeout=30)
    window.set_focus()
    field = window.child_window(title="リンクを検索", control_type="Edit")
    field.wait("ready", timeout=30)
    field.set_focus()
    owner = win32process.GetWindowThreadProcessId(window.handle)[1]
    if owner != app.pid:
        raise RuntimeError("Benchmark window belongs to a different process")
    count_rect = wait_text(window, f"{records} 件")
    first_rect = wait_text(window, "Web 業務資料 000000")
    second_rect = wait_text(window, "Web 業務資料 000001")
    def region(left, top, right, bottom):
        return dict(left=left, top=top, width=right-left, height=bottom-top)
    count_area = region(count_rect.left, count_rect.top, count_rect.right, count_rect.bottom)
    names_area = region(first_rect.left, first_rect.top, max(first_rect.right, second_rect.right), second_rect.bottom)
    with mss() as screen:
        def pixels():
            return screen.grab(count_area).rgb, screen.grab(names_area).rgb
        capture_ms = []
        for _ in range(21):
            start = time.perf_counter()
            pixels()
            capture_ms.append((time.perf_counter() - start) * 1000)
        print(f"Two-region screen capture medianMs={median(capture_ms):.2f}")
        expected = {}
        for term, count, name in cases:
            paste(window, term)
            wait_text(window, f"{count} 件")
            wait_text(window, "Web 業務資料 " + name)
            time.sleep(0.15)
            expected[term] = pixels()
        if len(set(expected.values())) != len(cases):
            raise RuntimeError("Rendered reference regions do not distinguish the results")
        samples = {term: [] for term, _, _ in cases}
        for iteration in range(24):
            for term, _, _ in cases:
                start = paste(window, term)
                while pixels() != expected[term]:
                    if time.perf_counter() - start > 5:
                        raise RuntimeError(f"Timed out waiting for painted result: {term}")
                elapsed = (time.perf_counter() - start) * 1000
                if iteration >= 3:
                    samples[term].append(elapsed)
        for term, values in samples.items():
            print(f"{term} medianMs={median(values):.2f} p95Ms={sorted(values)[19]:.2f}")
finally:
    app.terminate()
    app.wait(timeout=10)
