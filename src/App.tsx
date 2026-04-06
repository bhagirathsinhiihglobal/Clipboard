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
        style: { background: "#333", color: "#fff", fontSize: "12px" },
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
      toast.success("Copied! Pasting...", {
        icon: "📋",
        style: { background: "#E95420", color: "#fff", fontSize: "12px" },
      });
      
      // Try to paste immediately
      setTimeout(async () => {
        try {
          console.log("Attempting to invoke simulate_paste...");
          await invoke('simulate_paste');
          console.log("simulate_paste invoked successfully");
          toast.success("Pasted successfully", {
            icon: "✅",
            style: { background: "#E95420", color: "#fff", fontSize: "12px" },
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
            style: { background: "#E95420", color: "#fff", fontSize: "12px" },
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
        style: { background: "#dc2626", color: "#fff", fontSize: "12px" },
      });
    }
  };

  const filteredClips = clips.filter((clip) =>
    clip.content.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="flex flex-col h-screen bg-[#2c2c2c] text-slate-200 overflow-hidden font-sans select-none border border-white/5 rounded-lg shadow-2xl">
      <Toaster position="bottom-center" />
      
      {isLoading && (
        <div className="absolute inset-0 bg-[#2c2c2c]/80 backdrop-blur-sm z-50 flex flex-col items-center justify-center space-y-4">
          <div className="w-8 h-8 border-4 border-[#E95420] border-t-transparent rounded-full animate-spin"></div>
          <p className="text-sm font-medium animate-pulse">Initializing database...</p>
        </div>
      )}

      {error && (
        <div className="absolute inset-0 bg-[#2c2c2c] z-50 flex flex-col items-center justify-center p-6 text-center space-y-4">
          <Trash2 size={48} className="text-red-500 mb-2" />
          <h2 className="text-lg font-bold text-white">Initialization Failed</h2>
          <p className="text-sm text-slate-400 max-w-xs">{error}</p>
          <button 
            onClick={() => window.location.reload()}
            className="px-4 py-2 bg-[#E95420] hover:bg-[#F3815D] text-white rounded-md text-sm font-bold transition-all"
          >
            Retry
          </button>
        </div>
      )}
      
      {/* Search Header */}
      <div className="p-4 bg-[#3d3d3d] border-b border-white/5 space-y-3 shadow-md">
        <div className="relative group">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 group-focus-within:text-[#E95420] transition-colors" size={16} />
          <input
            type="text"
            placeholder="Search clipboard history..."
            className="w-full bg-[#242424] border border-white/10 rounded-md py-2 pl-10 pr-4 text-sm focus:outline-none focus:border-[#E95420]/50 focus:ring-1 focus:ring-[#E95420]/20 transition-all placeholder:text-slate-600"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      {/* Clip List */}
      <div className="flex-1 overflow-y-auto custom-scrollbar p-3 space-y-2">
        {filteredClips.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center opacity-30 text-center px-8">
            <Copy size={48} className="mb-4 text-slate-400" />
            <p className="text-sm">Your clipboard history is empty</p>
            <p className="text-xs mt-1 italic">Everything you copy will appear here</p>
          </div>
        ) : (
          filteredClips.map((clip) => (
            <div
              key={clip.id}
              onClick={() => copyAndPaste(clip.content, clip.id)}
              className="group relative bg-[#383838] hover:bg-[#454545] border border-white/5 rounded-md p-3 transition-all cursor-pointer hover:shadow-lg active:scale-[0.98]"
            >
              <div className="flex justify-between items-start mb-2">
                <div className="flex items-center gap-2 text-[10px] text-slate-500 font-semibold tracking-wider">
                  <Clock size={10} />
                  <span>{new Date(clip.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                </div>
                <button
                  onClick={(e) => deleteClip(clip.id, e)}
                  className="p-1 hover:bg-red-500/20 rounded text-transparent group-hover:text-slate-500 hover:group-hover:text-red-400 transition-all"
                >
                  <Trash2 size={12} />
                </button>
              </div>
              
              <p className="text-sm text-slate-200 line-clamp-3 leading-relaxed font-medium break-words">
                {clip.content}
              </p>

              {copiedId === clip.id && (
                <div className="absolute inset-0 bg-[#E95420]/90 backdrop-blur-sm flex items-center justify-center rounded-md animate-in fade-in zoom-in duration-200">
                  <div className="flex items-center gap-2 font-bold text-white uppercase tracking-tighter">
                    <Check size={18} />
                    <span>Copied!</span>
                  </div>
                </div>
              )}
            </div>
          ))
        )}
      </div>

      {/* Footer Info Area */}
      <div className="px-4 py-2.5 bg-black/20 border-t border-white/5 flex items-center justify-between text-[10px] font-bold text-slate-600 uppercase tracking-widest">
        <div className="flex items-center gap-1.5">
          <Keyboard size={12} />
          <span>Super+Alt+V</span>
        </div>
        <div className="flex items-center gap-1.5">
          <MousePointer2 size={10} />
          <span>Click to Copy & Auto-Hide</span>
        </div>
      </div>
    </div>
  );
}
