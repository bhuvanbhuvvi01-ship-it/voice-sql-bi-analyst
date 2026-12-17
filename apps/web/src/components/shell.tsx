import clsx from 'clsx';
import { BookMarked, Database, History, LayoutDashboard, LogOut, Menu, Mic, Monitor, Moon, Settings, Sun, X } from 'lucide-react';
import { useState } from 'react';
import { NavLink, Outlet } from 'react-router';
import { useAuth } from '../lib/auth';
import { useTheme, type Theme } from '../lib/theme';
import { Badge, Skeleton } from './ui';

const NAV = [
  { to: '/', label: 'Ask', icon: Mic, end: true },
  { to: '/history', label: 'History', icon: History },
  { to: '/saved', label: 'Saved questions', icon: BookMarked },
  { to: '/dashboards', label: 'Dashboards', icon: LayoutDashboard },
  { to: '/schema', label: 'Data & schema', icon: Database },
  { to: '/settings', label: 'Settings', icon: Settings, adminOnly: true },
];

export function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  const options: { value: Theme; icon: typeof Sun; label: string }[] = [
    { value: 'light', icon: Sun, label: 'Light theme' },
    { value: 'dark', icon: Moon, label: 'Dark theme' },
    { value: 'system', icon: Monitor, label: 'System theme' },
  ];
  return (
    <div className="flex rounded-lg border border-border p-0.5" role="radiogroup" aria-label="Theme">
      {options.map(({ value, icon: Icon, label }) => (
        <button
          key={value}
          role="radio"
          aria-checked={theme === value}
          aria-label={label}
          title={label}
          onClick={() => setTheme(value)}
          className={clsx(
            'flex-1 rounded-md p-1.5 transition-colors',
            theme === value ? 'bg-surface-2 text-fg' : 'text-muted hover:text-fg',
          )}
        >
          <Icon className="mx-auto size-3.5" />
        </button>
      ))}
    </div>
  );
}

function Logo() {
  return (
    <span className="flex items-center gap-2">
      <span className="rounded-lg bg-accent p-1.5 text-accent-fg">
        <Mic className="size-4" />
      </span>
      <span className="font-semibold tracking-tight">Vox</span>
      <span className="text-xs text-muted">voice BI</span>
    </span>
  );
}

export function AppShell() {
  const { user, loading, logout } = useAuth();
  const [open, setOpen] = useState(false);

  const sidebar = (
    <nav className="flex h-full flex-col gap-1 p-3" aria-label="Main">
      <div className="mb-4 px-2 py-1.5">
        <Logo />
      </div>
      {NAV.filter((n) => !n.adminOnly || user?.role === 'ADMIN').map(({ to, label, icon: Icon, end }) => (
        <NavLink
          key={to}
          to={to}
          end={end}
          onClick={() => setOpen(false)}
          className={({ isActive }) =>
            clsx(
              'flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition-colors',
              isActive ? 'bg-surface-2 font-medium text-fg' : 'text-muted hover:bg-surface-2 hover:text-fg',
            )
          }
        >
          <Icon className="size-4" />
          {label}
        </NavLink>
      ))}
      <div className="mt-auto space-y-3 border-t border-border pt-3">
        <ThemeToggle />
        {loading || !user ? (
          <Skeleton className="h-10 w-full" />
        ) : (
          <div className="flex items-center gap-2 px-1">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent/15 text-xs font-semibold text-accent">
              {user.name.slice(0, 1).toUpperCase()}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{user.name}</p>
              <Badge>{user.role.toLowerCase()}</Badge>
            </div>
            <button
              onClick={() => void logout()}
              className="rounded-md p-1.5 text-muted hover:bg-surface-2 hover:text-fg"
              aria-label="Sign out"
              title="Sign out"
            >
              <LogOut className="size-4" />
            </button>
          </div>
        )}
      </div>
    </nav>
  );

  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[240px_1fr]">
      <aside className="hidden border-r border-border bg-surface lg:block">
        <div className="sticky top-0 h-screen">{sidebar}</div>
      </aside>
      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-border bg-surface/90 px-4 py-3 backdrop-blur lg:hidden">
        <Logo />
        <button onClick={() => setOpen(true)} aria-label="Open menu" className="rounded-md p-1.5 hover:bg-surface-2">
          <Menu className="size-5" />
        </button>
      </header>
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <button className="absolute inset-0 bg-black/40" aria-label="Close menu" onClick={() => setOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-64 border-r border-border bg-surface">
            <button onClick={() => setOpen(false)} className="absolute right-2 top-2 rounded-md p-1.5" aria-label="Close menu">
              <X className="size-4" />
            </button>
            {sidebar}
          </aside>
        </div>
      )}
      <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
        <Outlet />
      </main>
    </div>
  );
}
