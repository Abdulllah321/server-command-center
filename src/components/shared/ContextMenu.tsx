import React, {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useCallback,
} from 'react';
import { createPortal } from 'react-dom';
import {
  Copy,
  Clipboard,
  Search,
  ExternalLink,
  WrapText,
  ScanText,
  FileText,
  CheckSquare,
  Hash,
  Download,
  X,
} from 'lucide-react';
import { toast } from 'sonner';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ContextMenuItem {
  id: string;
  label: string;
  icon?: React.ReactNode;
  shortcut?: string;
  onClick: () => void;
  variant?: 'default' | 'danger' | 'primary';
  disabled?: boolean;
}

export interface ContextMenuSection {
  items: ContextMenuItem[];
  separator?: boolean; // show separator after this section
}

interface ContextMenuState {
  visible: boolean;
  x: number;
  y: number;
  sections: ContextMenuSection[];
  title?: string;
}

interface ContextMenuContextValue {
  open: (params: {
    x: number;
    y: number;
    sections: ContextMenuSection[];
    title?: string;
  }) => void;
  close: () => void;
}

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------

const ContextMenuCtx = createContext<ContextMenuContextValue>({
  open: () => {},
  close: () => {},
});

export function useContextMenu() {
  return useContext(ContextMenuCtx);
}

// ---------------------------------------------------------------------------
// Helpers – build standard clipboard sections from selected text / element
// ---------------------------------------------------------------------------

function getSelectedText(): string {
  return window.getSelection()?.toString().trim() ?? '';
}

function buildClipboardSections(
  selectedText: string,
  targetEl: HTMLElement | null,
): ContextMenuSection[] {
  const sections: ContextMenuSection[] = [];

  // --- Selection-based actions ---
  if (selectedText) {
    const selItems: ContextMenuItem[] = [
      {
        id: 'copy-selection',
        label: 'Copy selection',
        icon: <Copy className="w-3.5 h-3.5" />,
        shortcut: 'Ctrl+C',
        onClick: () => {
          navigator.clipboard.writeText(selectedText).then(() =>
            toast.success('Copied to clipboard'),
          );
        },
      },
    ];

    // If it looks like a URL, offer open/copy-url
    if (/^https?:\/\//i.test(selectedText) || /^www\./i.test(selectedText)) {
      selItems.push({
        id: 'open-url',
        label: 'Open URL in browser',
        icon: <ExternalLink className="w-3.5 h-3.5" />,
        onClick: () => window.open(selectedText.startsWith('http') ? selectedText : `https://${selectedText}`, '_blank'),
      });
    }

    // If it looks like an IP or hostname, offer copy
    if (/^[\d.]+$/.test(selectedText) || /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(selectedText)) {
      selItems.push({
        id: 'copy-host',
        label: 'Copy host / IP',
        icon: <Copy className="w-3.5 h-3.5" />,
        onClick: () => {
          navigator.clipboard.writeText(selectedText).then(() =>
            toast.success(`Copied: ${selectedText}`),
          );
        },
      });
    }

    // Search selected text
    selItems.push({
      id: 'search-selection',
      label: `Search for "${selectedText.slice(0, 24)}${selectedText.length > 24 ? '…' : ''}"`,
      icon: <Search className="w-3.5 h-3.5" />,
      onClick: () => {
        window.open(`https://www.google.com/search?q=${encodeURIComponent(selectedText)}`, '_blank');
      },
    });

    sections.push({ items: selItems, separator: true });
  }

  // --- Container-based actions (logs, code blocks, pre tags) ---
  const containerEl = targetEl?.closest(
    'pre, code, [data-log-container], [class*="font-mono"], [class*="log-line"], textarea, .xterm-screen',
  ) as HTMLElement | null;

  const containerItems: ContextMenuItem[] = [];

  if (containerEl) {
    // Copy all visible text in the container
    const rawText = containerEl.innerText ?? containerEl.textContent ?? '';
    if (rawText.trim()) {
      containerItems.push({
        id: 'copy-container',
        label: 'Copy all text from block',
        icon: <FileText className="w-3.5 h-3.5" />,
        onClick: () => {
          navigator.clipboard.writeText(rawText.trim()).then(() =>
            toast.success('Block text copied to clipboard'),
          );
        },
      });
    }
  }

  // --- Input / editable element actions ---
  const inputEl = targetEl?.closest('input, textarea') as HTMLInputElement | HTMLTextAreaElement | null;
  if (inputEl && !inputEl.readOnly) {
    containerItems.push(
      {
        id: 'paste',
        label: 'Paste',
        icon: <Clipboard className="w-3.5 h-3.5" />,
        shortcut: 'Ctrl+V',
        onClick: async () => {
          try {
            const text = await navigator.clipboard.readText();
            const start = inputEl.selectionStart ?? inputEl.value.length;
            const end = inputEl.selectionEnd ?? inputEl.value.length;
            const before = inputEl.value.slice(0, start);
            const after = inputEl.value.slice(end);
            const newVal = before + text + after;
            const nativeSetter = Object.getOwnPropertyDescriptor(
              inputEl.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,
              'value',
            )?.set;
            nativeSetter?.call(inputEl, newVal);
            inputEl.dispatchEvent(new Event('input', { bubbles: true }));
            inputEl.setSelectionRange(start + text.length, start + text.length);
          } catch {
            toast.error('Clipboard read not permitted');
          }
        },
      },
    );

    if (inputEl.value) {
      containerItems.push({
        id: 'select-all',
        label: 'Select all',
        icon: <CheckSquare className="w-3.5 h-3.5" />,
        shortcut: 'Ctrl+A',
        onClick: () => {
          inputEl.focus();
          inputEl.select();
        },
      });

      containerItems.push({
        id: 'clear-field',
        label: 'Clear field',
        icon: <X className="w-3.5 h-3.5" />,
        variant: 'danger',
        onClick: () => {
          const nativeSetter = Object.getOwnPropertyDescriptor(
            inputEl.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,
            'value',
          )?.set;
          nativeSetter?.call(inputEl, '');
          inputEl.dispatchEvent(new Event('input', { bubbles: true }));
        },
      });
    }
  }

  if (containerItems.length) {
    sections.push({ items: containerItems, separator: true });
  }

  // --- Page-level utilities ---
  const utilItems: ContextMenuItem[] = [
    {
      id: 'copy-page-url',
      label: 'Copy page URL',
      icon: <Hash className="w-3.5 h-3.5" />,
      onClick: () => {
        navigator.clipboard.writeText(window.location.href).then(() =>
          toast.success('Page URL copied'),
        );
      },
    },
    {
      id: 'select-all-page',
      label: 'Select all on page',
      icon: <ScanText className="w-3.5 h-3.5" />,
      shortcut: 'Ctrl+A',
      onClick: () => {
        const range = document.createRange();
        range.selectNodeContents(document.body);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      },
    },
  ];

  // If image is targeted
  const imgEl = targetEl?.closest('img') as HTMLImageElement | null;
  if (imgEl?.src) {
    utilItems.unshift({
      id: 'copy-image-src',
      label: 'Copy image URL',
      icon: <Download className="w-3.5 h-3.5" />,
      onClick: () => {
        navigator.clipboard.writeText(imgEl.src).then(() =>
          toast.success('Image URL copied'),
        );
      },
    });
  }

  // Wrap-text toggle for scrollable log/pre containers
  const scrollContainer = targetEl?.closest('[data-wrap-toggle]') as HTMLElement | null;
  if (scrollContainer) {
    const isWrapped = scrollContainer.style.overflowX === 'hidden';
    utilItems.push({
      id: 'toggle-wrap',
      label: isWrapped ? 'Disable line wrap' : 'Enable line wrap',
      icon: <WrapText className="w-3.5 h-3.5" />,
      onClick: () => {
        scrollContainer.style.overflowX = isWrapped ? 'auto' : 'hidden';
        scrollContainer.style.whiteSpace = isWrapped ? 'nowrap' : 'pre-wrap';
      },
    });
  }

  sections.push({ items: utilItems });

  return sections;
}

// ---------------------------------------------------------------------------
// Menu rendering
// ---------------------------------------------------------------------------

interface MenuPanelProps extends ContextMenuState {
  onClose: () => void;
}

function MenuPanel({ visible, x, y, sections, title, onClose }: MenuPanelProps) {
  const ref = useRef<HTMLDivElement>(null);

  // Adjust position so menu doesn't overflow the viewport
  const [pos, setPos] = useState({ left: x, top: y });

  useEffect(() => {
    if (!ref.current) return;
    const { width, height } = ref.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    setPos({
      left: Math.min(x, vw - width - 8),
      top: Math.min(y, vh - height - 8),
    });
  }, [x, y]);

  if (!visible) return null;

  return createPortal(
    <div
      ref={ref}
      style={{ position: 'fixed', left: pos.left, top: pos.top, zIndex: 99999 }}
      className="
        min-w-[200px] max-w-[260px]
        rounded-xl border border-border/80
        bg-popover/95 backdrop-blur-md
        p-1.5 shadow-2xl
        text-xs text-foreground
        animate-in fade-in zoom-in-95 duration-100
        select-none
      "
      onContextMenu={(e) => e.preventDefault()}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {title && (
        <div className="px-2 pt-1 pb-1.5 mb-1 border-b border-border/60 flex items-center gap-1.5">
          <span className="text-[11px] font-semibold text-muted-foreground truncate">{title}</span>
        </div>
      )}

      {sections.map((section, si) => (
        <React.Fragment key={si}>
          {section.items.map((item) => (
            <button
              key={item.id}
              type="button"
              disabled={item.disabled}
              onClick={() => {
                item.onClick();
                onClose();
              }}
              className={`
                w-full text-left px-2.5 py-1.5 rounded-lg
                flex items-center justify-between gap-2
                transition-colors cursor-pointer
                disabled:opacity-40 disabled:cursor-not-allowed
                ${
                  item.variant === 'danger'
                    ? 'text-rose-400 hover:bg-rose-500/10 hover:text-rose-300'
                    : item.variant === 'primary'
                    ? 'text-primary hover:bg-primary/10'
                    : 'text-foreground hover:bg-accent hover:text-accent-foreground'
                }
              `}
            >
              <span className="flex items-center gap-2 min-w-0">
                {item.icon && (
                  <span className="shrink-0 opacity-70">{item.icon}</span>
                )}
                <span className="truncate">{item.label}</span>
              </span>
              {item.shortcut && (
                <span className="text-[10px] text-muted-foreground font-mono shrink-0">
                  {item.shortcut}
                </span>
              )}
            </button>
          ))}

          {section.separator && si < sections.length - 1 && (
            <div className="h-px bg-border/60 my-1" />
          )}
        </React.Fragment>
      ))}
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export function ContextMenuProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<ContextMenuState>({
    visible: false,
    x: 0,
    y: 0,
    sections: [],
  });

  const open = useCallback(
    ({ x, y, sections, title }: { x: number; y: number; sections: ContextMenuSection[]; title?: string }) => {
      setState({ visible: true, x, y, sections, title });
    },
    [],
  );

  const close = useCallback(() => {
    setState((prev) => ({ ...prev, visible: false }));
  }, []);

  // -------------------------------------------------------------------------
  // Global contextmenu listener — intercepts right-clicks app-wide
  // -------------------------------------------------------------------------
  useEffect(() => {
    const handleContextMenu = (e: MouseEvent) => {
      // Let the FileManager's own context menu handle its rows (they call stopPropagation)
      // so we only fire here if the event reaches window
      e.preventDefault();

      const target = e.target as HTMLElement;
      const selectedText = getSelectedText();

      // Check if a custom right-click was already opened on this element via
      // a child component. We detect that by looking for a data attribute.
      const hasCustomMenu = target.closest('[data-has-context-menu]');
      if (hasCustomMenu) return;

      const sections = buildClipboardSections(selectedText, target);
      open({ x: e.clientX, y: e.clientY, sections });
    };

    window.addEventListener('contextmenu', handleContextMenu);
    return () => window.removeEventListener('contextmenu', handleContextMenu);
  }, [open]);

  // Close on click / scroll / Escape outside
  useEffect(() => {
    if (!state.visible) return;

    const dismiss = () => close();
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };

    window.addEventListener('click', dismiss);
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('keydown', handleKey);

    return () => {
      window.removeEventListener('click', dismiss);
      window.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('keydown', handleKey);
    };
  }, [state.visible, close]);

  return (
    <ContextMenuCtx.Provider value={{ open, close }}>
      {children}
      <MenuPanel {...state} onClose={close} />
    </ContextMenuCtx.Provider>
  );
}
