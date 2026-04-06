#!/bin/bash

# Script to set up Ubuntu custom shortcut for Clipboard Manager
# This bypasses Wayland limitations

APP_PATH="/home/user/Clipboard/src-tauri/target/release/bundle/appimage/tauri-app_0.1.0_amd64.AppImage"
APP_NAME="Clipboard Manager"
SHORTCUT_NAME="clipboard-manager"

echo "Setting up Ubuntu custom shortcut for $APP_NAME..."
echo "App path: $APP_PATH"

# Create desktop entry
cat > ~/.local/share/applications/$SHORTCUT_NAME.desktop << EOF
[Desktop Entry]
Version=1.0
Type=Application
Name=$APP_NAME
Comment=Toggle Clipboard Manager
Exec=$APP_PATH --show
Icon=$APP_PATH
Terminal=false
Categories=Utility;
EOF

echo "✅ Desktop entry created: ~/.local/share/applications/$SHORTCUT_NAME.desktop"

# Instructions for manual shortcut setup
echo ""
echo "📋 MANUAL SETUP REQUIRED:"
echo "1. Open Ubuntu Settings → Keyboard → Keyboard Shortcuts"
echo "2. Click 'View and Customize Shortcuts'"
echo "3. Scroll down to 'Custom Shortcuts' and click '+'"
echo "4. Name: $APP_NAME"
echo "5. Command: $APP_PATH --show"
echo "6. Shortcut: Super+V (or your preferred shortcut)"
echo ""
echo "💡 Alternative: Switch to X11 at login for automatic shortcuts"
echo "   - Logout, click gear icon, select 'Ubuntu on Xorg'"
