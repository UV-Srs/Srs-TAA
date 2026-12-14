import React, { useCallback, useEffect, useState } from 'react';
import { fetchNotificationsPage, markNotificationsRead } from '../api';
import { onNotificationDispatched } from '../liveSync';
import type { InAppNotification } from '../types';
import { NOTIFICATION_KINDS } from '../lib/auditLabels';
import { Bell, CheckCheck, AlertTriangle, Info, ShieldAlert } from 'lucide-react';
import '../admin/audit.css';
import { fmtRelativeIST } from '../lib/time';

const PAGE_SIZE = 25;

interface NotificationsViewProps {
  /** Open the lot a notification is about (by its lot number). */
  onOpenLot: (lotNumber: string) => void;
}

const when = fmtRelativeIST;

const SEVERITY: Record<string, { icon: React.ReactNode; cls: string }> = {
  critical: { icon: <ShieldAlert className="w-4 h-4" />, cls: 'critical' },
  warn: { icon: <AlertTriangle className="w-4 h-4" />, cls: 'warn' },
  info: { icon: <Info className="w-4 h-4" />, cls: 'info' },
};

export const NotificationsView: React.FC<NotificationsViewProps> = ({ onOpenLot }) => {
  const [items, setItems] = useState<InAppNotification[]>([]);
  const [total, setTotal] = useState(0);
  const [unreadTotal, setUnreadTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [kind, setKind] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setError('');
      const res = await fetchNotificationsPage({ offset: (page - 1) * PAGE_SIZE, limit: PAGE_SIZE, unreadOnly, kind });
      setItems(res.items);
      setTotal(res.total);
      setUnreadTotal(res.unread_total);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load notifications.');
    } finally {
      setIsLoading(false);
    }
  }, [page, unreadOnly, kind]);

  useEffect(() => { setIsLoading(true); load(); }, [load]);
  // New notifications arrive live.
  useEffect(() => onNotificationDispatched(() => { load(); }), [load]);

  const changeFilter = (fn: () => void) => { fn(); setPage(1); };

  const markAll = async () => {
    try { await markNotificationsRead(); await load(); } catch { /* keep the list as it is */ }
  };

  const openOne = async (n: InAppNotification) => {
    if (!n.is_read) {
      try { await markNotificationsRead(n.notification_id); } catch { /* ignore */ }
      setItems((prev) => prev.map((x) => (x.notification_id === n.notification_id ? { ...x, is_read: true } : x)));
      setUnreadTotal((u) => Math.max(0, u - 1));
    }
    if (n.batch_code) onOpenLot(n.batch_code);
  };

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="adm-root sv-page">
      {/* Header (reference .sv-hello) */}
      <div className="sv-hello">
        <div>
          <h2>Notifications</h2>
          <p className="sub" style={{ margin: '2px 0 0' }}>Lots, reviews, holds, user changes and security alerts. Read state is yours alone.</p>
        </div>
        <button type="button" className="btn" onClick={markAll} disabled={unreadTotal === 0}>
          <CheckCheck className="w-4 h-4" />Mark all as read
        </button>
      </div>

      {error && <div className="errmsg">{error}</div>}

      <div className="sv-card flush">
        {/* Filters: type chips (reference .svfilt) and All / Unread (reference .seg2) */}
        <div className="nt-tools">
          <div className="svfilt" role="group" aria-label="Notification type">
            <button type="button" className={!kind ? 'on' : ''} onClick={() => changeFilter(() => setKind(''))}>All types</button>
            {NOTIFICATION_KINDS.map((k) => (
              <button key={k.id} type="button" className={kind === k.id ? 'on' : ''} onClick={() => changeFilter(() => setKind(k.id))}>
                {k.label}
              </button>
            ))}
          </div>
          <div className="seg2" role="group" aria-label="Show">
            <button type="button" className={!unreadOnly ? 'on' : ''} onClick={() => changeFilter(() => setUnreadOnly(false))}>All</button>
            <button type="button" className={unreadOnly ? 'on' : ''} onClick={() => changeFilter(() => setUnreadOnly(true))}>
              Unread{unreadTotal > 0 ? ` (${unreadTotal})` : ''}
            </button>
          </div>
        </div>

        {isLoading && items.length === 0 ? (
          <div className="adm-loading"><div className="adm-spin" />Loading notifications…</div>
        ) : items.length === 0 ? (
          <div className="nt-empty">
            <Bell className="w-6 h-6" />
            <p style={{ margin: 0 }}>{unreadOnly ? 'You are all caught up.' : 'No notifications yet.'}</p>
          </div>
        ) : (
          <ul className="nlist">
            {items.map((n) => {
              const sev = SEVERITY[n.severity || 'info'] || SEVERITY.info;
              const kindLabel = NOTIFICATION_KINDS.find((k) => k.id === n.kind)?.label;
              return (
                <li key={n.notification_id}>
                  <button type="button" className={`nitem ${n.is_read ? '' : 'unread'}`} onClick={() => openOne(n)}>
                    <span className={`nsev ${sev.cls}`}>{sev.icon}</span>
                    <span>
                      <span>{n.text}</span>
                      <span className="nmeta">
                        <span>{when(n.created_at)}</span>
                        {kindLabel && <span className="pill neutral sm">{kindLabel}</span>}
                        {n.batch_code && <span className="mono">Lot {n.batch_code}</span>}
                      </span>
                    </span>
                    <i aria-label={n.is_read ? undefined : 'Unread'} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        <div className="pager">
          <span className="sub">{total} {total === 1 ? 'notification' : 'notifications'}</span>
          <button type="button" className="btn" disabled={page <= 1 || isLoading} onClick={() => setPage((p) => p - 1)}>Previous</button>
          <span className="sub pg">Page {page} of {pages}</span>
          <button type="button" className="btn" disabled={page >= pages || isLoading} onClick={() => setPage((p) => p + 1)}>Next</button>
        </div>
      </div>
    </div>
  );
};
