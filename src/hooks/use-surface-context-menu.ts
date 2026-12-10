/**
 * use-surface-context-menu
 *
 * A thin helper that surfaces contextually rich right-click menus for
 * specific UI surfaces: log viewers, terminal output, PM2 tables,
 * rebuild output, activity entries, and generic text blocks.
 *
 * Usage:
 *   const bind = useSurfaceContextMenu('logs', { onCopyAll, onDownload, onSearch });
 *   <div {...bind} />
 */

import { useCallback } from 'react';
import {
  Copy,
  Download,
  Search,
  Trash2,
  FileText,
  Filter,
  WrapText,
  ScanText,
  Clipboard,
  Hash,
  CheckSquare,
  ExternalLink,
} from 'lucide-react';
import { createElement } from 'react';
import { toast } from 'sonner';
import { useContextMenu, type ContextMenuSection } from '@/components/shared/ContextMenu';

// ---------------------------------------------------------------------------
// Surface type definitions
// ---------------------------------------------------------------------------

type LogSurfaceOptions = {
  onCopyAll?: () => void;
  onCopyFiltered?: () => void;
  onDownload?: () => void;
  onClear?: () => void;
  onTogglePause?: () => void;
  isPaused?: boolean;
};

type TerminalSurfaceOptions = {
  onCopy?: () => void;
  onPaste?: () => void;
  onClear?: () => void;
  onScrollToTop?: () => void;
  onScrollToBottom?: () => void;
};

type Pm2SurfaceOptions = {
  processName?: string;
  onCopyName?: () => void;
  onViewLogs?: () => void;
  onRestart?: () => void;
  onStop?: () => void;
};

type ActivitySurfaceOptions = {
  entryDetail?: string;
  entryAction?: string;
  onCopyDetail?: () => void;
};

type RebuildSurfaceOptions = {
  stepOutput?: string;
  onCopyOutput?: () => void;
  onCopyAll?: () => void;
};

type GenericSurfaceOptions = {
  extraSections?: ContextMenuSection[];
};

type SurfaceMap = {
  logs: LogSurfaceOptions;
  terminal: TerminalSurfaceOptions;
  pm2: Pm2SurfaceOptions;
  activity: ActivitySurfaceOptions;
  rebuild: RebuildSurfaceOptions;
  generic: GenericSurfaceOptions;
};

// ---------------------------------------------------------------------------
// Icon helpers (createElement avoids JSX in a .ts file)
// ---------------------------------------------------------------------------

const ic = (C: React.FC<{ className?: string }>) =>
  createElement(C, { className: 'w-3.5 h-3.5' });

// ---------------------------------------------------------------------------
// Builder helpers per surface
// ---------------------------------------------------------------------------

function buildLogSections(opts: LogSurfaceOptions, selectedText: string): ContextMenuSection[] {
  const sections: ContextMenuSection[] = [];

  if (selectedText) {
    sections.push({
      items: [
        {
          id: 'copy-sel',
          label: 'Copy selection',
          icon: ic(Copy),
          shortcut: 'Ctrl+C',
          onClick: () =>
            navigator.clipboard.writeText(selectedText).then(() =>
              toast.success('Copied to clipboard'),
            ),
        },
        {
          id: 'search-sel',
          label: `Search for "${selectedText.slice(0, 24)}${selectedText.length > 24 ? '…' : ''}"`,
          icon: ic(Search),
          onClick: () =>
            window.open(`https://www.google.com/search?q=${encodeURIComponent(selectedText)}`, '_blank'),
        },
      ],
      separator: true,
    });
  }

  const bufferItems = [];

  if (opts.onCopyFiltered) {
    bufferItems.push({
      id: 'copy-filtered',
      label: 'Copy visible lines',
      icon: ic(Filter),
      shortcut: 'Ctrl+C',
      onClick: opts.onCopyFiltered,
    });
  }

  if (opts.onCopyAll) {
    bufferItems.push({
      id: 'copy-all',
      label: 'Copy all lines (full buffer)',
      icon: ic(ScanText),
      onClick: opts.onCopyAll,
    });
  }

  if (opts.onDownload) {
    bufferItems.push({
      id: 'download',
      label: 'Download log file (.log)',
      icon: ic(Download),
      onClick: opts.onDownload,
    });
  }

  if (bufferItems.length) {
    sections.push({ items: bufferItems, separator: !!opts.onClear || !!opts.onTogglePause });
  }

  const controlItems = [];

  if (opts.onTogglePause) {
    controlItems.push({
      id: 'toggle-pause',
      label: opts.isPaused ? 'Resume stream' : 'Pause stream',
      icon: ic(Hash),
      onClick: opts.onTogglePause,
    });
  }

  if (opts.onClear) {
    controlItems.push({
      id: 'clear',
      label: 'Clear log display buffer',
      icon: ic(Trash2),
      variant: 'danger' as const,
      onClick: opts.onClear,
    });
  }

  if (controlItems.length) {
    sections.push({ items: controlItems });
  }

  return sections;
}

function buildTerminalSections(opts: TerminalSurfaceOptions, selectedText: string): ContextMenuSection[] {
  const sections: ContextMenuSection[] = [];

  if (selectedText || opts.onCopy) {
    sections.push({
      items: [
        {
          id: 'copy',
          label: 'Copy',
          icon: ic(Copy),
          shortcut: 'Ctrl+Shift+C',
          onClick: opts.onCopy
            ? opts.onCopy
            : () =>
                navigator.clipboard
                  .writeText(selectedText)
                  .then(() => toast.success('Copied')),
        },
        ...(opts.onPaste
          ? [
              {
                id: 'paste',
                label: 'Paste',
                icon: ic(Clipboard),
                shortcut: 'Ctrl+Shift+V',
                onClick: opts.onPaste,
              },
            ]
          : []),
      ],
      separator: true,
    });
  }

  const navItems = [];

  if (opts.onScrollToTop) {
    navItems.push({
      id: 'scroll-top',
      label: 'Scroll to top',
      icon: ic(Hash),
      onClick: opts.onScrollToTop,
    });
  }

  if (opts.onScrollToBottom) {
    navItems.push({
      id: 'scroll-bottom',
      label: 'Scroll to bottom',
      icon: ic(Hash),
      onClick: opts.onScrollToBottom,
    });
  }

  if (navItems.length) {
    sections.push({ items: navItems, separator: !!opts.onClear });
  }

  if (opts.onClear) {
    sections.push({
      items: [
        {
          id: 'clear',
          label: 'Clear terminal',
          icon: ic(Trash2),
          variant: 'danger' as const,
          onClick: opts.onClear,
        },
      ],
    });
  }

  return sections;
}

function buildPm2Sections(opts: Pm2SurfaceOptions, selectedText: string): ContextMenuSection[] {
  const sections: ContextMenuSection[] = [];

  if (selectedText) {
    sections.push({
      items: [
        {
          id: 'copy-sel',
          label: 'Copy selection',
          icon: ic(Copy),
          shortcut: 'Ctrl+C',
          onClick: () =>
            navigator.clipboard
              .writeText(selectedText)
              .then(() => toast.success('Copied')),
        },
      ],
      separator: true,
    });
  }

  if (opts.processName) {
    const procItems = [];

    if (opts.onCopyName) {
      procItems.push({
        id: 'copy-name',
        label: `Copy process name "${opts.processName}"`,
        icon: ic(Copy),
        onClick: opts.onCopyName,
      });
    }

    if (opts.onViewLogs) {
      procItems.push({
        id: 'view-logs',
        label: 'View live logs',
        icon: ic(FileText),
        onClick: opts.onViewLogs,
      });
    }

    if (procItems.length) {
      sections.push({ items: procItems, separator: !!(opts.onRestart || opts.onStop) });
    }

    const actionItems = [];

    if (opts.onRestart) {
      actionItems.push({
        id: 'restart',
        label: 'Restart process',
        icon: ic(Hash),
        onClick: opts.onRestart,
      });
    }

    if (opts.onStop) {
      actionItems.push({
        id: 'stop',
        label: 'Stop process',
        icon: ic(Trash2),
        variant: 'danger' as const,
        onClick: opts.onStop,
      });
    }

    if (actionItems.length) {
      sections.push({ items: actionItems });
    }
  }

  return sections;
}

function buildActivitySections(opts: ActivitySurfaceOptions, selectedText: string): ContextMenuSection[] {
  const sections: ContextMenuSection[] = [];

  if (selectedText) {
    sections.push({
      items: [
        {
          id: 'copy-sel',
          label: 'Copy selection',
          icon: ic(Copy),
          shortcut: 'Ctrl+C',
          onClick: () =>
            navigator.clipboard
              .writeText(selectedText)
              .then(() => toast.success('Copied')),
        },
        {
          id: 'search-sel',
          label: `Search for "${selectedText.slice(0, 24)}${selectedText.length > 24 ? '…' : ''}"`,
          icon: ic(Search),
          onClick: () =>
            window.open(
              `https://www.google.com/search?q=${encodeURIComponent(selectedText)}`,
              '_blank',
            ),
        },
      ],
      separator: !!(opts.entryDetail || opts.onCopyDetail),
    });
  }

  if (opts.entryDetail && opts.onCopyDetail) {
    sections.push({
      items: [
        {
          id: 'copy-detail',
          label: 'Copy entry detail',
          icon: ic(FileText),
          onClick: opts.onCopyDetail,
        },
        {
          id: 'copy-action',
          label: `Copy action "${opts.entryAction}"`,
          icon: ic(Copy),
          onClick: () =>
            navigator.clipboard
              .writeText(opts.entryAction ?? '')
              .then(() => toast.success('Copied')),
        },
      ],
    });
  }

  return sections;
}

function buildRebuildSections(opts: RebuildSurfaceOptions, selectedText: string): ContextMenuSection[] {
  const sections: ContextMenuSection[] = [];

  if (selectedText) {
    sections.push({
      items: [
        {
          id: 'copy-sel',
          label: 'Copy selection',
          icon: ic(Copy),
          shortcut: 'Ctrl+C',
          onClick: () =>
            navigator.clipboard
              .writeText(selectedText)
              .then(() => toast.success('Copied')),
        },
      ],
      separator: !!(opts.onCopyOutput || opts.onCopyAll),
    });
  }

  const items = [];

  if (opts.onCopyOutput) {
    items.push({
      id: 'copy-step',
      label: 'Copy step output',
      icon: ic(Copy),
      onClick: opts.onCopyOutput,
    });
  }

  if (opts.onCopyAll) {
    items.push({
      id: 'copy-all',
      label: 'Copy full pipeline output',
      icon: ic(ScanText),
      onClick: opts.onCopyAll,
    });
  }

  if (items.length) {
    sections.push({ items });
  }

  return sections;
}

// ---------------------------------------------------------------------------
// Generic fallback
// ---------------------------------------------------------------------------

function buildGenericSections(opts: GenericSurfaceOptions, selectedText: string): ContextMenuSection[] {
  const sections: ContextMenuSection[] = [];

  if (selectedText) {
    sections.push({
      items: [
        {
          id: 'copy-sel',
          label: 'Copy selection',
          icon: ic(Copy),
          shortcut: 'Ctrl+C',
          onClick: () =>
            navigator.clipboard
              .writeText(selectedText)
              .then(() => toast.success('Copied')),
        },
        {
          id: 'search-sel',
          label: `Search for "${selectedText.slice(0, 24)}${selectedText.length > 24 ? '…' : ''}"`,
          icon: ic(Search),
          onClick: () =>
            window.open(
              `https://www.google.com/search?q=${encodeURIComponent(selectedText)}`,
              '_blank',
            ),
        },
      ],
      separator: !!(opts.extraSections?.length),
    });
  }

  if (opts.extraSections?.length) {
    sections.push(...opts.extraSections);
  }

  return sections;
}

// ---------------------------------------------------------------------------
// Master hook
// ---------------------------------------------------------------------------

export function useSurfaceContextMenu<T extends keyof SurfaceMap>(
  surface: T,
  opts: SurfaceMap[T],
  title?: string,
) {
  const { open } = useContextMenu();

  const onContextMenu = useCallback(
    (e: React.MouseEvent) => {
      // Don't interfere with the FileManager's own context menu system
      const targetEl = e.target as HTMLElement;
      if (targetEl.closest('[data-has-context-menu]')) return;

      e.preventDefault();
      e.stopPropagation();

      const selectedText = window.getSelection()?.toString().trim() ?? '';
      let sections: ContextMenuSection[] = [];

      if (surface === 'logs') {
        sections = buildLogSections(opts as LogSurfaceOptions, selectedText);
      } else if (surface === 'terminal') {
        sections = buildTerminalSections(opts as TerminalSurfaceOptions, selectedText);
      } else if (surface === 'pm2') {
        sections = buildPm2Sections(opts as Pm2SurfaceOptions, selectedText);
      } else if (surface === 'activity') {
        sections = buildActivitySections(opts as ActivitySurfaceOptions, selectedText);
      } else if (surface === 'rebuild') {
        sections = buildRebuildSections(opts as RebuildSurfaceOptions, selectedText);
      } else {
        sections = buildGenericSections(opts as GenericSurfaceOptions, selectedText);
      }

      open({ x: e.clientX, y: e.clientY, sections, title });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [open, surface, JSON.stringify(opts), title],
  );

  return { onContextMenu };
}
