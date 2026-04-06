import { useEffect, useState, useRef } from "react";
import Database from "@tauri-apps/plugin-sql";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { Search, Trash2, Copy, Clock, Check, Keyboard, MousePointer2 } from "lucide-react";
import { toast, Toaster } from "react-hot-toast";

interface Clip {
  id: number;
  content: string;
  type: string;
  created_at: string;
}

export default function App() {
  const [clips, setClips] = useState<Clip[]>([]);
  const [search, setSearch] = useState("");
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const dbRef = useRef<Database | null>(null);

  useEffect(() => {
    let backendUnlisten: (() => void) | null = null;

    async function init() {
      try {
        const db = await Database.load("sqlite:clipboard.db");
        dbRef.current = db;
        
        await db.execute(`
          CREATE TABLE IF NOT EXISTS clips (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            content TEXT NOT NULL UNIQUE,
            type TEXT NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
          )
        `);

        fetchClips();

        // Test database with manual insert
        setTimeout(async () => {
          if (dbRef.current) {
            try {
              console.log("Testing manual database insert...");
              await dbRef.current.execute(
                "INSERT OR REPLACE INTO clips (content, type, created_at) VALUES ($1, $2, CURRENT_TIMESTAMP)",
                ["Test manual insert", "text"]
              );
              console.log("Manual insert successful, fetching...");
              fetchClips();
            } catch (err) {
              console.error("Manual insert error:", err);
            }
          }
        }, 2000);

        // Listen for updates from the Rust background watcher
        console.log("Setting up clipboard event listener...");
        backendUnlisten = await listen("clipboard-update", (event: { payload: string }) => {
          console.log("Received clipboard update in frontend:", event.payload);
          handleClipboardValue(event.payload);
        });

        console.log("Event listener setup complete");

        async function handleClipboardValue(value: string | null) {
          console.log("Handling clipboard value:", value);
          if (!value || !dbRef.current) return;
          const content = value.trim();
          if (!content) return;

          try {
            console.log("Inserting into database:", content);
            await dbRef.current.execute(
              "INSERT OR REPLACE INTO clips (content, type, created_at) VALUES ($1, $2, CURRENT_TIMESTAMP)",
              [content, "text"]
            );
            console.log("Inserted successfully, fetching clips...");
            fetchClips();
          } catch (err) {
            console.error("Database insert error:", err);
          }
        }
        console.log("Database initialized successfully");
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
    };
  }, []);

  const fetchClips = async () => {
    if (!dbRef.current) return;
    try {
      console.log("Fetching clips from database...");
      const result = await dbRef.current.select<Clip[]>(
        "SELECT * FROM clips ORDER BY created_at DESC LIMIT 50"
      );
      console.log("Fetched clips:", result);
      setClips(result);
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

  const copyAndPaste = async (content: string, id: number) => {
    console.log("copyAndPaste called with:", content);
    try {
      // Copy to clipboard first
      await navigator.clipboard.writeText(content);
      setCopiedId(id);
      console.log("Content copied to clipboard");
      
      // Show immediate feedback
      toast.success("Copied to clipboard", {
        icon: <Copy size={14} />,
        style: { background: "var(--ubuntu-orange)", color: "#fff", fontSize: "12px", borderRadius: "8px" },
      });
      
      // Try to paste immediately
      setTimeout(async () => {
        try {
          console.log("Attempting to invoke simulate_paste...");
          await invoke('simulate_paste');
          console.log("simulate_paste invoked successfully");
          toast.success("Pasted successfully", {
            icon: <Check size={14} />,
            style: { background: "var(--ubuntu-orange)", color: "#fff", fontSize: "12px", borderRadius: "8px" },
          });
          
          // Hide window immediately after successful paste
          setTimeout(async () => {
            try {
              await invoke('hide_window');
              console.log("Window hidden after paste (explicit)");
            } catch (err) {
              console.log("Failed to hide window:", err);
            }
          }, 300);
          
        } catch (err) {
          console.log("Paste simulation failed (expected on Wayland):", err);
          toast.error("Copied! Press Ctrl+V to paste", {
            style: { background: "var(--ubuntu-orange)", color: "#fff", fontSize: "12px", borderRadius: "8px" },
            duration: 3000,
          });
          
          // Hide window even if paste failed
          setTimeout(async () => {
            try {
              await invoke('hide_window');
              console.log("Window hidden after copy (explicit)");
            } catch (err) {
              console.log("Failed to hide window:", err);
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
    <div className="flex flex-col h-screen bg-[var(--bg-primary)] text-[var(--text-primary)] overflow-hidden font-sans select-none border border-[var(--border-color)] rounded-lg shadow-2xl">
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
                  <span>{new Date(clip.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                </div>
                <button
                  onClick={(e) => deleteClip(clip.id, e)}
                  className="p-1 hover:bg-red-500/10 rounded text-transparent group-hover:text-[var(--text-muted)] hover:group-hover:text-red-500 transition-all"
                >
                  <Trash2 size={12} />
                </button>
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
