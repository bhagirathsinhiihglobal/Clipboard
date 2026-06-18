use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, State, WebviewWindow};
use tauri_plugin_global_shortcut::GlobalShortcutExt;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use std::process::Command;
#[cfg(unix)]
use std::io::Read;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
#[cfg(unix)]
use std::os::unix::net::UnixListener;

// Window state tracking
struct WindowState {
    visible: Mutex<bool>,
}

struct DragState {
    active: Arc<AtomicBool>,
}

struct OpenFocusGuard {
    active: Arc<AtomicBool>,
}

/// Places the window beside the pointer and keeps it inside the pointer's
/// monitor work area. Falling back to centering keeps the window accessible on
/// platforms/compositors that do not expose the global pointer position.
fn position_window_at_cursor(window: &WebviewWindow) {
    let positioned = (|| -> tauri::Result<()> {
        let cursor = window.cursor_position()?;
        let window_size = window.outer_size()?;
        let Some(monitor) = window.monitor_from_point(cursor.x, cursor.y)? else {
            return window.center();
        };

        let work_area = monitor.work_area();
        let left = work_area.position.x;
        let top = work_area.position.y;
        let right = left + work_area.size.width as i32;
        let bottom = top + work_area.size.height as i32;
        let width = window_size.width as i32;
        let height = window_size.height as i32;
        let gap = (12.0 * monitor.scale_factor()).round() as i32;
        let cursor_x = cursor.x.round() as i32;
        let cursor_y = cursor.y.round() as i32;

        // Prefer below/right of the pointer. Flip to the other side near an
        // edge, then clamp for very small work areas.
        let preferred_x = if cursor_x + gap + width <= right {
            cursor_x + gap
        } else {
            cursor_x - gap - width
        };
        let preferred_y = if cursor_y + gap + height <= bottom {
            cursor_y + gap
        } else {
            cursor_y - gap - height
        };
        let max_x = (right - width).max(left);
        let max_y = (bottom - height).max(top);

        window.set_position(PhysicalPosition::new(
            preferred_x.clamp(left, max_x),
            preferred_y.clamp(top, max_y),
        ))
    })();

    if positioned.is_err() {
        let _ = window.center();
    }
}

fn show_window_at_cursor(window: &WebviewWindow) {
    let focus_guard = window.state::<OpenFocusGuard>().active.clone();
    focus_guard.store(true, Ordering::SeqCst);
    let _ = window.set_always_on_top(true);
    let _ = window.unminimize();
    let _ = window.show();
    // Some Linux window managers ignore positions assigned to an unmapped
    // (hidden) window, so position it only after it has been shown.
    position_window_at_cursor(window);
    let _ = window.set_focus();

    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(700));
        focus_guard.store(false, Ordering::SeqCst);
    });
}

#[cfg(unix)]
fn start_toggle_socket(app: &AppHandle) -> std::io::Result<()> {
    let runtime_dir = std::env::var_os("XDG_RUNTIME_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    let socket_path = runtime_dir.join("clipboard-manager.sock");

    if socket_path.exists() {
        let _ = std::fs::remove_file(&socket_path);
    }

    let listener = UnixListener::bind(&socket_path)?;
    std::fs::set_permissions(&socket_path, std::fs::Permissions::from_mode(0o600))?;
    let app_handle = app.clone();

    std::thread::spawn(move || {
        for connection in listener.incoming() {
            let Ok(mut stream) = connection else { continue };
            let mut message = [0_u8; 16];
            let Ok(length) = stream.read(&mut message) else { continue };

            if &message[..length] == b"toggle" {
                let scheduler = app_handle.clone();
                let callback_app = app_handle.clone();
                let _ = scheduler.run_on_main_thread(move || {
                    toggle_window(
                        callback_app.clone(),
                        callback_app.state::<WindowState>(),
                    );
                });
            }
        }
    });

    Ok(())
}

#[cfg(target_os = "linux")]
fn enable_cursor_positioning_backend() {
    // Native Wayland intentionally prevents applications from choosing their
    // absolute screen position. When XWayland is available, running the GTK
    // window through it allows this popup-style cursor placement to work.
    if std::env::var_os("WAYLAND_DISPLAY").is_some()
        && std::env::var_os("DISPLAY").is_some()
        && std::env::var_os("GDK_BACKEND").is_none()
    {
        std::env::set_var("GDK_BACKEND", "x11");
    }
}

#[tauri::command]
fn start_window_drag(
    window: tauri::WebviewWindow,
    state: State<DragState>,
) -> Result<(), String> {
    state.active.store(true, Ordering::SeqCst);
    let result = window.start_dragging().map_err(|error| error.to_string());
    let active = state.active.clone();

    // Some Wayland compositors deliver focus events just after the drag ends.
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(350));
        active.store(false, Ordering::SeqCst);
    });

    result
}

#[tauri::command]
fn get_ubuntu_theme() -> [String; 2] {
    fn setting(key: &str, fallback: &str) -> String {
        Command::new("gsettings")
            .args(["get", "org.gnome.desktop.interface", key])
            .output()
            .ok()
            .filter(|output| output.status.success())
            .and_then(|output| String::from_utf8(output.stdout).ok())
            .map(|value| value.trim().trim_matches('\'').to_string())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| fallback.to_string())
    }

    [setting("color-scheme", "default"), setting("accent-color", "orange")]
}

#[tauri::command]
fn toggle_window(app: AppHandle, state: State<WindowState>) {
    if let Some(window) = app.get_webview_window("main") {
        let mut visible = state.visible.lock().expect("Failed to lock window state");
        
        if *visible {
            let _ = window.hide();
            *visible = false;
            println!("Toggle: Hiding window (manual state: false)");
        } else {
            show_window_at_cursor(&window);
            *visible = true;
            println!("Toggle: Showing window and always on top (manual state: true)");
        }
    }
}

#[tauri::command]
fn show_window(app: AppHandle, state: State<WindowState>) {
    if let Some(window) = app.get_webview_window("main") {
        show_window_at_cursor(&window);
        
        if let Ok(mut visible) = state.visible.lock() {
            *visible = true;
            println!("Explicit Show: Window visible and always on top (manual state: true)");
        }
    }
}

#[tauri::command]
fn hide_window(app: AppHandle, state: State<WindowState>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
        
        if let Ok(mut visible) = state.visible.lock() {
            *visible = false;
            println!("Explicit Hide: Window hidden (manual state: false)");
        }
    }
}

#[tauri::command]
fn simulate_paste() {
    use enigo::{Enigo, Key, KeyboardControllable};
    let mut enigo = Enigo::new();
    
    #[cfg(target_os = "macos")]
    {
        let _ = enigo.key_down(Key::Meta);
        let _ = enigo.key_click(Key::Layout('v'));
        let _ = enigo.key_up(Key::Meta);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = enigo.key_down(Key::Control);
        let _ = enigo.key_click(Key::Layout('v'));
        let _ = enigo.key_up(Key::Control);
    }
    println!("Paste simulated successfully");
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "linux")]
    enable_cursor_positioning_backend();

    let running = Arc::new(AtomicBool::new(true));
    
    tauri::Builder::default()
        .manage(WindowState {
            visible: Mutex::new(false),
        })
        .manage(DragState {
            active: Arc::new(AtomicBool::new(false)),
        })
        .manage(OpenFocusGuard {
            active: Arc::new(AtomicBool::new(false)),
        })
        .manage(running.clone())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--silent"])))
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            println!("Single Instance Triggered (from another launch)");
            if let Some(window) = app.get_webview_window("main") {
                println!("- Forcing window show/unminimize/focus...");
                show_window_at_cursor(&window);
                
                // Keep manual state in sync
                if let Some(state) = app.try_state::<WindowState>() {
                    if let Ok(mut visible) = state.visible.lock() {
                        *visible = true;
                        println!("- Single Instance: State synced (visible: true)");
                    }
                }
            } else {
                println!("- Error: Main window not found in Single Instance handler");
            }
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new()
            .with_handler(|app, _shortcut, event| {
                if event.state() == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                    let _ = toggle_window(app.app_handle().clone(), app.state::<WindowState>());
                }
            })
            .build())
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Focused(focused) = event {
                if !focused {
                    if window.state::<DragState>().active.load(Ordering::SeqCst) {
                        println!("Focus Lost: Ignored while dragging window");
                        return;
                    }
                    if window.state::<OpenFocusGuard>().active.load(Ordering::SeqCst) {
                        println!("Focus Lost: Ignored while opening window");
                        return;
                    }

                    let _ = window.hide();
                    
                    // Keep manual WindowState state in sync
                    if let Some(state) = window.try_state::<WindowState>() {
                        if let Ok(mut visible) = state.visible.lock() {
                            *visible = false;
                            println!("Focus Lost: Hiding window (manual state: false)");
                        }
                    }
                }
            }
        })
        .setup(move |app| {
            #[cfg(unix)]
            if let Err(error) = start_toggle_socket(app.handle()) {
                eprintln!("Failed to create shortcut control socket: {error}");
            }

            // Wayland global shortcuts often fail, so we need to handle this gracefully
            println!("Attempting to register global shortcuts on Wayland...");
            
            // GNOME owns Super+V and signals this instance through the local
            // socket. Keep a separate native fallback to avoid double toggles.
            match app.global_shortcut().register("Super+Alt+V") {
                Ok(_) => println!("Super+Alt+V fallback registered successfully"),
                Err(error) => println!("Super+Alt+V fallback failed: {error}"),
            }
            
            println!("If shortcuts don't work on Wayland, you may need to:");
            println!("   1. Switch to X11 (Ubuntu on Xorg) at login");
            println!("   2. Or use the tray icon to access the app");
            
            // Background Clipboard Watcher Thread (Wayland-safe)
            let app_handle = app.handle().clone();
            let r = running.clone();
            
            std::thread::spawn(move || {
                let mut clipboard = match arboard::Clipboard::new() {
                    Ok(c) => {
                    println!("Clipboard initialized successfully");
                        c
                    },
                    Err(e) => {
                        eprintln!("Failed to initialize clipboard: {}", e);
                        return;
                    }
                };
                let mut last_content = String::new();
                let mut last_emit_time = Instant::now();

                while r.load(Ordering::Relaxed) {
                    // Poll every 500ms
                    std::thread::sleep(std::time::Duration::from_millis(500));
                    
                    match clipboard.get_text() {
                        Ok(current_content) => {
                            if !current_content.is_empty() 
                                && current_content != last_content 
                                && last_emit_time.elapsed().as_millis() > 300 {
                                
                                println!("Clipboard changed: '{}'", current_content);
                                
                                last_content = current_content.clone();
                                last_emit_time = Instant::now();
                                
                                // Emit update to frontend
                                match app_handle.emit("clipboard-update", &current_content) {
                                    Ok(_) => {
                                        println!("Emitted clipboard update to frontend");
                                    },
                                    Err(_e) => {
                                        eprintln!("Failed to emit clipboard update: {}", _e);
                                    }
                                }
                            }
                        }
                        Err(_) => {}
                    }
                }
            });

            // Setup Tray Menu
            let menu = tauri::menu::MenuBuilder::new(app)
                .item(&tauri::menu::MenuItem::with_id(app, "show", "Show Clipboard History", true, None::<&str>)?)
                .separator()
                .item(&tauri::menu::MenuItem::with_id(app, "quit", "Quit Clipboard", true, None::<&str>)?)
                .build()?;

            // Setup Tray Icon for Wayland Fallback
            let _tray = tauri::tray::TrayIconBuilder::new()
                .menu(&menu)
                .on_menu_event(|app, event| {
                    match event.id.as_ref() {
                        "show" => {
                            if let Some(window) = app.get_webview_window("main") {
                                show_window_at_cursor(&window);
                                
                                // Sync manual state
                                if let Ok(mut visible) = app.state::<WindowState>().visible.lock() {
                                    *visible = true;
                                }
                            }
                        }
                        "quit" => {
                            app.exit(0);
                        }
                        _ => {}
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if let tauri::tray::TrayIconEvent::Click { .. } = event {
                        let app = tray.app_handle();
                        if let Some(window) = app.get_webview_window("main") {
                            show_window_at_cursor(&window);
                            
                            // Sync manual state
                            if let Ok(mut visible) = app.state::<WindowState>().visible.lock() {
                                *visible = true;
                            }
                        }
                    }
                })
                .build(app)?;

            println!("Clipboard Manager Setup Complete!");
            println!("- To toggle via keys: Super+V");
            println!("- To open manually: Use the Tray Icon menu");
            println!("- To force show: Run with --show");
            
            // Handle CLI arguments (Force Show or Silent/Background Start)
            let args: Vec<String> = std::env::args().collect();
            let start_hidden = args.iter().any(|arg| arg == "--silent");
            
            if let Some(window) = app.get_webview_window("main") {
                if start_hidden {
                    let _ = window.hide();
                    println!("Launching silently in the background...");
                } else {
                    println!("Launching window in foreground...");
                    show_window_at_cursor(&window);

                    if let Ok(mut visible) = app.state::<WindowState>().visible.lock() {
                        *visible = true;
                    }
                }
            } else {
                println!("Main window NOT found during setup!");
            }
            
            println!("Setup Complete! Entering event loop...");
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![toggle_window, show_window, hide_window, simulate_paste, get_ubuntu_theme, start_window_drag])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
