import React, { useEffect, useRef, useState, useCallback } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { RefreshCw, Trash2, Search, Copy, ClipboardPaste, Type, Smartphone, ShieldCheck, KeyRound, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { toast } from 'sonner';
import { showIpcError, formatErrorMessage } from '@/lib/error-handler';
import {
  elevateTerminalSudo,
  getServerTerminalPassword,
  saveServerSudoPassword,
} from '@/lib/tauri-client';
import { MobileTerminalToolbar } from './MobileTerminalToolbar';
import { useSurfaceContextMenu } from '@/hooks/use-surface-context-menu';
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
  const [elevatingSudo, setElevatingSudo] = useState(false);
  const [sudoModalOpen, setSudoModalOpen] = useState(false);
  const [sudoPasswordInput, setSudoPasswordInput] = useState('');
  const [savingSudoPw, setSavingSudoPw] = useState(false);
  const contextMenuRef = useRef<HTMLDivElement>(null);

  const handleSwitchToRoot = async () => {
    if (!ptyIdRef.current) {
      toast.error('Terminal is not connected yet');
      return;
    }
    setElevatingSudo(true);
    try {
      const res = await elevateTerminalSudo(serverId, ptyIdRef.current);
      if (res.already_root) {
        toast.info('Already connected as root');
      } else if (res.used_stored_password) {
        toast.success('Elevating to root (sudo -i) using stored Keychain password');
      } else {
        toast.info('Sent sudo -i (no password stored — save a sudo password if prompted)');
      }
      xtermRef.current?.focus();
    } catch (err: any) {
      toast.error('Failed to run sudo -i', { description: err?.message || String(err) });
    } finally {
      setElevatingSudo(false);
    }
  };

  const handleCopyUserPassword = async () => {
    try {
      const pw = await getServerTerminalPassword(serverId);
      if (!pw) {
        setSudoModalOpen(true);
        toast.info('No SSH/sudo password stored yet — save one to OS Keychain');
        return;
      }
      await navigator.clipboard.writeText(pw);
      toast.success('Copied logged-in user SSH/sudo password to clipboard');
      xtermRef.current?.focus();
    } catch (err: any) {
      toast.error('Failed to read password', { description: err?.message || String(err) });
    }
  };

  const handleSaveSudoPassword = async () => {
    if (!sudoPasswordInput.trim()) {
      toast.error('Enter the sudo password');
      return;
    }
    setSavingSudoPw(true);
    try {
      await saveServerSudoPassword(serverId, sudoPasswordInput.trim());
      setSudoPasswordInput('');
      setSudoModalOpen(false);
      toast.success('Saved sudo password to OS Keychain');
      if (ptyIdRef.current) {
        await handleSwitchToRoot();
      }
    } catch (err: any) {
      toast.error('Failed to save sudo password', { description: err?.message || String(err) });
    } finally {
      setSavingSudoPw(false);
    }
  };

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
    if (!contextMenuRef.current) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (contextMenuRef.current && !contextMenuRef.current.contains(e.target as Node)) {
        // no-op; now handled by ContextMenuProvider
      }
    };
    window.addEventListener('mousedown', handleOutsideClick);
    return () => {
      window.removeEventListener('mousedown', handleOutsideClick);
    };
  }, []);

  // Surface-aware right-click context menu via global provider
  const { onContextMenu: onTerminalContextMenu } = useSurfaceContextMenu(
    'terminal',
    {
      onCopy: doCopy,
      onPaste: doPaste,
      onClear: doClear,
      onScrollToTop: () => xtermRef.current?.scrollToTop(),
      onScrollToBottom: () => xtermRef.current?.scrollToBottom(),
    },
    'Terminal',
  );

  const changeFontSize = useCallback((delta: number) => {
    setFontSize(prev => {
      const next = Math.max(8, Math.min(32, prev + delta));
      if (xtermRef.current) {
        xtermRef.current.options.fontSize = next;
        // Trigger a fit timeout to let DOM settle
        setTimeout(() => fitAddonRef.current?.fit(), 10);
      }
      return next;
    });
  }, []);

  const handleSearch = useCallback((e: React.FormEvent) => {
    e.preventDefault();
    if (searchQuery && searchAddonRef.current) {
      searchAddonRef.current.findNext(searchQuery);
    }
  }, [searchQuery]);

  // Handle Resize
  useEffect(() => {
    if (!isActive) return; // Don't try to fit hidden terminals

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
    
    // Also trigger a fit when it becomes active again
    handleResize();

    return () => {
      window.removeEventListener('resize', handleResize);
    };
  }, [isActive]);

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
          <span className="min-w-[20px] text-center select-none">{fontSize}</span>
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

        <Button
          variant="outline"
          size="sm"
          disabled={elevatingSudo}
          onClick={handleSwitchToRoot}
          title="Elevate terminal to root (sudo -i) automatically using stored Keychain password"
          className="h-7 px-2.5 text-[11px] gap-1.5 border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20 hover:text-amber-200"
        >
          {elevatingSudo ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
          <span>sudo -i (Root)</span>
        </Button>

        <Button
          variant="ghost"
          size="sm"
          onClick={handleCopyUserPassword}
          title="Copy logged-in user's SSH / sudo password from OS Keychain (or set one)"
          className="h-7 px-2 text-[11px] gap-1 text-muted-foreground hover:text-foreground"
        >
          <KeyRound className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Copy Password</span>
        </Button>

        <Button
          variant="ghost"
          size="sm"
          onClick={() => setSudoModalOpen(true)}
          title="Save or update sudo password in OS Keychain"
          className="h-7 px-2 text-[11px] text-muted-foreground hover:text-foreground hidden md:inline-flex"
        >
          Set Sudo PW
        </Button>

        <div className="flex-1" />

        <form onSubmit={handleSearch} className="flex items-center relative">
          <Search className="h-3.5 w-3.5 absolute left-2 text-muted-foreground" />
          <Input 
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder="Search output..." 
            className="h-7 w-48 pl-7 text-xs bg-black/50 border-white/10"
          />
        </form>
      </div>

      {/* Terminal Viewport */}
      <div 
        className="flex-1 w-full relative overflow-hidden" 
        ref={terminalRef}
        onClick={() => xtermRef.current?.focus()}
        onContextMenu={onTerminalContextMenu}
      />


      {/* Mobile/Touch Terminal Auxiliary Soft-Keys Bar */}
      {showSoftKeys && (
        <MobileTerminalToolbar onSendKey={handleSendKey} />
      )}

      {/* Set / Update Sudo Password Modal */}
      <Dialog open={sudoModalOpen} onOpenChange={setSudoModalOpen}>
        <DialogContent className="sm:max-w-md bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <KeyRound className="w-4 h-4 text-amber-400" />
              Save Server Sudo Password
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              If you connect via SSH key (no SSH password), save your deploy user&apos;s sudo password once in OS Keychain so <code>sudo -i (Root)</code> works in 1 click.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 text-xs">
            <label className="font-medium text-foreground">Sudo Password</label>
            <Input
              type="password"
              value={sudoPasswordInput}
              onChange={(e) => setSudoPasswordInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleSaveSudoPassword();
              }}
              placeholder="Enter sudo password for this server..."
              className="h-8 text-xs font-mono bg-background"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setSudoModalOpen(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={savingSudoPw || !sudoPasswordInput.trim()}
              onClick={handleSaveSudoPassword}
              className="bg-amber-600 hover:bg-amber-500 text-white gap-1.5"
            >
              {savingSudoPw && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Save &amp; Switch to Root
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};
