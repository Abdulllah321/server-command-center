import React from 'react';

interface StackIconProps {
  stack: string;
  className?: string;
}

export const STACK_META: Record<
  string,
  { label: string; colorClass: string; bgClass: string }
> = {
  nextjs: {
    label: 'Next.js',
    colorClass: 'text-zinc-100',
    bgClass: 'bg-zinc-800/80 border-zinc-600/40',
  },
  nestjs: {
    label: 'NestJS',
    colorClass: 'text-rose-400',
    bgClass: 'bg-rose-500/10 border-rose-500/25',
  },
  turborepo: {
    label: 'Turborepo',
    colorClass: 'text-fuchsia-400',
    bgClass: 'bg-fuchsia-500/10 border-fuchsia-500/25',
  },
  vite: {
    label: 'Vite / React',
    colorClass: 'text-amber-400',
    bgClass: 'bg-amber-500/10 border-amber-500/25',
  },
  node: {
    label: 'Node.js',
    colorClass: 'text-emerald-400',
    bgClass: 'bg-emerald-500/10 border-emerald-500/25',
  },
  laravel: {
    label: 'Laravel',
    colorClass: 'text-red-400',
    bgClass: 'bg-red-500/10 border-red-500/25',
  },
  php: {
    label: 'PHP',
    colorClass: 'text-indigo-300',
    bgClass: 'bg-indigo-500/10 border-indigo-500/25',
  },
  n8n: {
    label: 'n8n Automation',
    colorClass: 'text-orange-400',
    bgClass: 'bg-orange-500/10 border-orange-500/25',
  },
  python: {
    label: 'Python',
    colorClass: 'text-yellow-300',
    bgClass: 'bg-yellow-500/10 border-yellow-500/25',
  },
  go: {
    label: 'Go',
    colorClass: 'text-cyan-400',
    bgClass: 'bg-cyan-500/10 border-cyan-500/25',
  },
  rust: {
    label: 'Rust',
    colorClass: 'text-orange-300',
    bgClass: 'bg-orange-500/10 border-orange-500/25',
  },
  docker: {
    label: 'Docker',
    colorClass: 'text-sky-400',
    bgClass: 'bg-sky-500/10 border-sky-500/25',
  },
};

export const inferStackFromProfileName = (profileName?: string, repoPath?: string): string => {
  const s = `${profileName || ''} ${repoPath || ''}`.toLowerCase();
  if (s.includes('n8n')) return 'n8n';
  if (s.includes('laravel')) return 'laravel';
  if (s.includes('php') || s.includes('composer')) return 'php';
  if (s.includes('turbo')) return 'turborepo';
  if (s.includes('next')) return 'nextjs';
  if (s.includes('nest')) return 'nestjs';
  if (s.includes('vite') || s.includes('react') || s.includes('spa')) return 'vite';
  if (s.includes('python') || s.includes('fastapi') || s.includes('django')) return 'python';
  if (/\bgo\b|golang/.test(s)) return 'go';
  if (s.includes('rust') || s.includes('cargo')) return 'rust';
  if (s.includes('docker')) return 'docker';
  return 'node';
};

export const StackIcon: React.FC<StackIconProps> = ({ stack, className = 'w-5 h-5' }) => {
  switch (stack.toLowerCase()) {
    case 'nextjs':
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none">
          <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="1.8" />
          <path d="M8.5 16V8.5L16.5 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          <path d="M15.5 8.5V13.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      );
    case 'nestjs':
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none">
          <path d="M12 3C7.5 3 4 6.5 4 11c0 4 3 7.5 7 9.5 1-.5 2.5-1.5 3-3-2-.5-3.5-2-3.5-4 0-2 1.5-3.5 3.5-3.5 2.5 0 4.5 2 4.5 4.5 1.5-1 2.5-3 2.5-5C21 5.5 17 3 12 3Z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
        </svg>
      );
    case 'turborepo':
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none">
          <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.8" strokeDasharray="16 4" />
          <circle cx="12" cy="12" r="3.5" fill="currentColor" />
        </svg>
      );
    case 'laravel':
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none">
          <path d="M4 7l5-3 5 3v6l-5 3-5-3V7z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
          <path d="M14 10l6-3v6l-6 3" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
          <path d="M9 10v6" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      );
    case 'php':
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none">
          <ellipse cx="12" cy="12" rx="10" ry="6.5" stroke="currentColor" strokeWidth="1.7" />
          <text x="12" y="14.5" textAnchor="middle" fill="currentColor" fontSize="7" fontWeight="bold" fontFamily="monospace">
            PHP
          </text>
        </svg>
      );
    case 'n8n':
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none">
          <circle cx="5" cy="12" r="2.3" stroke="currentColor" strokeWidth="1.7" />
          <circle cx="12" cy="7" r="2.3" stroke="currentColor" strokeWidth="1.7" />
          <circle cx="12" cy="17" r="2.3" stroke="currentColor" strokeWidth="1.7" />
          <circle cx="19" cy="12" r="2.3" stroke="currentColor" strokeWidth="1.7" />
          <path d="M7.2 11l2.8-2.8M7.2 13l2.8 2.8M14.2 8.2L17 10.8M14.2 15.8L17 13.2" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      );
    case 'python':
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none">
          <path d="M12 3c-3 0-4 1.5-4 3.5V9h5v1H7c-2 0-3.5 1.5-3.5 4s1.5 4 3.5 4h1.5v-2.5c0-1.8 1.5-3 3.5-3h4c1.5 0 2.5-1 2.5-2.5V6.5C18.5 4.5 16 3 12 3Z" stroke="currentColor" strokeWidth="1.6" />
          <circle cx="10" cy="6" r="0.9" fill="currentColor" />
          <path d="M12 21c3 0 4-1.5 4-3.5V15h-5v-1h6c2 0 3.5-1.5 3.5-4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case 'go':
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none">
          <rect x="3" y="6" width="18" height="12" rx="4" stroke="currentColor" strokeWidth="1.7" />
          <text x="12" y="14.5" textAnchor="middle" fill="currentColor" fontSize="8" fontWeight="bold" fontFamily="monospace">
            GO
          </text>
        </svg>
      );
    case 'rust':
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none">
          <circle cx="12" cy="12" r="8" stroke="currentColor" strokeWidth="1.8" strokeDasharray="3 2" />
          <text x="12" y="15" textAnchor="middle" fill="currentColor" fontSize="9" fontWeight="bold" fontFamily="monospace">
            R
          </text>
        </svg>
      );
    case 'docker':
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none">
          <path d="M3 13h15c1.5 0 2.8-.8 3.2-2-.8-.3-1.6-.2-2.2.2-.3-1.2-1.2-2-2.2-2.2-.4 1-.2 2 .3 2.8H3v1.2Z" stroke="currentColor" strokeWidth="1.5" />
          <path d="M4 13c0 4 3 7 8 7s8-3 8-7H4Z" stroke="currentColor" strokeWidth="1.6" />
          <rect x="6" y="8" width="2.5" height="2.5" stroke="currentColor" strokeWidth="1.3" />
          <rect x="9.5" y="8" width="2.5" height="2.5" stroke="currentColor" strokeWidth="1.3" />
          <rect x="13" y="8" width="2.5" height="2.5" stroke="currentColor" strokeWidth="1.3" />
        </svg>
      );
    case 'vite':
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none">
          <path d="M4 5l8 15L20 5l-8 2.5L4 5Z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
          <path d="M13 5l-2 6h3l-2 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none">
          <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3Z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
          <text x="12" y="14.5" textAnchor="middle" fill="currentColor" fontSize="7" fontWeight="bold" fontFamily="monospace">
            JS
          </text>
        </svg>
      );
  }
};
