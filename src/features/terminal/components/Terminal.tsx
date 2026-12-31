import React, { useEffect, useRef, useState, useCallback } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { RefreshCw, Trash2, Search, Copy, ClipboardPaste, CheckSquare, Type, Smartphone, Zap, ChevronUp, ChevronDown, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from 'sonner';
import { cn } from 'cn';
import { showIpcError, formatErrorMessage } from '@/lib/error-handler';
import { MobileTerminalToolbar } from './MobileTerminalToolbar';
import '@xterm/xterm/css/xterm.css';

interface TerminalProps {
  serverId: string;
  onClose?: () => void;
  isActive?: boolean;
  onStatusChange?: (status: 'connected' | 'reconnecting' | 'disconnected') => void;
}

interface TerminalDataEvent {
  pty_id: string;
  data_base64: string;
}

interface TerminalStatusEvent {
  pty_id: string;
}

interface QuickSnippet {
  label: string;
  category: 'APT & Repair' | 'Mail Server' | 'System';
  command: string;
}

const TERMINAL_SNIPPETS: QuickSnippet[] = [
  {
    label: 'Inspect APT / DPKG Locks',
    category: 'APT & Repair',
    command: 'sudo fuser -v /var/lib/dpkg/lock-frontend /var/lib/apt/lists/lock /var/cache/apt/archives/lock 2>&1; ps -eo pid,etime,cmd | grep -E "apt|dpkg|unattended" | grep -v grep',
  },
  {
    label: 'Repair Interrupted DPKG',
    category: 'APT & Repair',
    command: 'sudo dpkg --configure -a && sudo apt-get -f install -y',
  },
  {
    label: 'Mail Services Status',
    category: 'Mail Server',
    command: 'sudo systemctl status postfix dovecot opendkim --no-pager -l',
  },
  {
    label: 'Mail Queue & Recent Logs',
    category: 'Mail Server',
    command: 'mailq && sudo tail -n 35 /var/log/mail.log',
  },
  {
    label: 'Check Mail Ports (25/465/587/993)',
    category: 'Mail Server',
    command: 'sudo ss -tulpn | grep -E ":(25|465|587|993)\\b"',
  },
  {
    label: 'Disk Usage & Large Folders',
    category: 'System',
    command: 'df -h && sudo du -sh /var/log /var/mail /var/cache/apt 2>/dev/null',
  },
  {
    label: 'Memory & Top Processes',
    category: 'System',
    command: 'free -h && ps aux --sort=-%mem | head -n 12',
  },
  {
    label: 'PM2 Processes',
    category: 'System',
    command: 'pm2 status',
  },
];

export const Terminal: React.FC<TerminalProps> = ({ serverId, isActive = true, onStatusChange }) => {
  const terminalRef = useRef<HTMLDivElement>(null);
  const xtermRef = useRef<XTerm | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const searchAddonRef = useRef<SearchAddon | null>(null);
  const ptyIdRef = useRef<string | null>(null);
  const unlistenDataRef = useRef<UnlistenFn | null>(null);
  const unlistenClosedRef = useRef<UnlistenFn | null>(null);
  const unlistenDisconnectedRef = useRef<UnlistenFn | null>(null);

  const [fontSize, setFontSize] = useState<number>(14);
  const [searchQuery, setSearchQuery] = useState('');
  const [showSoftKeys, setShowSoftKeys] = useState(true);
  const [showSnippets, setShowSnippets] = useState(false);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    hasSelection: boolean;
  } | null>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const snippetsMenuRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const handleSendKey = (str: string) => {
    if (!ptyIdRef.current) return;
    const encoder = new TextEncoder();
    const bytes = encoder.encode(str);
    invoke('write_terminal', {
      sessionId: ptyIdRef.current,
      data: Array.from(bytes),
    }).catch(() => {});
    xtermRef.current?.focus();
  };

  // Initialize terminal
  useEffect(() => {
    if (!terminalRef.current) return;

    // 1. Create XTerm instance
    const term = new XTerm({
      cursorBlink: true,
      fontFamily: 'Consolas, "Courier New", monospace',
      fontSize: 14,
      theme: {
        background: '#0a0a0a',
        foreground: '#f8f8f2',
      },
    });
    xtermRef.current = term;

    // 2. Load Addons
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    fitAddonRef.current = fitAddon;

    const searchAddon = new SearchAddon();
    term.loadAddon(searchAddon);
    searchAddonRef.current = searchAddon;

    // 2.5 Attach Key Handler for seamless Ctrl+C, Ctrl+V, Shift+Insert, Ctrl+Insert
    term.attachCustomKeyEventHandler((event: KeyboardEvent) => {
      const isCtrlOrMeta = event.ctrlKey || event.metaKey;

      // Handle Copy: Ctrl+C / Ctrl+Shift+C / Cmd+C / Ctrl+Insert
      if (
        (isCtrlOrMeta && (event.key === 'c' || event.key === 'C')) ||
        (event.ctrlKey && event.key === 'Insert')
      ) {
        if (term.hasSelection()) {
          if (event.type === 'keydown') {
            const selection = term.getSelection();
            if (selection) {
              navigator.clipboard.writeText(selection).catch((err) => {
                console.warn('Failed to copy to clipboard:', err);
              });
            }
          }
          event.preventDefault();
          return false; // Prevent xterm from sending \x03 (SIGINT) when copying text
        }

        // If Shift is pressed (e.g. Ctrl+Shift+C) with no selection, don't SIGINT
        if (event.shiftKey) {
          event.preventDefault();
          return false;
        }

        // When NO text is selected, let xterm send \x03 (SIGINT) to cancel running command
        return true;
      }

      // Handle Paste: Ctrl+V / Ctrl+Shift+V / Cmd+V / Shift+Insert
      if (
        (isCtrlOrMeta && (event.key === 'v' || event.key === 'V')) ||
        (event.shiftKey && event.key === 'Insert')
      ) {
        if (event.type === 'keydown') {
          navigator.clipboard.readText().then((clipText) => {
            if (clipText && xtermRef.current) {
              xtermRef.current.paste(clipText);
            }
          }).catch((err) => {
            console.warn('Failed to read from clipboard:', err);
          });
        }
        event.preventDefault();
        return false; // Prevent xterm from sending raw \x16 character
      }

      // Handle Find: Ctrl+F / Cmd+F focuses terminal search bar
      if (isCtrlOrMeta && (event.key === 'f' || event.key === 'F')) {
        if (event.type === 'keydown') {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        }
        event.preventDefault();
        return false;
      }

      return true;
    });

    // 3. Open terminal in DOM container
    term.open(terminalRef.current);
    
    // Initial fit
    // Use a small timeout to ensure DOM has rendered its actual dimensions
    setTimeout(() => {
      if (xtermRef.current && fitAddonRef.current) {
        fitAddonRef.current.fit();
        startSession();
      }
    }, 10);

    const startSession = async () => {
      onStatusChange?.('reconnecting');
      try {
        const cols = term.cols || 80;
        const rows = term.rows || 24;

        // 4. Connect to backend PTY
        const ptyId = await invoke<string>('open_terminal', {
          serverId,
          cols,
          rows,
        });
        ptyIdRef.current = ptyId;
        onStatusChange?.('connected');

        // 5. Setup Event Listeners
        unlistenDataRef.current = await listen<TerminalDataEvent>(
          `terminal://data:${ptyId}`,
          (event) => {
            // Decode base64 to Uint8Array and write to terminal
            const binaryString = atob(event.payload.data_base64);
            const bytes = new Uint8Array(binaryString.length);
            for (let i = 0; i < binaryString.length; i++) {
              bytes[i] = binaryString.charCodeAt(i);
            }
            term.write(bytes);
          }
        );

        const handleTeardown = () => {
          onStatusChange?.('disconnected');
          term.write('\r\n\x1b[31m[Session Closed]\x1b[0m\r\n');
          // We let the user see the disconnected state instead of auto-closing
        };

        unlistenClosedRef.current = await listen<TerminalStatusEvent>(
          `terminal://closed:${ptyId}`,
          handleTeardown
        );

        unlistenDisconnectedRef.current = await listen<TerminalStatusEvent>(
          `terminal://disconnected:${ptyId}`,
          handleTeardown
        );

        // 6. Pipe user input to backend
        term.onData(async (data) => {
          if (!ptyIdRef.current) return;
          // Encode string to utf-8 bytes
          const encoder = new TextEncoder();
          const bytes = encoder.encode(data);
          // Tauri IPC can pass byte arrays (Vec<u8> maps to numeric array in JS)
          await invoke('write_terminal', {
            sessionId: ptyIdRef.current,
            data: Array.from(bytes), 
          });
        });

      } catch (err) {
        showIpcError(err, { action: 'Start Terminal Session' });
        term.write(`\r\n\x1b[31mError starting session: ${formatErrorMessage(err)}\x1b[0m\r\n`);
      }
    };

    // Cleanup on unmount
    return () => {
      const ptyId = ptyIdRef.current;
      if (ptyId) {
        invoke('close_terminal', { sessionId: ptyId }).catch(() => {});
      }
      
      unlistenDataRef.current?.();
      unlistenClosedRef.current?.();
      unlistenDisconnectedRef.current?.();
      
      term.dispose();
    };
  }, [serverId]); // Only run once per serverId mount

  const doReconnect = useCallback(() => {
    if (!xtermRef.current) return;
    
    // Close old session
    if (ptyIdRef.current) {
      invoke('close_terminal', { sessionId: ptyIdRef.current }).catch(() => {});
    }
    unlistenDataRef.current?.();
    unlistenClosedRef.current?.();
    unlistenDisconnectedRef.current?.();
    ptyIdRef.current = null;

    // Reset terminal state
    xtermRef.current.clear();
    xtermRef.current.write('\x1b[2J\x1b[0;0H'); // full ANSI clear and cursor home
    onStatusChange?.('reconnecting');

    // Start fresh
    const startSession = async () => {
      try {
        const term = xtermRef.current!;
        const cols = term.cols || 80;
        const rows = term.rows || 24;

        const ptyId = await invoke<string>('open_terminal', { serverId, cols, rows });
        ptyIdRef.current = ptyId;
        onStatusChange?.('connected');

        unlistenDataRef.current = await listen<TerminalDataEvent>(
          `terminal://data:${ptyId}`,
          (event) => {
            const binaryString = atob(event.payload.data_base64);
            const bytes = new Uint8Array(binaryString.length);
            for (let i = 0; i < binaryString.length; i++) {
              bytes[i] = binaryString.charCodeAt(i);
            }
            term.write(bytes);
          }
        );

        const handleTeardown = () => {
          onStatusChange?.('disconnected');
          term.write('\r\n\x1b[31m[Session Closed]\x1b[0m\r\n');
        };

        unlistenClosedRef.current = await listen<TerminalStatusEvent>(`terminal://closed:${ptyId}`, handleTeardown);
        unlistenDisconnectedRef.current = await listen<TerminalStatusEvent>(`terminal://disconnected:${ptyId}`, handleTeardown);

      } catch (err) {
        showIpcError(err, { action: 'Reconnect Terminal Session' });
        xtermRef.current?.write(`\r\n\x1b[31mError starting session: ${formatErrorMessage(err)}\x1b[0m\r\n`);
        onStatusChange?.('disconnected');
      }
    };
    startSession();
  }, [serverId, onStatusChange]);

  const doClear = useCallback(() => {
    xtermRef.current?.clear();
  }, []);

  const doCopy = useCallback(() => {
    if (xtermRef.current) {
      const selection = xtermRef.current.getSelection();
      if (selection) {
        navigator.clipboard.writeText(selection).then(() => {
          toast.success('Selection copied to clipboard', { duration: 1500 });
        }).catch(() => {
          toast.error('Failed to copy selection');
        });
      } else {
        toast.info('Highlight text in the terminal first to copy', { duration: 2000 });
      }
    }
  }, []);

  const doPaste = useCallback(() => {
    navigator.clipboard.readText().then((text) => {
      if (text && xtermRef.current) {
        xtermRef.current.paste(text);
        xtermRef.current.focus();
        toast.success('Pasted clipboard content', { duration: 1500 });
      } else if (!text) {
        toast.info('Clipboard is empty', { duration: 1500 });
      }
    }).catch(() => {
      toast.error('Failed to read clipboard');
    });
  }, []);

  // Close custom context menu on outside click or Escape key
  useEffect(() => {
    if (!contextMenu) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (contextMenuRef.current && !contextMenuRef.current.contains(e.target as Node)) {
        setContextMenu(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    window.addEventListener('mousedown', handleOutsideClick);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handleOutsideClick);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [contextMenu]);

  // Close snippets popover on outside click or Escape key
  useEffect(() => {
    if (!showSnippets) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (snippetsMenuRef.current && !snippetsMenuRef.current.contains(e.target as Node)) {
        setShowSnippets(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowSnippets(false);
    };
    window.addEventListener('mousedown', handleOutsideClick);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handleOutsideClick);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [showSnippets]);

  const changeFontSize = useCallback((delta: number) => {
    setFontSize(prev => {
      const next = Math.max(8, Math.min(32, prev + delta));
      if (xtermRef.current) {
        xtermRef.current.options.fontSize = next;
        setTimeout(() => fitAddonRef.current?.fit(), 10);
      }
      return next;
    });
  }, []);

  const resetFontSize = useCallback(() => {
    setFontSize(14);
    if (xtermRef.current) {
      xtermRef.current.options.fontSize = 14;
      setTimeout(() => fitAddonRef.current?.fit(), 10);
    }
  }, []);

  const handleSearch = useCallback((e: React.FormEvent) => {
    e.preventDefault();
    if (searchQuery && searchAddonRef.current) {
      searchAddonRef.current.findNext(searchQuery);
    }
  }, [searchQuery]);

  const handleSearchPrev = useCallback(() => {
    if (searchQuery && searchAddonRef.current) {
      searchAddonRef.current.findPrevious(searchQuery);
    }
  }, [searchQuery]);

  const handleSearchNext = useCallback(() => {
    if (searchQuery && searchAddonRef.current) {
      searchAddonRef.current.findNext(searchQuery);
    }
  }, [searchQuery]);

  const runSnippet = useCallback((snippet: QuickSnippet) => {
    if (!ptyIdRef.current) {
      toast.error('Terminal session is not connected');
      return;
    }
    handleSendKey(`${snippet.command}\r`);
    setShowSnippets(false);
    toast.success(`Ran: ${snippet.label}`, { duration: 1500 });
  }, []);

  // Handle Resize (window resize + container ResizeObserver)
  useEffect(() => {
    if (!isActive) return;

    const handleResize = () => {
      if (!fitAddonRef.current || !xtermRef.current || !ptyIdRef.current) return;
      try {
        fitAddonRef.current.fit();
        const term = xtermRef.current;
        invoke('resize_terminal', {
          sessionId: ptyIdRef.current,
          cols: term.cols || 80,
          rows: term.rows || 24,
        }).catch(() => {});
      } catch {
        // fit() can throw if container is hidden/0px
      }
    };

    window.addEventListener('resize', handleResize);
    const observer = new ResizeObserver(() => handleResize());
    if (terminalRef.current) {
      observer.observe(terminalRef.current);
    }

    handleResize();

    return () => {
      window.removeEventListener('resize', handleResize);
      observer.disconnect();
    };
  }, [isActive, showSoftKeys]);

  return (
    <div className="flex flex-col w-full h-full overflow-hidden bg-[#0a0a0a]">
      {/* Terminal Toolbar */}
      <div className="flex items-center gap-2 p-2 border-b border-white/10 bg-black/40 text-muted-foreground text-xs">
        <Button variant="ghost" size="icon" onClick={doReconnect} title="Reconnect" className="h-7 w-7 text-muted-foreground hover:text-foreground">
          <RefreshCw className="h-4 w-4" />
        </Button>
        <Button variant="ghost" size="icon" onClick={doClear} title="Clear Terminal (Ctrl+L)" className="h-7 w-7 text-muted-foreground hover:text-foreground">
          <Trash2 className="h-4 w-4" />
        </Button>
        
        <div className="w-px h-4 bg-white/10 mx-1" />
        
        <Button variant="ghost" size="icon" onClick={doCopy} title="Copy Selection (Ctrl+C)" className="h-7 w-7 text-muted-foreground hover:text-foreground">
          <Copy className="h-4 w-4" />
        </Button>
        <Button variant="ghost" size="icon" onClick={doPaste} title="Paste Clipboard (Ctrl+V)" className="h-7 w-7 text-muted-foreground hover:text-foreground">
          <ClipboardPaste className="h-4 w-4" />
        </Button>
        
        <div className="w-px h-4 bg-white/10 mx-1" />

        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon" onClick={() => changeFontSize(-1)} title="Decrease Font Size" className="h-7 w-7 text-muted-foreground hover:text-foreground">
            <Type className="h-3 w-3" />
          </Button>
          <button
            type="button"
            onClick={resetFontSize}
            title="Reset Font Size (14px)"
            className="min-w-[24px] px-1 h-6 rounded text-center select-none hover:bg-white/10 hover:text-foreground transition-colors cursor-pointer tabular-nums"
          >
            {fontSize}
          </button>
          <Button variant="ghost" size="icon" onClick={() => changeFontSize(1)} title="Increase Font Size" className="h-7 w-7 text-muted-foreground hover:text-foreground">
            <Type className="h-4 w-4" />
          </Button>
          <Button 
            variant="ghost" 
            size="icon" 
            onClick={() => setShowSoftKeys(p => !p)} 
            title={showSoftKeys ? "Hide Mobile Key Bar" : "Show Mobile Key Bar"} 
            className={`h-7 w-7 ${showSoftKeys ? 'text-primary bg-white/10' : 'text-muted-foreground hover:text-foreground'}`}
          >
            <Smartphone className="h-4 w-4" />
          </Button>
        </div>

        <div className="w-px h-4 bg-white/10 mx-1" />

        {/* Quick VPS & Mail Command Snippets */}
        <div className="relative" ref={snippetsMenuRef}>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setShowSnippets((p) => !p)}
            title="Quick Server & Mail Commands"
            className={cn(
              'h-7 px-2.5 text-xs gap-1.5',
              showSnippets ? 'text-primary bg-white/10' : 'text-muted-foreground hover:text-foreground'
            )}
          >
            <Zap className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Snippets</span>
          </Button>

          {showSnippets && (
            <div className="absolute left-0 top-9 z-50 w-80 max-h-96 overflow-y-auto bg-zinc-950/95 backdrop-blur-md border border-zinc-800 rounded-xl shadow-2xl p-1.5 text-xs text-zinc-200">
              {(['APT & Repair', 'Mail Server', 'System'] as const).map((cat) => (
                <div key={cat} className="mb-1.5 last:mb-0">
                  <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                    {cat}
                  </div>
                  {TERMINAL_SNIPPETS.filter((s) => s.category === cat).map((snippet) => (
                    <button
                      key={snippet.label}
                      type="button"
                      onClick={() => runSnippet(snippet)}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-zinc-800/90 transition-colors cursor-pointer group"
                    >
                      <div className="font-medium text-zinc-100 group-hover:text-white">
                        {snippet.label}
                      </div>
                      <div className="text-[10px] font-mono text-zinc-500 truncate">
                        {snippet.command}
                      </div>
                    </button>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex-1" />

        <form onSubmit={handleSearch} className="flex items-center gap-1">
          <div className="relative flex items-center">
            <Search className="h-3.5 w-3.5 absolute left-2 text-muted-foreground pointer-events-none" />
            <Input
              ref={searchInputRef}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search (Ctrl+F)..."
              className="h-7 w-40 sm:w-48 pl-7 pr-6 text-xs bg-black/50 border-white/10"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                title="Clear search"
                className="absolute right-1.5 text-muted-foreground hover:text-foreground cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
          {searchQuery && (
            <div className="flex items-center">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={handleSearchPrev}
                title="Previous match"
                className="h-7 w-6 text-muted-foreground hover:text-foreground"
              >
                <ChevronUp className="h-3.5 w-3.5" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={handleSearchNext}
                title="Next match"
                className="h-7 w-6 text-muted-foreground hover:text-foreground"
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </Button>
            </div>
          )}
        </form>
      </div>

      {/* Terminal Viewport */}
      <div 
        className="flex-1 w-full relative overflow-hidden" 
        ref={terminalRef}
        onClick={() => xtermRef.current?.focus()}
        onContextMenu={(e) => {
          e.preventDefault();
          if (!xtermRef.current) return;
          setContextMenu({
            x: e.clientX,
            y: e.clientY,
            hasSelection: xtermRef.current.hasSelection(),
          });
        }}
      />

      {/* Sleek Custom Terminal Context Menu */}
      {contextMenu && (
        <div
          ref={contextMenuRef}
          className="fixed z-50 min-w-[170px] bg-zinc-950/95 backdrop-blur-md border border-zinc-800 rounded-lg shadow-2xl p-1 text-xs text-zinc-200 animate-in fade-in zoom-in-95 duration-100"
          style={{
            top: Math.min(contextMenu.y, window.innerHeight - 170),
            left: Math.min(contextMenu.x, window.innerWidth - 190),
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            disabled={!contextMenu.hasSelection}
            onClick={() => {
              const selection = xtermRef.current?.getSelection();
              if (selection) {
                navigator.clipboard.writeText(selection);
                toast.success('Copied to clipboard', { duration: 1500 });
              }
              setContextMenu(null);
              xtermRef.current?.focus();
            }}
            className={cn(
              "w-full flex items-center justify-between px-2.5 py-1.5 rounded text-left transition-colors",
              contextMenu.hasSelection
                ? "hover:bg-zinc-800 text-zinc-100 cursor-pointer"
                : "text-zinc-500 cursor-not-allowed opacity-50"
            )}
          >
            <div className="flex items-center gap-2">
              <Copy className="w-3.5 h-3.5" />
              <span>Copy</span>
            </div>
            <kbd className="text-[10px] font-mono text-zinc-400">Ctrl+C</kbd>
          </button>

          <button
            type="button"
            onClick={() => {
              navigator.clipboard.readText().then((text) => {
                if (text && xtermRef.current) {
                  xtermRef.current.paste(text);
                }
              }).catch(() => {});
              setContextMenu(null);
              xtermRef.current?.focus();
            }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 rounded text-left hover:bg-zinc-800 text-zinc-100 cursor-pointer transition-colors"
          >
            <div className="flex items-center gap-2">
              <ClipboardPaste className="w-3.5 h-3.5" />
              <span>Paste</span>
            </div>
            <kbd className="text-[10px] font-mono text-zinc-400">Ctrl+V</kbd>
          </button>

          <div className="h-px bg-zinc-800 my-1" />

          <button
            type="button"
            onClick={() => {
              xtermRef.current?.selectAll();
              setContextMenu(null);
            }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 rounded text-left hover:bg-zinc-800 text-zinc-100 cursor-pointer transition-colors"
          >
            <div className="flex items-center gap-2">
              <CheckSquare className="w-3.5 h-3.5" />
              <span>Select All</span>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              doClear();
              setContextMenu(null);
              xtermRef.current?.focus();
            }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 rounded text-left hover:bg-zinc-800 text-zinc-100 cursor-pointer transition-colors"
          >
            <div className="flex items-center gap-2">
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear Terminal</span>
            </div>
            <kbd className="text-[10px] font-mono text-zinc-400">Ctrl+L</kbd>
          </button>
        </div>
      )}

      {/* Mobile/Touch Terminal Auxiliary Soft-Keys Bar */}
      {showSoftKeys && (
        <MobileTerminalToolbar onSendKey={handleSendKey} />
      )}
    </div>
  );
};
