#!/bin/bash

echo "🔍 Debugging Clipboard Manager Issues..."
echo ""

# Check if app is running
echo "1. App Process Status:"
ps aux | grep tauri | grep -v grep || echo "   ❌ No tauri process found"

# Check database
echo ""
echo "2. Database Status:"
if [ -f "/home/user/.local/share/tauri-app/clipboard.db" ]; then
    echo "   ✅ Database exists at: /home/user/.local/share/tauri-app/clipboard.db"
    echo "   📊 Database size: $(du -h "/home/user/.local/share/tauri-app/clipboard.db" | cut -f1)"
    echo "   📋 Recent entries:"
    sqlite3 "/home/user/.local/share/tauri-app/clipboard.db" "SELECT id, substr(content, 1, 50) as content_preview, created_at FROM clips ORDER BY created_at DESC LIMIT 5;" 2>/dev/null || echo "   ❌ Cannot read database"
else
    echo "   ❌ No database found"
fi

# Check clipboard utilities
echo ""
echo "3. Clipboard System Status:"
echo "   📋 wl-copy: $(which wl-copy >/dev/null && echo '✅ Available' || echo '❌ Not found')"
echo "   📋 wl-paste: $(which wl-paste >/dev/null && echo '✅ Available' || echo '❌ Not found')"

# Test clipboard
echo ""
echo "4. Testing Clipboard:"
TEST_TEXT="Debug test $(date)"
echo "$TEST_TEXT" | wl-copy 2>/dev/null && echo "   ✅ wl-copy successful" || echo "   ❌ wl-copy failed"
CLIPPED=$(wl-paste 2>/dev/null)
if [ "$CLIPPED" = "$TEST_TEXT" ]; then
    echo "   ✅ Clipboard content matches"
else
    echo "   ❌ Clipboard mismatch: '$CLIPPED'"
fi

echo ""
echo "🚀 Quick Fix Commands:"
echo "   1. Kill all tauri processes: pkill -f tauri"
echo "   2. Restart with debug: npm run tauri dev"
echo "   3. Test clipboard: echo 'test' | wl-copy"
