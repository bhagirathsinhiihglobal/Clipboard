import { useEffect, useState, useRef } from "react";
import Database from "@tauri-apps/plugin-sql";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { Search, Trash2, Copy, Clock, Check, Keyboard, MousePointer2, Pin, RotateCcw } from "lucide-react";
import { toast, Toaster } from "react-hot-toast";

interface Clip {
  id: number;
  content: string;
  type: string;
  created_at: string;
  pinned: boolean;
}

export default function App() {
  const [clips, setClips] = useState<Clip[]>([]);
  const [search, setSearch] = useState("");
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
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

    // Handle clicks outside the app to close window
    const handleClickOutside = (event: MouseEvent) => {
      // Prevent event propagation issues
      event.stopPropagation();
      
      // Check if the click target is outside the app container
      if (appRef.current && !appRef.current.contains(event.target as Node)) {
        // Immediately close window on outside click
        invoke('hide_window').catch(() => {
          // Silent fail if window hide fails
        });
      }
    };

    // Add global click listener for outside clicks with capture phase
    document.addEventListener('click', handleClickOutside, true);

    // Handle system theme changes
    const handleThemeChange = (e: MediaQueryListEvent) => {
      setIsDarkMode(e.matches);
      // Force CSS variable update by triggering a re-render
      document.documentElement.setAttribute('data-theme', e.matches ? 'dark' : 'light');
    };

    // Listen for theme changes
    const themeMediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    themeMediaQuery.addEventListener('change', handleThemeChange);
    
    // Initialize theme attribute
    document.documentElement.setAttribute('data-theme', isDarkMode ? 'dark' : 'light');

    async function init() {
      console.log('Initializing app...');
      try {
        const db = await Database.load("sqlite:clipboard.db");
        dbRef.current = db;
        console.log('Database loaded successfully');
        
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
                
                // First try to insert
                try {
                  await dbRef.current.execute(`
                    INSERT INTO clips (content, type, created_at)
                    VALUES ($1, $2, CURRENT_TIMESTAMP)
                  `, [content, "text"]);
                  console.log('Insert successful');
                } catch (insertErr) {
                  console.log('Insert failed, trying update:', insertErr);
                  // If insert fails (duplicate), update existing
                  await dbRef.current.execute(`
                    UPDATE clips SET created_at = CURRENT_TIMESTAMP WHERE content = $1
                  `, [content]);
                  console.log('Update successful');
                }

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
      document.removeEventListener('click', handleClickOutside, true);
      themeMediaQuery.removeEventListener('change', handleThemeChange);
    };
  }, []);

  // Force re-render for time updates
  useEffect(() => {
    const timer = setInterval(() => {
      setTimeUpdate(prev => prev + 1); // This triggers re-render
    }, 10000); // Update every 10 seconds for better "Just now" accuracy

    return () => clearInterval(timer);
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
        "SELECT * FROM clips ORDER BY pinned DESC, CASE WHEN pinned = 1 THEN created_at END DESC, created_at DESC LIMIT 50"
      );
      console.log('Fetched clips:', result);
      setClips(result);
      
      // Cleanup old clips (keep only latest 500)
      await dbRef.current.execute(`
        DELETE FROM clips
        WHERE id NOT IN (
          SELECT id FROM clips
          ORDER BY pinned DESC, created_at DESC
          LIMIT 500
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
    <div ref={appRef} className="flex flex-col h-screen bg-[var(--bg-primary)] text-[var(--text-primary)] overflow-hidden font-sans select-none border border-[var(--border-color)] rounded-lg shadow-2xl">
      <Toaster position="bottom-center" />
      
      {isLoading && (
        <div className="absolute inset-0 bg-[var(--bg-primary)]/80 backdrop-blur-sm z-50 flex flex-col items-center justify-center space-y-4">
          <div className="w-8 h-8 border-4 border-[var(--ubuntu-orange)] border-t-transparent rounded-full animate-spin"></div>
          <p className="text-sm font-medium animate-pulse text-[var(--text-secondary)]">Initializing database...</p>
        </div>
      )}

      {error && (
        <div className="absolute inset-0 bg-[var(--bg-primary)] z-50 flex flex-col items-center justify-center p-6 text-center space-y-4">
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
      <div className="p-4 bg-[var(--bg-header)] border-b border-[var(--border-color)] space-y-3 shadow-sm">
        <div className="relative group">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)] group-focus-within:text-[var(--ubuntu-orange)] transition-colors" size={16} />
          <input
            type="text"
            placeholder="Search clipboard history..."
            className="w-full bg-[var(--bg-primary)] border border-[var(--border-color)] rounded-md py-2 pl-10 pr-4 text-sm focus:outline-none focus:border-[var(--ubuntu-orange)]/50 focus:ring-2 focus:ring-[var(--ubuntu-orange)]/10 transition-all placeholder:text-[var(--text-muted)] text-[var(--text-primary)]"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        {clips.length > 0 && (
          <div className="flex gap-2">
            <button
              onClick={clearDatabase}
              className="flex-1 bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 hover:border-red-500/50 rounded-md py-2 px-3 text-xs font-medium text-red-500 transition-all flex items-center justify-center gap-2"
            >
              <RotateCcw size={12} />
              <span>Clear All Data</span>
            </button>
            <button
              onClick={clearAll}
              className="flex-1 bg-[var(--bg-card)] hover:bg-red-500/10 border border-[var(--border-color)] hover:border-red-500/30 rounded-md py-2 px-3 text-xs font-medium text-[var(--text-secondary)] hover:text-red-500 transition-all flex items-center justify-center gap-2"
            >
              <RotateCcw size={12} />
              <span>Clear (keep pinned)</span>
            </button>
          </div>
        )}
      </div>

      {/* Clip List */}
      <div className="flex-1 overflow-y-auto custom-scrollbar p-3 space-y-2">
        {filteredClips.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center opacity-30 text-center px-8">
            <Copy size={48} className="mb-4 text-[var(--text-muted)] opacity-20" />
            <p className="text-sm font-medium text-[var(--text-secondary)]">Your clipboard history is empty</p>
            <p className="text-xs mt-1 text-[var(--text-muted)]">Everything you copy will appear here</p>
          </div>
        ) : (
          filteredClips.map((clip) => (
            <div
              key={clip.id}
              onClick={() => copyAndPaste(clip.content, clip.id)}
              className="group relative bg-[var(--bg-card)] hover:bg-[var(--bg-secondary)] border border-[var(--border-color)] rounded-md p-3 transition-all cursor-pointer hover:shadow-md active:scale-[0.98] clip-card"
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
                    className="p-1 hover:bg-[var(--ubuntu-orange)]/10 rounded text-transparent group-hover:text-[var(--text-muted)] hover:group-hover:text-[var(--ubuntu-orange)] transition-all"
                  >
                    <Pin size={12} fill={clip.pinned ? "currentColor" : "none"} />
                  </button>
                  <button
                    onClick={(e) => deleteClip(clip.id, e)}
                    className="p-1 hover:bg-red-500/10 rounded text-transparent group-hover:text-[var(--text-muted)] hover:group-hover:text-red-500 transition-all"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
              
              <p className="text-sm text-[var(--text-primary)] line-clamp-3 leading-relaxed font-normal break-words">
                {clip.content}
              </p>

              {copiedId === clip.id && (
                <div className="absolute inset-0 bg-[var(--ubuntu-orange)] shadow-inner flex items-center justify-center rounded-md animate-in fade-in zoom-in duration-200 z-10">
                  <div className="flex items-center gap-2 font-bold text-white uppercase tracking-wider text-xs">
                    <Check size={16} strokeWidth={3} />
                    <span>Copied</span>
                  </div>
                </div>
              )}
            </div>
          ))
        )}
      </div>

      {/* Footer Info Area */}
      <div className="px-4 py-2 bg-[var(--bg-footer)] border-t border-[var(--border-color)] flex items-center justify-between text-[9px] font-bold text-[var(--text-muted)] uppercase tracking-widest">
        <div className="flex items-center gap-1.5 grayscale opacity-70">
          <Keyboard size={12} />
          <span>Super+Alt+V</span>
        </div>
        <div className="flex items-center gap-1.5 grayscale opacity-70">
          <MousePointer2 size={10} />
          <span>Auto-Hide Enabled</span>
        </div>
      </div>
    </div>
  );
}
