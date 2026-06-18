import { useEffect, useState, useRef } from "react";
import Database from "@tauri-apps/plugin-sql";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Search, Trash2, Copy, Clock, Check, Keyboard, Pin, RotateCcw } from "lucide-react";
import { toast, Toaster } from "react-hot-toast";

interface Clip {
  id: number;
  content: string;
  type: string;
  created_at: string;
  pinned: boolean;
}

const MAX_STORED_CLIPS = 10_000;

export default function App() {
  const [clips, setClips] = useState<Clip[]>([]);
  const [search, setSearch] = useState("");
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isWindowDragging, setIsWindowDragging] = useState(false);
  const [isDarkMode, setIsDarkMode] = useState(window.matchMedia('(prefers-color-scheme: dark)').matches);
  const [timeUpdate, setTimeUpdate] = useState(0);
  const dbRef = useRef<Database | null>(null);
  const appRef = useRef<HTMLDivElement>(null);
  const queueRef = useRef<string[]>([]);
  const processingRef = useRef(false);
  const lastProcessedRef = useRef<string>("");

  useEffect(() => {
    console.log('App useEffect starting...');
    let backendUnlisten: (() => void) | null = null;

    // Handle system theme changes
    const applyUbuntuTheme = async (darkFallback: boolean) => {
      let dark = darkFallback;

      try {
        const [colorScheme, accent] = await invoke<[string, string]>("get_ubuntu_theme");
        dark = colorScheme === "prefer-dark";
        document.documentElement.dataset.accent = accent;
      } catch {
        document.documentElement.dataset.accent = "orange";
      }

      setIsDarkMode(dark);
      document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    };

    const handleThemeChange = (e: MediaQueryListEvent) => {
      void applyUbuntuTheme(e.matches);
      // Force CSS variable update by triggering a re-render
    };

    // Listen for theme changes
    const themeMediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    themeMediaQuery.addEventListener('change', handleThemeChange);
    const refreshUbuntuTheme = () => void applyUbuntuTheme(themeMediaQuery.matches);
    window.addEventListener('focus', refreshUbuntuTheme);
    
    // Initialize theme attribute
    void applyUbuntuTheme(isDarkMode);

    async function init() {
      console.log('Initializing app...');
      try {
        const db = await Database.load("sqlite:clipboard.db");
        dbRef.current = db;
        console.log('Database loaded successfully');

        // Wait briefly for another SQLite writer instead of failing immediately.
        await db.execute("PRAGMA busy_timeout = 5000");
        await db.execute("PRAGMA journal_mode = WAL");
        
        await db.execute(`
          CREATE TABLE IF NOT EXISTS clips (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            content TEXT NOT NULL UNIQUE,
            type TEXT NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            pinned BOOLEAN DEFAULT 0
          )
        `);
        
        // Add indexes for performance
        await db.execute(`CREATE INDEX IF NOT EXISTS idx_clips_created_at ON clips(created_at DESC)`);
        await db.execute(`CREATE INDEX IF NOT EXISTS idx_clips_pinned ON clips(pinned DESC)`);
        
        // Add pinned column if it doesn't exist (for backwards compatibility)
        await db.execute(`
          ALTER TABLE clips ADD COLUMN pinned BOOLEAN DEFAULT 0
        `).catch(() => {}); // Ignore error if column already exists

        fetchClips();


        // Listen for updates from the Rust background watcher
        console.log('Setting up clipboard listener...');
        backendUnlisten = await listen("clipboard-update", (event: { payload: string }) => {
          console.log('Clipboard event received:', event.payload);
          handleClipboardValueDebounced(event.payload);
        });
        console.log('Clipboard listener setup complete');

        let timeout: ReturnType<typeof setTimeout>;

        function handleClipboardValueDebounced(value: string | null) {
          console.log('Debouncing clipboard value:', value);
          clearTimeout(timeout);
          timeout = setTimeout(() => {
            if (value && value.trim()) {
              const content = value.trim();
              
              // Skip if this is the same as the last processed item
              if (lastProcessedRef.current === content) {
                console.log('Skipping duplicate item:', content);
                return;
              }
              
              // Remove any existing instances of this content from queue
              queueRef.current = queueRef.current.filter(item => item !== content);
              
              console.log('Adding to queue:', content);
              queueRef.current.push(content);
              processQueue();
            } else {
              console.log('No value to process');
            }
          }, 150);
        }

        async function processQueue() {
          console.log('Process queue called, processing:', processingRef.current, 'queue length:', queueRef.current.length);
          if (processingRef.current || queueRef.current.length === 0) return;

          processingRef.current = true;
          const value = queueRef.current.shift();
          console.log('Processing value from queue:', value);

          try {
            if (value && dbRef.current) {
              const content = value.trim();
              if (content) {
                console.log('Processing queued content:', content);

                // Atomic operation: insert or update with new timestamp
                console.log('Attempting database operation...');
                
                await dbRef.current.execute(`
                  INSERT INTO clips (content, type, created_at)
                  VALUES ($1, $2, CURRENT_TIMESTAMP)
                  ON CONFLICT(content) DO UPDATE SET
                    type = excluded.type,
                    created_at = CURRENT_TIMESTAMP
                `, [content, "text"]);
                console.log('Upsert successful');

                // Track this as the last processed item
                lastProcessedRef.current = content;

                console.log('Database operation completed');
                
                await fetchClips();
                console.log('Clips fetched and updated');
              } else {
                console.log('Content was empty after trimming');
              }
            } else {
              console.log('No value or database reference');
            }
          } catch (err) {
            console.error("DB error:", err);
          } finally {
            processingRef.current = false;
            console.log('Processing complete, checking queue...');
            // Process next item in queue
            processQueue();
          }
        }
        setIsLoading(false);
      } catch (err) {
        console.error("Initialization error:", err);
        setError(err instanceof Error ? err.message : String(err));
        setIsLoading(false);
      }
    }

    init();
    
    return () => {
      if (backendUnlisten) backendUnlisten();
      themeMediaQuery.removeEventListener('change', handleThemeChange);
      window.removeEventListener('focus', refreshUbuntuTheme);
    };
  }, []);

  // Force re-render for time updates
  useEffect(() => {
    const timer = setInterval(() => {
      setTimeUpdate(prev => prev + 1); // This triggers re-render
    }, 10000); // Update every 10 seconds for better "Just now" accuracy

    return () => clearInterval(timer);
  }, []);

  // Add a small amount of visual inertia while the native window is moving.
  useEffect(() => {
    let previous: { x: number; y: number } | null = null;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;

    const unlistenPromise = getCurrentWindow().onMoved(({ payload }) => {
      const shell = appRef.current;
      if (!shell) return;

      if (previous) {
        const dx = Math.max(-12, Math.min(12, payload.x - previous.x));
        const dy = Math.max(-12, Math.min(12, payload.y - previous.y));
        const pressure = Math.min(12, Math.abs(dx) + Math.abs(dy));

        shell.classList.add("is-moving");
        shell.style.setProperty("--drag-lag-x", `${-dx * 0.16}px`);
        shell.style.setProperty("--drag-lag-y", `${-dy * 0.16}px`);
        shell.style.setProperty("--drag-soft-scale", `${1 - pressure * 0.00065}`);
      }

      previous = { x: payload.x, y: payload.y };
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        const currentShell = appRef.current;
        if (!currentShell) return;
        currentShell.classList.remove("is-moving");
        currentShell.style.setProperty("--drag-lag-x", "0px");
        currentShell.style.setProperty("--drag-lag-y", "0px");
        currentShell.style.setProperty("--drag-soft-scale", "1");
      }, 75);
    });

    return () => {
      clearTimeout(settleTimer);
      void unlistenPromise.then((unlisten) => unlisten());
    };
  }, []);

  const formatRelativeTime = (createdAt: string) => {
  // Force UTC by appending Z if not present
  const created = new Date(
    createdAt.endsWith("Z") ? createdAt : createdAt.replace(" ", "T") + "Z"
  );

  const now = new Date();
  const diffMs = now.getTime() - created.getTime();

  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMins / 60);
  const diffDays = Math.floor(diffHours / 24);

  void timeUpdate;

  // Debug: Log the actual values
  console.log({
    raw: createdAt,
    parsed: created,
    iso: created.toISOString(),
    diffMins
  });

  if (diffMins < 1) return "Just now";
  if (diffMins < 60) return `${diffMins}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  if (diffDays < 7) return `${diffDays}d ago`;

  return created.toLocaleDateString([], { month: "short", day: "numeric" });
};

  const fetchClips = async () => {
    if (!dbRef.current) return;
    try {
      console.log('Fetching clips...');
      const result = await dbRef.current.select<Clip[]>(
        `SELECT * FROM clips
         ORDER BY pinned DESC, CASE WHEN pinned = 1 THEN created_at END DESC, created_at DESC
         LIMIT ${MAX_STORED_CLIPS}`
      );
      console.log('Fetched clips:', result);
      setClips(result);
      
      // Only prune automatically after the history exceeds 10,000 entries.
      await dbRef.current.execute(`
        DELETE FROM clips
        WHERE id NOT IN (
          SELECT id FROM clips
          ORDER BY pinned DESC, created_at DESC
          LIMIT ${MAX_STORED_CLIPS}
        )
      `);
    } catch (err) {
      console.error("Fetch error:", err);
    }
  };

  const deleteClip = async (id: number, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!dbRef.current) return;
    try {
      await dbRef.current.execute("DELETE FROM clips WHERE id = $1", [id]);
      fetchClips();
      toast.success("Clip deleted", {
        icon: <Trash2 size={14} />,
        style: { background: "var(--bg-secondary)", color: "var(--text-primary)", border: "1px solid var(--border-color)", fontSize: "12px", borderRadius: "8px" },
      });
    } catch (err) {
      console.error("Delete error:", err);
    }
  };

  const togglePin = async (id: number, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!dbRef.current) return;
    try {
      const clip = clips.find(c => c.id === id);
      if (clip) {
        await dbRef.current.execute(
          "UPDATE clips SET pinned = $1 WHERE id = $2",
          [!clip.pinned, id]
        );
        fetchClips();
        toast.success(clip.pinned ? "Unpinned" : "Pinned", {
          icon: <Pin size={14} />,
          style: { background: "var(--bg-secondary)", color: "var(--text-primary)", border: "1px solid var(--border-color)", fontSize: "12px", borderRadius: "8px" },
        });
      }
    } catch (err) {
      console.error("Pin toggle error:", err);
    }
  };

  const clearAll = async () => {
    if (!dbRef.current) return;
    try {
      await dbRef.current.execute("DELETE FROM clips WHERE pinned = 0");
      fetchClips();
      toast.success("All clips cleared", {
        icon: <RotateCcw size={14} />,
        style: { background: "var(--bg-secondary)", color: "var(--text-primary)", border: "1px solid var(--border-color)", fontSize: "12px", borderRadius: "8px" },
      });
    } catch (err) {
      console.error("Clear all error:", err);
    }
  };

  const clearDatabase = async () => {
    if (!dbRef.current) return;
    try {
      await dbRef.current.execute("DELETE FROM clips");
      fetchClips();
      toast.success("Database cleared", {
        icon: <RotateCcw size={14} />,
        style: { background: "var(--bg-secondary)", color: "var(--text-primary)", border: "1px solid var(--border-color)", fontSize: "12px", borderRadius: "8px" },
      });
    } catch (err) {
      console.error("Clear database error:", err);
    }
  };

  const copyAndPaste = async (content: string, id: number) => {
    try {
      // Copy to clipboard first
      await navigator.clipboard.writeText(content);
      setCopiedId(id);
      
      // Show immediate feedback
      toast.success("Copied to clipboard", {
        icon: <Copy size={14} />,
        style: { background: "var(--ubuntu-orange)", color: "#fff", fontSize: "12px", borderRadius: "8px" },
      });
      
      // Try to paste immediately
      setTimeout(async () => {
        try {
          await invoke('simulate_paste');
          toast.success("Pasted successfully", {
            icon: <Check size={14} />,
            style: { background: "var(--ubuntu-orange)", color: "#fff", fontSize: "12px", borderRadius: "8px" },
          });
          
          // Hide window immediately after successful paste
          setTimeout(async () => {
            try {
              await invoke('hide_window');
            } catch (err) {
              // Silent fail for window hide
            }
          }, 300);
          
        } catch (err) {
          toast.error("Copied! Press Ctrl+V to paste", {
            style: { background: "var(--ubuntu-orange)", color: "#fff", fontSize: "12px", borderRadius: "8px" },
            duration: 3000,
          });
          
          // Hide window even if paste failed
          setTimeout(async () => {
            try {
              await invoke('hide_window');
            } catch (err) {
              // Silent fail for window hide
            }
          }, 1000);
        }
        setCopiedId(null);
      }, 100);
      
    } catch (err) {
      console.error("Copy error:", err);
      toast.error("Failed to copy", {
        style: { background: "#dc2626", color: "#fff", fontSize: "12px", borderRadius: "8px" },
      });
    }
  };

  const filteredClips = clips.filter((clip) =>
    clip.content.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div
      ref={appRef}
      className={`glass-shell flex flex-col text-[var(--text-primary)] font-sans select-none ${isWindowDragging ? "is-dragging" : ""}`}
    >
      <Toaster position="bottom-center" />
      
      {isLoading && (
        <div className="glass-overlay absolute inset-0 z-50 flex flex-col items-center justify-center space-y-4">
          <div className="w-8 h-8 border-4 border-[var(--ubuntu-orange)] border-t-transparent rounded-full animate-spin"></div>
          <p className="text-sm font-medium animate-pulse text-[var(--text-secondary)]">Initializing database...</p>
        </div>
      )}

      {error && (
        <div className="glass-overlay absolute inset-0 z-50 flex flex-col items-center justify-center p-6 text-center space-y-4">
          <Trash2 size={48} className="text-red-500 mb-2" />
          <h2 className="text-lg font-bold text-white">Initialization Failed</h2>
          <p className="text-sm text-slate-400 max-w-xs">{error}</p>
          <button 
            onClick={() => window.location.reload()}
            className="px-4 py-2 bg-[var(--ubuntu-orange)] hover:bg-[var(--ubuntu-orange-hover)] text-white rounded-md text-sm font-bold transition-all shadow-md"
          >
            Retry
          </button>
        </div>
      )}
      
      {/* Search Header */}
      <header className="glass-header">
        <div
          className="glass-brand cursor-grab active:cursor-grabbing"
          onMouseDown={async (event) => {
            if (event.button !== 0) return;
            setIsWindowDragging(true);
            try {
              await invoke("start_window_drag");
            } finally {
              setIsWindowDragging(false);
            }
          }}
        >
          <h1 className="text-[15px] font-semibold leading-none tracking-[-0.01em]">Clipboard History</h1>
          <span className="text-[11px] tabular-nums text-[var(--text-muted)]">{clips.length} items</span>
        </div>
        <div className="search-wrap relative group">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)] group-focus-within:text-[var(--ubuntu-orange)] transition-colors" size={16} />
          <input
            type="text"
            placeholder="Search clipboard history..."
            className="glass-search text-sm"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        {clips.length > 0 && (
          <div className="action-row flex gap-2 mt-3">
            <button
              onClick={clearDatabase}
              className="glass-action text-[11px]"
            >
              <RotateCcw size={12} />
              <span>Clear all</span>
            </button>
            <button
              onClick={clearAll}
              className="glass-action text-[11px]"
            >
              <RotateCcw size={12} />
              <span>Clear unpinned</span>
            </button>
          </div>
        )}
      </header>

      {/* Clip List */}
      <main className="clip-list flex-1 overflow-y-auto custom-scrollbar">
        {filteredClips.length === 0 ? (
          <div className="empty-state h-full flex flex-col items-center justify-center opacity-30 text-center px-8">
            <Copy size={48} className="mb-4 text-[var(--text-muted)] opacity-20" />
            <p className="text-sm font-medium text-[var(--text-secondary)]">Your clipboard history is empty</p>
            <p className="text-xs mt-1 text-[var(--text-muted)]">Everything you copy will appear here</p>
          </div>
        ) : (
          filteredClips.map((clip) => (
            <div
              key={clip.id}
              onClick={() => copyAndPaste(clip.content, clip.id)}
              className="group clip-card cursor-pointer"
            >
              <div className="flex justify-between items-start mb-2">
                <div className="flex items-center gap-2 text-[10px] text-[var(--text-muted)] font-bold tracking-wider uppercase">
                  <Clock size={10} />
                  <span>{formatRelativeTime(clip.created_at)}</span>
                  {clip.pinned && (
                    <div className="flex items-center gap-1 text-[var(--ubuntu-orange)]">
                      <Pin size={8} fill="currentColor" />
                      <span>Pinned</span>
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-1">
                  <button
                    onClick={(e) => togglePin(clip.id, e)}
                    className={`icon-button ${clip.pinned ? "is-pinned" : ""}`}
                  >
                    <Pin size={12} fill={clip.pinned ? "currentColor" : "none"} />
                  </button>
                  <button
                    onClick={(e) => deleteClip(clip.id, e)}
                    className="icon-button danger"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
              
              <p className="clip-content text-sm text-[var(--text-primary)] leading-relaxed font-normal break-words whitespace-pre-wrap">
                {clip.content}
              </p>

              {copiedId === clip.id && (
                <div className="copied-overlay absolute inset-0 flex items-center justify-center rounded-[12px] animate-in fade-in duration-150 z-10">
                  <div className="flex items-center gap-2 font-semibold text-white text-xs">
                    <Check size={15} strokeWidth={2.5} />
                    <span>Copied</span>
                  </div>
                </div>
              )}
            </div>
          ))
        )}
      </main>

      {/* Footer Info Area */}
      <footer className="glass-footer flex items-center justify-between text-[10px] text-[var(--text-muted)]">
        <div className="flex items-center gap-1.5">
          <Keyboard size={12} />
          <span>Super+Alt+V</span>
        </div>
        <span>Click an item to paste</span>
      </footer>
    </div>
  );
}
