import React, { useEffect, useState, useRef } from 'react';
import { User, InAppNotification } from '../types';
import { fmtTimeIST } from '../lib/time';
import {
  Bell, FileText, LayoutDashboard, Users, PlusCircle,
  ShieldCheck, WifiOff, LogOut, ChevronDown, Check, UserCircle2
} from 'lucide-react';
import { getQueuedMutations, removeQueuedMutations } from '../db';
import { syncOfflineQueue, fetchNotifications, markNotificationsRead, loginUser, fetchMyQuota, type LotQuota } from '../api';
import { onNotificationDispatched } from '../liveSync';

interface HeaderProps {
  user: User | null;
  onLogout: () => void;
  onOpenScanner?: () => void;
  activeTab: string;
  setActiveTab: (tab: string) => void;
  onSelectBatchByCode?: (batchCode: string) => void;
  /**
   * Which left sidebar the brand lines up with. The header is full width and the logo sits at the
   * same left offset as that sidebar's items: admin Sidebar (12px, 18px from lg) or the supervisor
   * nav (8px, 12px from 1100px, as in supervisor.css). The operator screens have no sidebar and use
   * the admin offset.
   */
  sidebar?: 'admin' | 'supervisor';
}

export const Header: React.FC<HeaderProps> = ({
  user,
  onLogout,
  activeTab,
  setActiveTab,
  onSelectBatchByCode,
  sidebar = 'admin',
}) => {
  const [isOnline, setIsOnline] = useState<boolean>(navigator.onLine);
  const [pendingSyncCount, setPendingSyncCount] = useState<number>(0);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [notifications, setNotifications] = useState<InAppNotification[]>([]);
  const [isNotifOpen, setIsNotifOpen] = useState<boolean>(false);
  const [isProfileMenuOpen, setIsProfileMenuOpen] = useState<boolean>(false);
  const [quota, setQuota] = useState<LotQuota | null>(null);

  // Daily lot allowance ("Lots today 1/2"). Loaded once, then refreshed after a lot is opened or created
  // and when the tab comes back into view; it does not poll.
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    const load = () => { fetchMyQuota().then((q) => { if (!cancelled) setQuota(q); }).catch(() => {}); };
    const onVisible = () => { if (!document.hidden) load(); };
    load();
    window.addEventListener('taa:quota', load);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      window.removeEventListener('taa:quota', load);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [user?.user_id]);

  const notifRef = useRef<HTMLDivElement | null>(null);
  const profileRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleOnline = async () => {
      setIsOnline(true);
      await triggerSync();
    };
    const handleOffline = () => {
      setIsOnline(false);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    checkPendingQueue();
    loadNotifs();

    const unsubNotif = onNotificationDispatched(() => {
      loadNotifs();
    });

    // New notifications also arrive instantly over the WebSocket (onNotificationDispatched above); this is a backstop.
    const notifInterval = setInterval(() => { if (!document.hidden) loadNotifs(); }, 30000);
    const syncInterval = setInterval(checkPendingQueue, 6000);

    const handleClickOutside = (e: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setIsNotifOpen(false);
      }
      if (profileRef.current && !profileRef.current.contains(e.target as Node)) {
        setIsProfileMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);

    return () => {
      unsubNotif();
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('mousedown', handleClickOutside);
      clearInterval(notifInterval);
      clearInterval(syncInterval);
    };
  }, [user]);

  const loadNotifs = async () => {
    if (!user) return;
    try {
      const data = await fetchNotifications();
      setNotifications(data);
    } catch {
      // offline fallback
    }
  };

  const checkPendingQueue = async () => {
    try {
      const queued = await getQueuedMutations();
      setPendingSyncCount(queued.length);
      if (queued.length > 0 && navigator.onLine && !isSyncing) {
        await triggerSync();
      }
    } catch {
      // ignore
    }
  };

  const triggerSync = async () => {
    try {
      setIsSyncing(true);
      const queued = await getQueuedMutations();
      if (queued.length > 0) {
        const res = await syncOfflineQueue(queued);
        if (res.success) {
          const ids = queued.map((m) => m.client_mutation_id);
          await removeQueuedMutations(ids);
          setPendingSyncCount(0);
        }
      }
    } catch (err) {
      console.warn('Sync notice:', err);
    } finally {
      setIsSyncing(false);
    }
  };

  const handleMarkAllRead = async () => {
    try {
      await markNotificationsRead();
      setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
    } catch { }
  };

  const handleNotificationClick = async (notif: InAppNotification) => {
    try {
      await markNotificationsRead(notif.notification_id);
      setNotifications((prev) =>
        prev.map((n) => (n.notification_id === notif.notification_id ? { ...n, is_read: true } : n))
      );
      setIsNotifOpen(false);

      if (notif.batch_code && onSelectBatchByCode) {
        onSelectBatchByCode(notif.batch_code);
        setActiveTab('sheet');
      }
    } catch { }
  };

  const unreadCount = notifications.filter((n) => !n.is_read).length;

  if (!user) return null;

  const navTabs = [
    { id: 'sheet', label: 'Inspection', icon: FileText },
    ...(user.role === 'admin'
      ? [
        { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
        { id: 'builder', label: 'Templates', icon: PlusCircle },
        { id: 'users', label: 'Users', icon: Users },
        { id: 'audit', label: 'Audit', icon: ShieldCheck },
      ]
      : []),
  ];

  // ---------- Admin portal: the reference design's top bar (.top / .brand / .meta / .bell / .npanel) ----------
  // Same data and actions as the operator / supervisor header below; only the markup differs.
  if (user.role === 'admin') {
    return (
      <header className="top no-print" data-adm-header>
        <div className="brand">
          <img src="/srs-logo.png" alt="SRS Consulting" />
          <div>
            <b>AI-Smart Scan</b>
            <small>Lot inspection made simple</small>
          </div>
        </div>

        <div className="meta">
          {(!isOnline || pendingSyncCount > 0) && (
            <span className="syncchip" title={pendingSyncCount > 0 ? `${pendingSyncCount} pending sync` : 'Offline'}>
              <WifiOff className="w-3.5 h-3.5" />
              {pendingSyncCount > 0 ? `${pendingSyncCount} pending sync` : 'Offline'}
            </span>
          )}

          {quota && quota.limit != null && (
            <span
              className={`taps ${quota.remaining === 0 ? 'warn' : ''}`}
              title={`${quota.action === 'CREATE' ? 'Lots you can create' : 'Lots you can open'} per day. Resets at midnight (IST).`}
            >
              {quota.action === 'CREATE' ? 'Lots created today' : 'Lots opened today'} <b>{quota.used}/{quota.limit}</b>
            </span>
          )}

          <div className="bellwrap" ref={notifRef}>
            <button
              type="button"
              className={`bell ${isNotifOpen ? 'on' : ''}`}
              onClick={() => setIsNotifOpen(!isNotifOpen)}
              aria-label={`Notifications${unreadCount ? `, ${unreadCount} unread` : ''}`}
              aria-expanded={isNotifOpen}
            >
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
                <path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15L6 16Z M10 20a2 2 0 0 0 4 0" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
              </svg>
              {unreadCount > 0 && <span className="bcount">{unreadCount > 9 ? '9+' : unreadCount}</span>}
            </button>
            {isNotifOpen && (
              <div className="npanel" role="dialog" aria-label="Notifications">
                <div className="nhead">
                  <b>Notifications</b>
                  {unreadCount > 0 && (
                    <button type="button" className="linkbtn" onClick={handleMarkAllRead}>Mark all as read</button>
                  )}
                </div>
                <button
                  type="button"
                  className="nall"
                  onClick={() => { setIsNotifOpen(false); setActiveTab('notifications'); }}
                >
                  View all notifications ›
                </button>
                {notifications.length === 0 ? (
                  <p className="sub" style={{ padding: 16, margin: 0 }}>No notifications yet.</p>
                ) : (
                  notifications.map((n) => (
                    <button
                      key={n.notification_id}
                      type="button"
                      className={`nitem ${n.is_read ? '' : 'unread'}`}
                      onClick={() => handleNotificationClick(n)}
                    >
                      <i />
                      <span>
                        <span>{n.text}</span>
                        <small>{fmtTimeIST(n.created_at)}</small>
                      </span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>

          <div className="who" ref={profileRef}>
            <button
              type="button"
              className={`whobtn ${isProfileMenuOpen ? 'on' : ''}`}
              onClick={() => setIsProfileMenuOpen(!isProfileMenuOpen)}
              aria-expanded={isProfileMenuOpen}
              aria-label="Account"
            >
              <span className="av">{user.full_name.charAt(0).toUpperCase()}</span>
              <span className="whotxt">
                <b>{user.full_name}</b>
                <small>Admin</small>
              </span>
              <ChevronDown className="w-4 h-4" style={{ color: 'var(--muted)' }} />
            </button>
            {isProfileMenuOpen && (
              <div className="whomenu" role="menu">
                <div className="whohead">
                  <span className="av">{user.full_name.charAt(0).toUpperCase()}</span>
                  <span>
                    <b>{user.full_name}</b>
                    <small>Admin · @{user.username}</small>
                  </span>
                </div>
                <button type="button" className="signout" role="menuitem" onClick={onLogout}>
                  <LogOut className="w-4 h-4" />
                  Sign out
                </button>
              </div>
            )}
          </div>
        </div>
      </header>
    );
  }

  const renderTab = (tab: (typeof navTabs)[number]) => {
    const Icon = tab.icon;
    const isActive = activeTab === tab.id;
    return (
      <button
        key={tab.id}
        type="button"
        onClick={() => setActiveTab(tab.id)}
        className={`px-3 py-1.5 rounded-lg transition-all flex items-center gap-1.5 font-medium whitespace-nowrap shrink-0 text-xs cursor-pointer ${isActive
            ? 'bg-[var(--surface)] text-[var(--primary)] shadow-sm font-semibold'
            : 'text-[var(--muted)] hover:text-[var(--ink)]'
          }`}
      >
        <Icon className="w-3.5 h-3.5" />
        <span>{tab.label}</span>
      </button>
    );
  };

  return (
    <header className="bg-white border-b border-[var(--line)] sticky top-0 z-40 no-print select-none shadow-[var(--shadow)]">
      <div className={`${sidebar === 'supervisor' ? 'pl-2 min-[1100px]:pl-3' : 'pl-3 lg:pl-[18px]'} pr-4 sm:pr-6 py-2.5 flex items-center justify-between gap-4`}>
        {/* Left: LotSure Brand */}
        <div className="flex items-center gap-6 min-w-0">
          <div className="flex items-center gap-2.5 shrink-0">
            <img src="/srs-logo.png" alt="SRS Consulting" className="w-[34px] h-[34px] object-contain rounded-[10px]" />
            <div>
              <h1 className="text-[16px] font-semibold text-[var(--ink)] leading-tight tracking-tight">AI-Smart Scan</h1>
              <span className="text-[13px] text-[var(--muted)] font-normal hidden sm:block leading-tight">Lot inspection made simple</span>
            </div>
          </div>
        </div>

        {/* Right: Actions, Notifications, & User Profile */}
        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          {/* Offline Sync Status */}
          {(!isOnline || pendingSyncCount > 0) && (
            <div
              className="flex items-center gap-1.5 px-2.5 py-1 bg-[var(--warn-bg)] text-[var(--warn)] border border-[var(--warn)] rounded-lg text-xs font-medium"
              title={pendingSyncCount > 0 ? `${pendingSyncCount} pending sync` : 'Offline'}
            >
              <WifiOff className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{pendingSyncCount > 0 ? `${pendingSyncCount} pending sync` : 'Offline'}</span>
            </div>
          )}

          {/* Daily lot allowance */}
          {quota && quota.limit != null && (
            <div
              className={`hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border ${
                quota.remaining === 0
                  ? 'bg-[var(--warn-bg)] text-[var(--warn)] border-[var(--warn)]'
                  : 'bg-[var(--surface2)] text-[var(--muted)] border-[var(--line)]'
              }`}
              title={`${quota.action === 'CREATE' ? 'Lots you can create' : 'Lots you can open'} per day. Resets at midnight (IST).`}
            >
              <span>{quota.action === 'CREATE' ? 'Lots created today' : 'Lots opened today'}</span>
              <span className="font-bold">{quota.used}/{quota.limit}</span>
            </div>
          )}

          {/* Notifications Bell */}
          <div className="relative" ref={notifRef}>
            <button
              type="button"
              onClick={() => setIsNotifOpen(!isNotifOpen)}
              className="relative p-2 text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--surface2)] rounded-xl transition-colors cursor-pointer"
              title="Notifications"
              aria-label={`Notifications, ${unreadCount} unread`}
            >
              <Bell className="w-5 h-5" />
              {unreadCount > 0 && (
                <span
                  className={`absolute bg-[var(--ng)] text-white rounded-full flex items-center justify-center ring-white leading-none ${
                    user.role === 'operator'
                      ? 'top-1.5 right-1 min-w-[14px] h-[14px] px-[3px] text-[8px] font-semibold ring-[1.5px]'
                      : 'top-1 right-1 min-w-[18px] h-[18px] px-1 text-[10px] font-bold ring-2'
                  }`}
                >
                  {unreadCount > 9 ? '9+' : unreadCount}
                </span>
              )}
            </button>

            {isNotifOpen && (
              <div className="fixed left-4 right-4 top-16 sm:absolute sm:left-auto sm:right-0 sm:top-full sm:mt-2 sm:w-80 bg-[var(--surface)] border border-[var(--line)] rounded-2xl shadow-xl z-50 overflow-hidden text-xs">
                <div className="p-3.5 border-b border-[var(--line)] flex items-center justify-between bg-[var(--surface2)]">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-sm text-[var(--ink)]">Notifications</span>
                    {unreadCount > 0 && (
                      <span className="bg-[var(--ng-bg)] text-[var(--ng)] font-semibold px-2 py-0.5 rounded-full text-[10px]">
                        {unreadCount} new
                      </span>
                    )}
                  </div>
                  {unreadCount > 0 && (
                    <button
                      type="button"
                      onClick={handleMarkAllRead}
                      className="text-[12px] text-[var(--primary)] hover:underline font-medium cursor-pointer"
                    >
                      Mark all as read
                    </button>
                  )}
                </div>

                {(user.role as string) === 'admin' && (
                  <button
                    type="button"
                    onClick={() => { setIsNotifOpen(false); setActiveTab('notifications'); }}
                    className="w-full px-3.5 py-2 text-left text-[12px] font-medium text-[var(--primary)] hover:bg-[var(--surface2)] border-b border-[var(--line)] cursor-pointer"
                  >
                    View all notifications
                  </button>
                )}

                <div className="max-h-80 overflow-y-auto divide-y divide-[var(--line)]">
                  {notifications.length === 0 ? (
                    <div className="p-6 text-center text-[var(--muted)]">
                      No notifications yet.
                    </div>
                  ) : (
                    notifications.map((n) => (
                      <button
                        key={n.notification_id}
                        type="button"
                        onClick={() => handleNotificationClick(n)}
                        className={`w-full text-left p-3.5 hover:bg-[var(--surface2)] transition-colors flex items-start gap-2.5 ${!n.is_read ? 'bg-[var(--accent-soft)]/50 font-medium' : 'text-[var(--muted)]'
                          }`}
                      >
                        <span className={`w-2 h-2 rounded-full mt-1.5 shrink-0 ${!n.is_read ? 'bg-[var(--ng)]' : 'bg-transparent'}`}></span>
                        <div className="flex-1 min-w-0">
                          <p className="text-[var(--ink)] leading-snug">{n.text}</p>
                          <span className="text-[11px] text-[var(--muted)] mt-1 block font-normal">
                            {fmtTimeIST(n.created_at)}
                          </span>
                        </div>
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          {/* User Profile Menu */}
          <div className="relative" ref={profileRef}>
            <button
              type="button"
              onClick={() => setIsProfileMenuOpen(!isProfileMenuOpen)}
              className="flex items-center gap-2 pl-2 pr-2.5 py-1.5 bg-[var(--surface2)] hover:bg-[var(--line)] rounded-xl transition-all text-xs cursor-pointer"
            >
              <div className="w-7 h-7 rounded-lg bg-[var(--primary)] text-white flex items-center justify-center font-bold text-xs uppercase">
                {user.full_name.charAt(0)}
              </div>
              <div className="text-left hidden xl:block">
                <span className="font-semibold text-[var(--ink)] block leading-tight truncate max-w-[120px]">
                  {user.full_name}
                </span>
                <span className="text-[11px] text-[var(--muted)] font-medium capitalize">
                  {user.role}
                </span>
              </div>
              <ChevronDown className="w-3.5 h-3.5 text-[var(--muted)]" />
            </button>

            {isProfileMenuOpen && (
              <div className="absolute right-0 top-full mt-2 w-64 bg-[var(--surface)] border border-[var(--line)] rounded-2xl shadow-xl z-50 overflow-hidden text-xs">
                {/* Account info */}
                <div className="p-3.5 bg-[var(--surface2)] border-b border-[var(--line)]">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-xl bg-[var(--primary)] text-white flex items-center justify-center font-bold text-sm shadow-sm">
                      {user.full_name.charAt(0)}
                    </div>
                    <div className="min-w-0">
                      <p className="font-semibold text-[var(--ink)] truncate text-xs">{user.full_name}</p>
                      <p className="text-[11px] text-[var(--muted)] font-medium capitalize mt-0.5">
                        {user.role} • @{user.username}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Logout Button */}
                <div className="p-1.5">
                  <button
                    type="button"
                    onClick={onLogout}
                    className="w-full flex items-center gap-2 px-3 py-2.5 text-[var(--ng)] hover:bg-[var(--ng-bg)] rounded-xl font-medium transition-colors text-xs cursor-pointer"
                  >
                    <LogOut className="w-4 h-4" />
                    <span>Sign Out</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
};
