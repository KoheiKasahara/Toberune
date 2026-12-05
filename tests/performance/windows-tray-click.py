"""Time real notification-area clicks on the hosted desktop with the 100-item fixture."""
import argparse
import os
import subprocess
import time
from pathlib import Path

if os.name != "nt" or os.getenv("GITHUB_ACTIONS") != "true" or os.getenv("RUNNER_ENVIRONMENT") != "github-hosted":
    raise SystemExit("Requires the interactive hosted Windows runner")

from pywinauto import Desktop, mouse
from pywinauto.uia_defines import IUIA
import win32api
import win32con
import win32gui
import win32process

parser = argparse.ArgumentParser()
parser.add_argument("--exe", type=Path, default=Path("target/release/toberune.exe"))
exe = parser.parse_args().exe.resolve(strict=True)
uia = IUIA()
first_row = uia.build_condition(title="Web 業務資料 000000")
desktop = Desktop(backend="uia")


def tray_button():
    taskbar = desktop.window(class_name="Shell_TrayWnd")

    def buttons(parent):
        return [item for item in parent.descendants(control_type="Button") if item.is_visible()]

    visible = buttons(taskbar)
    for item in visible:
        if "toberune" in item.window_text().lower():
            return item

    def overflow_icon():
        for name in ["NotifyIconOverflowWindow", "TopLevelWindowForOverflowXamlIsland"]:
            window = desktop.window(class_name=name)
            if window.exists(timeout=0.2) and window.is_visible():
                for item in buttons(window):
                    if "toberune" in item.window_text().lower():
                        return item
        return None
    icon = overflow_icon()
    if icon:
        return icon
    toggle = next((item for item in visible if "hidden icons" in item.window_text().lower()), None)
    if toggle:
        toggle.click_input()
    time.sleep(0.3)
    icon = overflow_icon()
    if icon:
        return icon
    raise RuntimeError("Tray icon unavailable. Taskbar buttons: " + repr([item.window_text() for item in visible]))


app = subprocess.Popen([exe])
try:
    main = desktop.window(title="Toberune", process=app.pid)
    main.child_window(title="Web 業務資料 000000").wait("visible", timeout=35)
    for delay in [4, 36]:
        # Start away from the icon so each sample includes a fresh pointer entry.
        away = main.rectangle().mid_point()
        mouse.move(coords=(away.x, away.y))
        handle = main.handle
        win32gui.PostMessage(handle, 0x0010, 0, 0)
        time.sleep(delay)
        if win32gui.IsWindowVisible(handle):
            raise RuntimeError("Main window stayed visible")
        icon = tray_button()
        point = icon.rectangle().mid_point()
        mouse.move(coords=(point.x, point.y))
        time.sleep(0.3)
        start = time.perf_counter()
        win32api.mouse_event(win32con.MOUSEEVENTF_LEFTDOWN, 0, 0)
        win32api.mouse_event(win32con.MOUSEEVENTF_LEFTUP, 0, 0)
        while time.perf_counter() - start < 10:
            hwnd = win32gui.FindWindow(None, "Toberune")
            if hwnd and win32gui.IsWindowVisible(hwnd) and win32process.GetWindowThreadProcessId(hwnd)[1] == app.pid:
                root = uia.iuia.ElementFromHandle(hwnd)
                item = root.FindFirst(uia.tree_scope["descendants"], first_row)
                if item and not item.CurrentIsOffscreen:
                    print(f"trayClick waitSeconds={delay} toFirstItemMs={(time.perf_counter()-start)*1000:.1f}", flush=True)
                    main = desktop.window(handle=hwnd)
                    break
            time.sleep(0.005)
        else:
            raise RuntimeError("Click did not restore the first registered item")
    # A live editing draft must survive beyond the retention period.
    main.child_window(title="追加", control_type="Button").invoke()
    field = main.child_window(title="表示名", control_type="Edit")
    field.wait("ready", timeout=10)
    draft = "トレイ復帰・未保存の下書き"
    field.set_edit_text(draft)
    handle = main.handle
    win32gui.PostMessage(handle, 0x0010, 0, 0)
    time.sleep(35)
    if win32gui.IsWindowVisible(handle):
        raise RuntimeError("The draft window did not hide")
    subprocess.run([exe], timeout=10, check=True)
    field.wait("visible", timeout=10)
    if field.get_value() != draft:
        raise RuntimeError("The draft text changed during tray storage")
    print("draftAfter35s=preserved")
finally:
    app.terminate()
    app.wait(timeout=10)
