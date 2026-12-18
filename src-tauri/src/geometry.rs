use crate::{failure, locked, AppState, NativeResult};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, sync::mpsc::Receiver, time::Duration};
use tauri::{window::Monitor, AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

// Store monitor-relative logical pixels so both origin and DPI may change.
#[derive(Clone, Deserialize, Serialize)]
struct Bounds {
    monitor: Option<String>,
    left: f64, top: f64, width: f64, height: f64,
    #[serde(default)] maximized: bool,
}
#[derive(Clone, Copy)]
enum Edge { Left, Right, Top, Bottom }

impl Bounds {
    fn nearest_edge(&self, width: f64, height: f64) -> Edge {
        [(Edge::Right, (width - self.left - self.width).abs()), (Edge::Left, self.left.abs()),
         (Edge::Top, self.top.abs()), (Edge::Bottom, (height - self.top - self.height).abs())]
            .into_iter().min_by(|a, b| a.1.total_cmp(&b.1)).unwrap().0
    }

    fn float_layout(&mut self, (w,h): (f64,f64), mode: &str, expanded: bool, detailed: bool, pins: u32) {
        let edge = self.nearest_edge(w, h);
        let horizontal = matches!(edge, Edge::Top | Edge::Bottom);
        // Preserve the location within the available work area on each axis.
        // Expanding then shrinking at an edge must not move the dock inward.
        let horizontal_fraction = (self.left / (w - self.width).max(1.)).clamp(0., 1.);
        let vertical_fraction = (self.top / (h - self.height).max(1.)).clamp(0., 1.);
        let pins = pins.clamp(1,8) as f64;
        let length = 10. + 22. * (pins + 2.) + 3. * (pins + 1.);
        let (width, height) = if detailed { (300.,240.) } else {
            match (mode, expanded, horizontal) {
                ("button", false, _) => (32.,32.),
                ("edge", false, true) => (96.,12.),
                ("edge", false, false) => (12.,96.),
                (_,_,true) => (length,32.),
                (_,_,false) => (32.,length),
            }
        };
        self.width = width;
        self.height = height;
        self.left = horizontal_fraction * (w - width).max(0.);
        self.top = vertical_fraction * (h - height).max(0.);
        if mode == "edge" {
            match edge {
                Edge::Left => self.left = 0., Edge::Right => self.left = w - width,
                Edge::Top => self.top = 0., Edge::Bottom => self.top = h - height,
            }
        }
    }
}

fn work_size(m: &Monitor) -> (f64, f64) {
    let size = m.work_area().size;
    let scale = m.scale_factor();
    (size.width as f64 / scale, size.height as f64 / scale)
}

fn default_bounds(label: &str, m: &Monitor) -> Bounds {
    let (w,h) = work_size(m);
    let (width,height) = match label {
        "main" => (1200.,760.), "quick" => (640.,370.), "settings" => (620.,580.), _ => (32.,82.),
    };
    Bounds { monitor: m.name().cloned(), left: if label == "float" { w - width } else { (w - width)/2. },
        top: (h-height)/2., width, height, maximized: false }
}

fn monitor_for(app: &AppHandle, saved: Option<&str>) -> NativeResult<Monitor> {
    let all = app.available_monitors().map_err(failure)?;
    if let Some(name) = saved {
        if let Some(m) = all.iter().find(|m| m.name().map(String::as_str) == Some(name)) { return Ok(m.clone()); }
    }
    app.primary_monitor().map_err(failure)?.or_else(|| all.into_iter().next()).ok_or_else(|| "使用可能なモニターがありません。".into())
}

fn saved_bounds(app: &AppHandle, label: &str) -> NativeResult<Option<Bounds>> {
    let state = app.state::<AppState>();
    let json = locked(&state.store)?.get_setting(&format!("window.{label}")).map_err(failure)?;
    json.map(serde_json::from_value).transpose().map_err(failure)
}

fn capture(win: &WebviewWindow, m: &Monitor) -> NativeResult<Bounds> {
    let pos = win.outer_position().map_err(failure)?;
    let size = win.inner_size().map_err(failure)?;
    let offset = m.work_area().position;
    let scale = m.scale_factor();
    Ok(Bounds { monitor: m.name().cloned(), left: (pos.x as f64-offset.x as f64)/scale,
        top: (pos.y as f64-offset.y as f64)/scale, width: size.width as f64/scale, height: size.height as f64/scale,
        maximized: win.is_maximized().map_err(failure)? })
}

fn apply(win: &WebviewWindow, m: &Monitor, b: &Bounds) -> NativeResult<()> {
    let area = m.work_area();
    let scale = m.scale_factor();
    let outer = win.outer_size().map_err(failure)?;
    let inner = win.inner_size().map_err(failure)?;
    let fw = outer.width.saturating_sub(inner.width);
    let fh = outer.height.saturating_sub(inner.height);
    let width = ((b.width*scale).round() as u32).clamp(1, area.size.width.saturating_sub(fw).max(1));
    let height = ((b.height*scale).round() as u32).clamp(1, area.size.height.saturating_sub(fh).max(1));
    let mx = area.size.width.saturating_sub(width.saturating_add(fw));
    let my = area.size.height.saturating_sub(height.saturating_add(fh));
    let x = area.position.x + (b.left*scale).round().clamp(0.,mx as f64) as i32;
    let y = area.position.y + (b.top*scale).round().clamp(0.,my as f64) as i32;
    win.set_position(PhysicalPosition::new(x,y)).map_err(failure)?;
    win.set_size(PhysicalSize::new(width,height)).map_err(failure)
}

pub fn restore(app: &AppHandle, win: &WebviewWindow, mode: &str) -> NativeResult<()> {
    let saved = saved_bounds(app, win.label())?;
    let monitor = monitor_for(app, saved.as_ref().and_then(|b| b.monitor.as_deref()))?;
    let mut b = saved.unwrap_or_else(|| default_bounds(win.label(), &monitor));
    if win.label() == "float" { b.float_layout(work_size(&monitor), mode, mode=="dock", false, 1); }
    apply(win,&monitor,&b)?;
    if b.maximized && win.label()=="main" { win.maximize().map_err(failure)?; }
    Ok(())
}

/// Center quick search horizontally on the monitor under the pointer, a fifth
/// of the way down its work area. The window keeps its current size.
pub fn place_quick(app: &AppHandle, win: &WebviewWindow) -> NativeResult<()> {
    let pointer = app.cursor_position().ok()
        .and_then(|point| app.monitor_from_point(point.x, point.y).ok().flatten());
    let monitor = match pointer { Some(m) => m, None => monitor_for(app, None)? };
    let scale = win.scale_factor().map_err(failure)?;
    let size = win.inner_size().map_err(failure)?;
    let (width, height) = (size.width as f64 / scale, size.height as f64 / scale);
    let (w, h) = work_size(&monitor);
    let bounds = Bounds { monitor: monitor.name().cloned(), left: ((w - width) / 2.).max(0.),
        top: (h * 0.2).min(h - height).max(0.), width, height, maximized: false };
    apply(win, &monitor, &bounds)
}

pub fn resize_float(app: &AppHandle, win: &WebviewWindow, mode: &str, expanded: bool, detailed: bool, pins: u32) -> NativeResult<()> {
    let monitor = match win.current_monitor().map_err(failure)? { Some(m)=>m, None=>monitor_for(app,None)? };
    let mut bounds = capture(win,&monitor)?;
    bounds.float_layout(work_size(&monitor),mode,expanded,detailed,pins);
    apply(win,&monitor,&bounds)
}

pub fn save(app: &AppHandle, win: &WebviewWindow) -> NativeResult<()> {
    if win.is_minimized().map_err(failure)? { return Ok(()); }
    let Some(monitor) = win.current_monitor().map_err(failure)? else { return Ok(()) };
    let mut bounds = capture(win,&monitor)?;
    if bounds.width < 1. || bounds.height < 1. { return Ok(()); }
    if bounds.maximized {
        bounds = saved_bounds(app, win.label())?.unwrap_or_else(|| default_bounds(win.label(),&monitor));
        bounds.monitor = monitor.name().cloned();
        bounds.maximized = true;
    }
    let value = serde_json::to_value(&bounds).map_err(failure)?;
    let state = app.state::<AppState>();
    let result = locked(&state.store)?.set_setting(&format!("window.{}",win.label()),&value).map_err(failure);
    result
}

pub fn repair(app: &AppHandle, win: &WebviewWindow) -> NativeResult<()> {
    if win.is_minimized().map_err(failure)? || win.is_maximized().map_err(failure)? { return Ok(()); }
    let pos = win.outer_position().map_err(failure)?;
    let size = win.outer_size().map_err(failure)?;
    let visible = app.available_monitors().map_err(failure)?.iter().any(|m| {
        let area = m.work_area();
        let (x,y) = (i64::from(pos.x),i64::from(pos.y));
        let (left,top) = (i64::from(area.position.x),i64::from(area.position.y));
        let overlap = (x+i64::from(size.width)).min(left+i64::from(area.size.width))-x.max(left);
        overlap >= i64::from(size.width.min(32)) && y>=top && y+i64::from(size.height.min(16))<=top+i64::from(area.size.height)
    });
    if !visible {
        let m = monitor_for(app,None)?;
        apply(win,&m,&capture(win,&m)?)?;
    }
    Ok(())
}

pub fn watch(app: AppHandle, moves: Receiver<String>) {
    // Debounce event bursts. An idle tray blocks on recv indefinitely.
    std::thread::spawn(move || {
        while let Ok(label) = moves.recv() {
            let mut dirty = HashSet::from([label]);
            while let Ok(label) = moves.recv_timeout(Duration::from_millis(240)) { dirty.insert(label); }
            let state = app.state::<AppState>();
            let Ok(_transition) = state.window_gate.lock() else { break };
            for label in dirty {
                if let Some(win) = app.get_webview_window(&label) {
                    if win.is_visible().unwrap_or(false) { let _ = repair(&app,&win); let _ = save(&app,&win); }
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn compact_edge_sizes_match_css_and_retain_activation_edge() {
        let mut b = Bounds { monitor: None, left:1188., top:250.,width:12.,height:96.,maximized:false };
        b.float_layout((1200.,900.),"edge",true,false,4);
        assert_eq!((b.left,b.width,b.height),(1168.,32.,157.));
        b.float_layout((1200.,900.),"edge",true,true,4);
        assert_eq!((b.left,b.width,b.height),(900.,300.,240.));
        b.float_layout((1200.,900.),"edge",false,false,4);
        assert_eq!((b.left,b.width,b.height),(1188.,12.,96.));
        assert!((b.top - 250.).abs() < 0.001);
    }

    #[test]
    fn opening_details_preserves_a_free_buttons_right_edge() {
        let mut button = Bounds {
            monitor: None, left: 1168., top: 400., width: 32., height: 32., maximized: false,
        };
        button.float_layout((1200., 900.), "button", true, true, 1);
        assert_eq!(button.left + button.width, 1200.);
        button.float_layout((1200., 900.), "button", false, false, 1);
        assert_eq!((button.left, button.width), (1168., 32.));
        assert!((button.top - 400.).abs() < 0.001);
    }
}
