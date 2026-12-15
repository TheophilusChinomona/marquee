import { ChevronDown, ChevronRight, Globe, Search, Settings, UserRound } from 'lucide-react';
import type { Profile } from '../api/types';

export type NavPage =
  | 'Home'
  | 'Movies'
  | 'Series'
  | 'Live TV'
  | 'Replays'
  | 'My List'
  | 'Search'
  | 'Settings'
  | 'Profiles'
  | 'Connect';

const MAIN_NAV: NavPage[] = ['Home', 'Movies', 'Series', 'Live TV', 'Replays', 'My List'];

interface HeaderProps {
  onlineAvailable?: boolean;
  iptvAvailable?: boolean;
  page: NavPage;
  activeProfile?: Profile;
  profileMenuOpen: boolean;
  onToggleProfileMenu: () => void;
  onNavigate: (page: NavPage) => void;
}

export default function Header({
  onlineAvailable = false,
  iptvAvailable = true,
  page,
  activeProfile,
  profileMenuOpen,
  onToggleProfileMenu,
  onNavigate,
}: HeaderProps) {
  const profileName = activeProfile?.name ?? 'Profile';
  return (
    <header className="app-header">
      <button
        type="button"
        className="brand"
        onClick={() => onNavigate('Home')}
        aria-label="Marquee home"
      >
        <svg viewBox="0 0 40 34" width="36" aria-hidden="true">
          <path fill="#970c1d" d="M0 0v34l12-8V6zM40 0v34l-12-8V6z" />
          <path fill="#e91831" d="M0 0l12 6 8 9 8-9 12-6-20 30z" />
          <path fill="#ff3340" d="M0 0l12 6 8 9-4 8z" />
          <path fill="#bd1022" d="M40 0L20 30l-4-7L28 6z" />
        </svg>MARQUEE
      </button>
      <nav aria-label="Main navigation">
        {MAIN_NAV.filter((item) => item === 'Replays' ? onlineAvailable : iptvAvailable || !['Movies', 'Series', 'Live TV'].includes(item)).map((item) => (
          <button
            type="button"
            key={item}
            aria-current={page === item ? 'page' : undefined}
            className={page === item ? 'active' : ''}
            onClick={() => onNavigate(item)}
          >
            {item}
          </button>
        ))}
      </nav>
      <div className="header-actions">
        <button
          type="button"
          className={`icon-button search-trigger ${page === 'Search' ? 'active' : ''}`}
          title="Search (Ctrl+K)"
          aria-keyshortcuts="Control+k Meta+k"
          aria-label="Search"
          onClick={() => onNavigate('Search')}
        >
          <Search size={22} strokeWidth={1.7} />
        </button>
        <span className="header-divider" />
        <div className="profile-control">
          <button
            type="button"
            className="profile-trigger"
            onClick={onToggleProfileMenu}
            aria-expanded={profileMenuOpen}
            aria-label={`Profile menu (${profileName})`}
          >
            <span className="mini-avatar" data-avatar={activeProfile?.avatar} aria-hidden="true">
              {profileName.slice(0, 1).toUpperCase()}
            </span>
            <span>{profileName}</span>
            <ChevronDown size={13} />
          </button>
          {profileMenuOpen && (
            <div className="profile-menu" role="menu">
              <span className="menu-eyebrow">YOUR MARQUEE</span>
              <button type="button" role="menuitem" onClick={() => onNavigate('Profiles')}>
                <UserRound size={16} />
                Switch profile
                <ChevronRight size={13} />
              </button>
              <button type="button" role="menuitem" onClick={() => onNavigate('Settings')}>
                <Settings size={16} />
                Settings
                <ChevronRight size={13} />
              </button>
              <div className="menu-line" />
              <button type="button" role="menuitem" onClick={() => onNavigate('Connect')}>
                <Globe size={16} />
                Provider setup
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
