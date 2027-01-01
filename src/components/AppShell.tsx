import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { FolderKanban, LogOut, Sparkles } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { initials } from '../lib/format';

const NAV_ITEMS = [
  { to: '/', label: 'Projects', icon: FolderKanban, end: true },
  { to: '/settings/ai', label: 'AI settings', icon: Sparkles, end: false },
];

export function BrandMark({ compact = false }: { compact?: boolean }) {
  return (
    <span className={`brand ${compact ? 'brand--compact' : ''}`}>
      <span className="brand__mark" aria-hidden="true">
        W
      </span>
      {compact ? null : (
        <span className="brand__text">
          <span className="brand__name">RankMeTop</span>
          <span className="brand__sub">Writer</span>
        </span>
      )}
    </span>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>
      <aside className="sidebar">
        <div className="sidebar__brand">
          <BrandMark />
        </div>
        <nav className="sidebar__nav" aria-label="Primary">
          {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) => `nav-link ${isActive ? 'nav-link--active' : ''}`}
            >
              <Icon size={18} aria-hidden="true" />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>
        <div className="sidebar__foot">
          <p className="sidebar__note">Every draft stays on this machine. Nothing is generated without your own AI provider.</p>
          {user ? (
            <div className="user-card">
              <span className="avatar" aria-hidden="true">
                {initials(user.name)}
              </span>
              <span className="user-card__text">
                <span className="user-card__name">{user.name}</span>
                <span className="user-card__email">{user.email}</span>
              </span>
              <button
                type="button"
                className="icon-btn icon-btn--onDark"
                onClick={() => void logout()}
                aria-label="Sign out"
                title="Sign out"
              >
                <LogOut size={17} aria-hidden="true" />
              </button>
            </div>
          ) : null}
        </div>
      </aside>
      <main className="app-main" id="main-content" tabIndex={-1}>
        {children}
      </main>
    </div>
  );
}
