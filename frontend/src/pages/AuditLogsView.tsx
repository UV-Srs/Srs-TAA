import React, { useState, useEffect, useRef } from 'react';
import { Download } from 'lucide-react';
import { fetchAuditLogsPage, fetchAuditActions, downloadAuditCsv, fetchUsers, fetchBatches } from '../api';
import type { AuditLogEntry, AuditLogFilters, User } from '../types';
import { describeAction, categoryOf, CATEGORY_ORDER } from '../lib/auditLabels';
import { DateField } from '../admin/DateField';
import '../admin/audit.css';

/** yyyy-mm-dd for a local date. */
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const PAGE_SIZE = 25;
const ROLES: { id: string; label: string }[] = [
  { id: '', label: 'All roles' },
  { id: 'super_admin', label: 'Super Admin' },
  { id: 'admin', label: 'Admin' },
  { id: 'supervisor', label: 'Supervisor' },
  { id: 'operator', label: 'Operator' },
];

import { fmtDateTimeIST } from '../lib/time';
const fmtTime = fmtDateTimeIST;

const rolePill = (role?: string | null) => {
  const r = (role || '').toLowerCase();
  if (r === 'super_admin') return <span className="pill neutral sm">Super Admin</span>;
  if (r === 'admin') return <span className="pill neutral sm">Admin</span>;
  if (r === 'supervisor') return <span className="pill warn sm">Supervisor</span>;
  if (r === 'operator') return <span className="pill info sm">Operator</span>;
  return <span className="pill neutral sm">{role || 'System'}</span>;
};

/** Who did it: the saved name (kept after a user is removed), else the username, else System. */
const actorOf = (l: AuditLogEntry) => ({
  name: l.actor_name || l.actor_username || (l.role === 'system' || !l.user_id ? 'System' : `User #${l.user_id}`),
  sub: l.actor_name && l.actor_username ? `@${l.actor_username}` : '',
});

/** A short one-line summary of the details, for the table. */
const summarise = (details?: Record<string, unknown> | null) => {
  const entries = Object.entries(details || {}).filter(([, v]) => v !== null && v !== undefined && v !== '');
  if (!entries.length) return '—';
  return entries
    .slice(0, 3)
    .map(([k, v]) => `${k.replace(/_/g, ' ')}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
    .join(' · ') + (entries.length > 3 ? ` · +${entries.length - 3} more` : '');
};

export const AuditLogsView: React.FC = () => {
  const [items, setItems] = useState<AuditLogEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState('');
  const [actions, setActions] = useState<string[]>([]);
  const [selected, setSelected] = useState<AuditLogEntry | null>(null);
  const [exporting, setExporting] = useState(false);

  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [role, setRole] = useState('');
  const [action, setAction] = useState('');
  const [userId, setUserId] = useState('');
  // Date range (reference: From .. to). Default: the last 30 days up to today.
  const [dateFrom, setDateFrom] = useState(() => isoDay(new Date(Date.now() - 29 * 864e5)));
  const [dateTo, setDateTo] = useState(() => isoDay(new Date()));
  const [users, setUsers] = useState<User[]>([]);
  // Lot barcode for each lot id (the audit rows store the lot id).
  const [lotCodes, setLotCodes] = useState<Record<number, string>>({});

  const filters: AuditLogFilters = { q: debounced, role, action_type: action, user_id: userId, date_from: dateFrom, date_to: dateTo };
  const filterKey = JSON.stringify(filters);
  const lastKey = useRef(filterKey);

  // Wait for a pause in typing before searching.
  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 350);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    fetchAuditActions().then(setActions).catch(() => {});
    fetchUsers().then((u) => setUsers([...u].sort((a, b) => a.full_name.localeCompare(b.full_name)))).catch(() => {});
    fetchBatches()
      .then((bs) => setLotCodes(Object.fromEntries(bs.map((b) => [b.batch_id, b.lot_number]))))
      .catch(() => {});
  }, []);

  const load = async (p: number) => {
    try {
      setIsLoading(true);
      setError('');
      const res = await fetchAuditLogsPage(filters, p, PAGE_SIZE);
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the audit trail.');
    } finally {
      setIsLoading(false);
    }
  };

  // A changed filter goes back to page 1; paging reloads the same filter.
  useEffect(() => {
    if (lastKey.current !== filterKey) {
      lastKey.current = filterKey;
      if (page !== 1) { setPage(1); return; }
    }
    load(page);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey, page]);

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const from = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const to = Math.min(total, page * PAGE_SIZE);
  // The date range is always set; "filters" are the search, role, user and action (reference auclear).
  const hasFilters = !!(debounced || role || action || userId);

  const clearFilters = () => {
    setSearch(''); setDebounced(''); setRole(''); setAction(''); setUserId('');
  };

  // Action types grouped by kind, in the reference's order.
  const actionGroups = CATEGORY_ORDER
    .map((cat) => ({ cat, codes: actions.filter((a) => categoryOf(a) === cat) }))
    .filter((g) => g.codes.length);

  const handleExport = async () => {
    try {
      setExporting(true);
      await downloadAuditCsv(filters);
    } catch (err) {
      window.alert(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="sv-page">
      {/* ── Page header (reference .au-head) ───────────────────────────────── */}
      <div className="au-head">
        <div>
          <h2>Audit logs</h2>
          <p className="sub">Every sign-in, inspection, decision, correction and user change, with who did it and when. Entries can’t be edited or deleted.</p>
        </div>
        <button type="button" className="btn au-dl" onClick={handleExport} disabled={exporting || total === 0} title="Download the filtered log (opens in Excel)">
          <Download className="w-4 h-4" aria-hidden="true" />
          {exporting ? 'Preparing…' : 'Download Excel'}
        </button>
      </div>

      {/* ── Filters (reference .au-filters) ────────────────────────────────── */}
      <div className="au-filters">
        <label className="au-search">
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.8" /><path d="M16 16l4 4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search barcode, user or details"
            autoComplete="off"
            aria-label="Search logs"
          />
        </label>
        <div className="au-grid">
          <div className="au-f au-date">
            <span>Date range</span>
            <div>
              <DateField id="aufrom" label="From date" value={dateFrom} max={dateTo || undefined} onChange={setDateFrom} />
              <em>to</em>
              <DateField id="auto" label="To date" value={dateTo} min={dateFrom || undefined} onChange={setDateTo} />
            </div>
          </div>
          <label className="au-f">
            <span>Role</span>
            <select value={role} onChange={(e) => setRole(e.target.value)}>
              {ROLES.map((r) => <option key={r.id || 'all'} value={r.id}>{r.label}</option>)}
            </select>
          </label>
          <label className="au-f">
            <span>User</span>
            <select value={userId} onChange={(e) => setUserId(e.target.value)}>
              <option value="">All users</option>
              {users.map((u) => <option key={u.user_id} value={String(u.user_id)}>{u.full_name}</option>)}
            </select>
          </label>
          <label className="au-f">
            <span>Action</span>
            <select value={action} onChange={(e) => setAction(e.target.value)}>
              <option value="">All actions</option>
              {actionGroups.map((g) => (
                <optgroup key={g.cat} label={g.cat}>
                  {g.codes.map((a) => <option key={a} value={a}>{describeAction(a).label}</option>)}
                </optgroup>
              ))}
            </select>
          </label>
        </div>
        <div className="au-foot">
          <span className="sub">{total} {total === 1 ? 'entry' : 'entries'}{hasFilters ? ' match your filters' : ' in this date range'}</span>
          {hasFilters && <button type="button" className="linkbtn" onClick={clearFilters}>Clear filters</button>}
        </div>
      </div>

      {error && <div className="errmsg">{error}</div>}

      {/* ── Table (reference .sv-card.flush > .vt.sv-table + .pager) ───────── */}
      <div className="sv-card flush">
        {isLoading && items.length === 0 ? (
          <div className="adm-loading"><div className="adm-spin" />Loading audit logs…</div>
        ) : (
          <div className={`au-scroll ${isLoading ? 'busy' : ''}`}>
            <table className="vt sv-table ctable">
              <thead>
                <tr>
                  <th>Date and time</th>
                  <th>User</th>
                  <th>Role</th>
                  <th>Action</th>
                  <th>Lot barcode</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {items.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="sub au-empty">
                      {hasFilters ? 'No log entries match these filters.' : 'No audit log entries recorded yet.'}
                    </td>
                  </tr>
                ) : (
                  items.map((l) => {
                    const act = describeAction(l.action_type);
                    const who = actorOf(l);
                    return (
                      <tr key={l.log_id} className="click" onClick={() => setSelected(l)}>
                        <td className="nowrap ct-h">{fmtTime(l.created_at)}</td>
                        <td data-label="User">
                          <div className="person">
                            <span className="av">{(who.name || '?').charAt(0).toUpperCase()}</span>
                            <b>{who.name}</b>
                          </div>
                        </td>
                        <td data-label="Role">{rolePill(l.role)}</td>
                        <td className="nowrap" data-label="Action"><b>{act.label}</b><div className="sub">{categoryOf(l.action_type)}</div></td>
                        <td className="mono nowrap" data-label="Lot barcode">
                          {l.batch_id
                            ? (lotCodes[l.batch_id] || `Lot #${l.batch_id}`)
                            : l.sheet_id
                              ? <>{l.sheet_id}<div className="sub">Template</div></>
                              : <span className="sub">—</span>}
                        </td>
                        <td className="sub" data-label="Details"><div className="au-det" title={summarise(l.details)}>{summarise(l.details)}</div></td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}

        <div className="pager">
          <span className="sub">{total ? `Showing ${from}–${to} of ${total}` : '0 entries'}</span>
          <button type="button" className="btn" disabled={page <= 1 || isLoading} onClick={() => setPage((p) => p - 1)}>Previous</button>
          <span className="sub pg">Page {page} of {pages}</span>
          <button type="button" className="btn" disabled={page >= pages || isLoading} onClick={() => setPage((p) => p + 1)}>Next</button>
        </div>
      </div>

      {/* ── Event detail ──────────────────────────────────────────────────── */}
      {selected && <AuditDetail log={selected} onClose={() => setSelected(null)} />}
    </div>
  );
};

const AuditDetail: React.FC<{ log: AuditLogEntry; onClose: () => void }> = ({ log, onClose }) => {
  const act = describeAction(log.action_type);
  const who = actorOf(log);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const rows: [string, React.ReactNode][] = [
    ['Event ID', <span className="mono">#{log.log_id}</span>],
    ['When', fmtTime(log.created_at)],
    ['Who', <>{who.name} {who.sub && <span className="sub">{who.sub}</span>} {rolePill(log.role)}</>],
    ['Sheet', log.sheet_id ? <span className="mono">{log.sheet_id}</span> : '—'],
    ['Lot', log.batch_id ? <span className="mono">#{log.batch_id}</span> : '—'],
    ['IP address', log.ip_address ? <span className="mono">{log.ip_address}</span> : '—'],
    ['Browser', log.user_agent ? <span className="sub" style={{ fontSize: 12 }}>{log.user_agent}</span> : '—'],
  ];
  const details = log.details && Object.keys(log.details).length ? log.details : null;

  return (
    <>
      <div className="modal-bg no-print" onClick={onClose} />
      <div className="modal no-print" role="dialog" aria-modal="true" aria-label="Audit event details">
        <div className="modal-h">
          <div>
            <h3>{act.label}</h3>
            <span className="mono">{log.action_type}</span>
          </div>
          <button type="button" className="ghost" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="modal-b">
          <dl className="au-dl2">
            {rows.map(([k, v]) => (<React.Fragment key={k}><dt>{k}</dt><dd>{v}</dd></React.Fragment>))}
          </dl>
          <span className="lbl2">Details</span>
          {details ? (
            <pre className="au-json mono">{JSON.stringify(details, null, 2)}</pre>
          ) : (
            <p className="sub" style={{ margin: 0 }}>No extra details were recorded.</p>
          )}
        </div>
        <div className="modal-f">
          <span className="grow" />
          <button type="button" className="btn" onClick={onClose}>Close</button>
        </div>
      </div>
    </>
  );
};
