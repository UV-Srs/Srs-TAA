import React from 'react';
import { User } from '../types';
import { LotQuotaBadge } from './LotQuotaBadge';
import { isAdminRole, roleLabel } from '../lib/roles';

interface SidebarProps {
  user: User;
  activeTab: string;
  setActiveTab: (tab: string) => void;
  onHoldCount?: number;
}

/* Icons drawn as in the reference design (24px grid, 1.6 stroke). */
const ICONS: Record<string, React.ReactNode> = {
  dashboard: <path d="M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />,
  users: <path d="M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM3 20c.5-3.5 3-5.5 6-5.5s5.5 2 6 5.5M16 4.5a3.2 3.2 0 0 1 0 6.3M18.5 14.8c1.5.8 2.4 2.6 2.6 5.2" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />,
  builder: <path d="M5 4h14v16H5zM8 8h8M8 12h8M8 16h5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  sheet: <path d="M9 6h11M9 12h11M9 18h11M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
  audit: <path d="M7 3h8l4 4v14H7zM15 3v4h4M10 12h6M10 16h6M10 8h2" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />,
};

/** Admin left navigation (reference: nav.svnav2). Collapses to an icon rail below 1100px. */
export const Sidebar: React.FC<SidebarProps> = ({ user, activeTab, setActiveTab, onHoldCount = 0 }) => {
  const isAdmin = isAdminRole(user.role);

  const navItems: { id: string; label: string; badge?: number }[] = isAdmin
    ? [
        { id: 'dashboard', label: 'Dashboard' },
        { id: 'users', label: 'Team' },
        { id: 'builder', label: 'Templates' },
        { id: 'sheet', label: 'Lots', badge: onHoldCount },
        { id: 'audit', label: 'Audit logs' },
      ]
    : [{ id: 'sheet', label: 'Lots', badge: onHoldCount }];

  return (
    <nav className="svnav2 no-print" aria-label={isAdmin ? roleLabel(user.role) : 'Menu'}>
      <div className="nv-sec">{isAdmin ? roleLabel(user.role) : 'Menu'}</div>
      {navItems.map((item) => (
        <button
          key={item.id}
          type="button"
          className={activeTab === item.id ? 'on' : ''}
          aria-current={activeTab === item.id ? 'page' : undefined}
          onClick={() => setActiveTab(item.id)}
          title={item.label}
        >
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">{ICONS[item.id]}</svg>
          <span>{item.label}</span>
          {!!item.badge && item.badge > 0 && (
            <em className="nb warnb" aria-label={`${item.badge} on hold`}>{item.badge}</em>
          )}
        </button>
      ))}
      {/* Daily lot allowance, pinned to the bottom of the sidebar */}
      <LotQuotaBadge userId={user.user_id} />
    </nav>
  );
};
