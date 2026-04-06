use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_global_shortcut::GlobalShortcutExt;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

// Window state tracking
struct WindowState {
    visible: Mutex<bool>,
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
            let _ = window.set_always_on_top(true);
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
            let _ = window.center();
            *visible = true;
            println!("Toggle: Showing window and always on top (manual state: true)");
        }
    }
}

#[tauri::command]
fn show_window(app: AppHandle, state: State<WindowState>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_always_on_top(true);
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        let _ = window.center();
        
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
    let running = Arc::new(AtomicBool::new(true));
    
    tauri::Builder::default()
        .manage(WindowState {
            visible: Mutex::new(false),
        })
        .manage(running.clone())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--silent"])))
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            println!("Single Instance Triggered (from another launch)");
            if let Some(window) = app.get_webview_window("main") {
                println!("- Forcing window show/unminimize/focus...");
                let _ = window.set_always_on_top(true);
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
                let _ = window.center();
                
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
            // Wayland global shortcuts often fail, so we need to handle this gracefully
            println!("Attempting to register global shortcuts on Wayland...");
            
            // Try Super+V first (Ubuntu default)
            match app.global_shortcut().register("Super+V") {
                Ok(_) => println!("Super+V registered successfully"),
                Err(e) => {
                    println!("Super+V failed: {}", e);
                    // Try Super+Alt+V as fallback
                    match app.global_shortcut().register("Super+Alt+V") {
                        Ok(_) => println!("Super+Alt+V registered successfully"),
                        Err(e2) => println!("Super+Alt+V also failed: {}", e2),
                    }
                }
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
                                let _ = window.set_always_on_top(true);
                                let _ = window.show();
                                let _ = window.unminimize();
                                let _ = window.set_focus();
                                let _ = window.center();
                                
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
                            let _ = window.set_always_on_top(true);
                            let _ = window.show();
                            let _ = window.unminimize();
                            let _ = window.set_focus();
                            let _ = window.center();
                            
                            // Sync manual state
                            if let Ok(mut visible) = app.state::<WindowState>().visible.lock() {
                                *visible = true;
                            }
                        }
                    }
                })
                .build(app)?;

            println!("Clipboard Manager Setup Complete!");
            println!("- To toggle via keys: Super+Alt+V");
            println!("- To open manually: Use the Tray Icon menu");
            println!("- To force show: Run with --show");
            
            // Handle CLI arguments (Force Show or Silent/Background Start)
            let _args: Vec<String> = std::env::args().collect();
            
            if let Some(window) = app.get_webview_window("main") {
                // Always show window in foreground and set always on top
                println!("Launching window in foreground...");
                let _ = window.set_always_on_top(true);
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
                let _ = window.center();
                
                if let Ok(mut visible) = app.state::<WindowState>().visible.lock() {
                    *visible = true;
                }
            } else {
                println!("Main window NOT found during setup!");
            }
            
            println!("Setup Complete! Entering event loop...");
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![toggle_window, show_window, hide_window, simulate_paste])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

