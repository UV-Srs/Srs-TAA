import { openIfNotSelecting } from '../lib/selection';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { fmtDateIST } from '../lib/time';
import {
  createBatch, fetchSheets, getExportUrl, findLotByCode,
  fetchDashKpis, fetchDashItemsPerDay, fetchDashFailedChecks, fetchDashPipeline, fetchDashDecisions,
  fetchDashAttention, fetchDashOperators, fetchDashSupervisors, type DashAttentionRow,
  downloadBatchReport, handleReportDownloadClick, resolveQR,
} from '../api';
import { SheetTemplate } from '../types';
import { onBatchCreated, onBatchUpdated, onCellUpdated, onSheetUpdated } from '../liveSync';
import { Plus, ExternalLink, AlertCircle, Download } from 'lucide-react';
import { CameraScanModal } from '../supervisor/components/CameraScanModal';
import { isLotMissingError, lotNotCreatedMessage } from '../lib/roles';
import { decodeImageFile, liveCameraAvailable } from '../lib/barcodeDecode';
import type { ProtoStatus } from '../supervisor/data/types';
import { waitTxt } from '../supervisor/logic/format';
import '../admin/dashboard.css';
import { DateField } from '../admin/DateField';
import { Pager, LOTS_PAGE_SIZE, PAGE_SIZE } from '../components/Pager';
import { useServerLots } from '../components/useServerLots';
import { useLiveFetch } from '../components/useLiveFetch';

/**
 * Admin dashboard: the reference design's "Team overview" (admDashboard in the LotSure v2 HTML):
 * period filter, scan card, KPIs, parts per day, most failed checks, lot pipeline, supervisor
 * decisions, needs attention, operators and supervisors. The numbers come from the live lot data
 * (/api/supervisor/workspace, the same data the supervisor screens use; read-only).
 * Below it: the lots table with New lot and PDF report (existing admin functions).
 */
interface AdminDashboardProps {
  onSelectBatch: (batchId: number) => void;
  onFilterLots?: (statusFilter: string) => void;
  /** Scan card: a registered lot was scanned / typed. */
  onBatchResolved: (batchId: number) => void;
  /** Scan card: a template QR / barcode was scanned. */
  onTemplateResolved: (sheetId: string) => void;
  /** Scan card: the code isn't registered yet, offer to create a batch for it. Not given for the
   *  Super Admin, who views lots but does not create them (no New Lot button either). */
  onUnregistered?: (code: string) => void;
  /** "View all ›" on the operators / supervisors cards. */
  onOpenTeam: () => void;
  /** Show the Operators and Supervisors cards (true for the Admin; the Super Admin's dashboard hides them). */
  showTeamCards?: boolean;
  /** Rows per page in "Needs attention" (Super Admin: 5; Admin: the usual page size). */
  attentionPageSize?: number;
}

type StatusFilter = 'all' | 'registered' | 'operator' | 'supervisor' | 'onhold' | 'completed';

/* ---------- reference helpers (admin section of the HTML) ---------- */
const ST_LBL: Record<ProtoStatus, string> = { registered: 'New', operator: 'Inspecting', supervisor: 'With supervisor', onhold: 'On hold', completed: 'Completed' };
const ST_CLS: Record<ProtoStatus, string> = { registered: 'neutral', operator: 'info', supervisor: 'warn', onhold: 'warn', completed: 'ok' };

const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/* Period presets for the Super Admin's "View" drop-down. Each one fills the From / To dates, so the
   whole dashboard (KPIs, charts, needs attention) follows the existing date filter. */
type PeriodPreset = 'today' | 'this_month' | 'last_month' | 'last_3_months';
const PERIOD_PRESETS: { id: PeriodPreset; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: 'this_month', label: 'This month' },
  { id: 'last_month', label: 'Last month' },
  { id: 'last_3_months', label: 'Last 3 months' },
];
/** Same day of the month `n` months back (clamped, e.g. 31 Mar -> 28/29 Feb). */
function monthsBack(now: Date, n: number): Date {
  const y = now.getFullYear();
  const m = now.getMonth() - n;
  const last = new Date(y, m + 1, 0).getDate();
  return new Date(y, m, Math.min(now.getDate(), last));
}
function presetRange(p: PeriodPreset, now = new Date()): { from: string; to: string } {
  switch (p) {
    // 1st of this month up to today.
    case 'this_month': return { from: isoDay(new Date(now.getFullYear(), now.getMonth(), 1)), to: isoDay(now) };
    // Rolling: same date last month up to today (e.g. 14 Nov - 14 Dec).
    case 'last_month': return { from: isoDay(monthsBack(now, 1)), to: isoDay(now) };
    case 'last_3_months': return { from: isoDay(monthsBack(now, 3)), to: isoDay(now) };
    default: return { from: '', to: '' }; // empty dates = today
  }
}
/** yyyy-mm-dd -> "14 Dec 2026" */
const longDay = (iso: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return '';
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return `${d.getDate()} ${d.toLocaleDateString('en-GB', { month: 'short' })} ${d.getFullYear()}`;
};
/** Text under the title: today's date, or "1 Dec 2026 - 14 Dec 2026" for a range. */
function periodText(from: string, to: string): string {
  const today = isoDay(new Date());
  if (!from && !to) return longDay(today);
  const f = from || to;
  const t = to || today;
  return f === t ? longDay(f) : `${longDay(f)} - ${longDay(t)}`;
}
const dLbl = (t: number) => new Date(t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
const niceMax = (v: number) => {
  if (v <= 4) return 4;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  return (n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
};
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

interface BarRow { label: string; v: number; tip: string }

/** Reference vBars(): vertical bar chart drawn as SVG. */
const VBars: React.FC<{ rows: BarRow[]; aria: string; empty: string }> = ({ rows, aria, empty }) => {
  const W = 560, H = 200, L = 40, R = 8, T = 12, B = 30, iw = W - L - R, ih = H - T - B;
  if (!rows.length) return <p className="sub dz-empty">{empty}</p>;
  const mx = niceMax(Math.max(...rows.map((r) => r.v), 1));
  const bw = Math.min(44, (iw / rows.length) * 0.6);
  const step = iw / rows.length;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="dz-svg" role="img" aria-label={aria}>
      {[0, 0.5, 1].map((f) => {
        const y = T + ih - ih * f;
        return (
          <g key={f}>
            <line x1={L} x2={W - R} y1={y} y2={y} className="dz-grid" />
            <text x={L - 8} y={y + 4} className="dz-ax" textAnchor="end">{Math.round(mx * f)}</text>
          </g>
        );
      })}
      {rows.map((r, i) => {
        const h = Math.max(r.v ? 2 : 0, (ih * r.v) / mx);
        const x = L + step * i + (step - bw) / 2;
        const y = T + ih - h;
        const rad = Math.min(4, h);
        return (
          <g key={i} className="dz-hit" data-tip={r.tip}>
            <rect x={L + step * i} y={T} width={step} height={ih} fill="transparent" />
            <path d={`M${x},${T + ih} V${y + rad} Q${x},${y} ${x + rad},${y} H${x + bw - rad} Q${x + bw},${y} ${x + bw},${y + rad} V${T + ih} Z`} className="dz-bar" />
            <text x={x + bw / 2} y={H - 10} className="dz-ax" textAnchor="middle">{r.label}</text>
          </g>
        );
      })}
    </svg>
  );
};

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  onSelectBatch, onBatchResolved, onTemplateResolved, onUnregistered, onOpenTeam, showTeamCards = true, attentionPageSize = PAGE_SIZE,
}) => {
  const [sheets, setSheets] = useState<SheetTemplate[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Period (reference admPeriodBar). Both boxes start empty; with no dates picked the dashboard
  // shows today. Picking only one end leaves the other side open.
  const [from, setFrom] = useState<string>('');
  const [to, setTo] = useState<string>('');

  // Super Admin period drop-down: chosen preset, open state and the unsaved custom dates.
  const [preset, setPreset] = useState<PeriodPreset | 'custom'>('today');
  const [periodOpen, setPeriodOpen] = useState(false);
  const [customDraft, setCustomDraft] = useState<{ from: string; to: string }>({ from: '', to: '' });
  const [showCustom, setShowCustom] = useState(false);
  const periodRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!periodOpen) return;
    const onDown = (e: MouseEvent) => {
      // The native date picker isn't in the DOM tree, so only close on clicks outside the menu.
      if (periodRef.current && !periodRef.current.contains(e.target as Node)) setPeriodOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setPeriodOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [periodOpen]);
  const pickPreset = (p: PeriodPreset) => {
    const r = presetRange(p);
    setFrom(r.from);
    setTo(r.to);
    setPreset(p);
    setShowCustom(false);
    setPeriodOpen(false);
  };
  const saveCustom = () => {
    if (!customDraft.from || !customDraft.to) return;
    setFrom(customDraft.from);
    setTo(customDraft.to);
    setPreset('custom');
    setPeriodOpen(false);
  };
  const presetLabel = preset === 'custom' ? 'Custom dates' : PERIOD_PRESETS.find((p) => p.id === preset)?.label;

  // Scan card (reference scanBar)
  const [scanText, setScanText] = useState('');
  const [scanErr, setScanErr] = useState('');
  const [scanBusy, setScanBusy] = useState(false);
  const [camOpen, setCamOpen] = useState(false);
  const photoRef = useRef<HTMLInputElement | null>(null);

  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedStatus, setSelectedStatus] = useState<StatusFilter>('all');

  const [isNewBatchOpen, setIsNewBatchOpen] = useState<boolean>(false);
  const [selectedSheetId, setSelectedSheetId] = useState<string>('');
  const [lotNumber, setLotNumber] = useState<string>('');
  const [lotQuantity, setLotQuantity] = useState<number>(450);
  const [isCreating, setIsCreating] = useState<boolean>(false);

  const rootRef = useRef<HTMLDivElement | null>(null);

  // Only the newest request may update the screen, so a slow older answer can't overwrite a newer one.
  const requestSeq = useRef(0);

  /** `silent` refreshes in the background (live updates): no spinner, and a failed refresh keeps what is shown. */
  const loadDashboard = async (silent = false) => {
    const seq = ++requestSeq.current;
    try {
      if (!silent) {
        setIsLoading(true);
        setErrorMsg(null);
      }
      // Templates for the New Lot dialog. Every dashboard section loads its own numbers from
      // GET /api/dashboard/... and the Lots table its pages from GET /api/lots (hooks below).
      const sList = await fetchSheets().catch(() => null);
      if (seq !== requestSeq.current) return;
      if (sList) {
        setSheets(sList);
        setSelectedSheetId((cur) => cur || (sList.length > 0 ? sList[0].sheet_id : ''));
      }
    } catch (err: any) {
      if (!silent) setErrorMsg(err.message || 'Failed to load dashboard.');
    } finally {
      if (seq === requestSeq.current && !silent) setIsLoading(false);
    }
  };

  useEffect(() => {
    loadDashboard();

    // Live: any lot, cell or template change on the server refreshes the numbers. Bursts of events
    // (an operator ticking many cells) are merged into one refresh.
    let timer: number | undefined;
    const refreshSoon = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => loadDashboard(true), 600);
    };
    const unsubs = [onBatchCreated(refreshSoon), onBatchUpdated(refreshSoon), onCellUpdated(refreshSoon), onSheetUpdated(refreshSoon)];

    // Safety net if the live connection drops: refresh every 30 s while the tab is visible,
    // and straight away when the tab becomes visible again.
    const poll = window.setInterval(() => { if (!document.hidden) loadDashboard(true); }, 30000);
    const onVisible = () => { if (!document.hidden) loadDashboard(true); };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      window.clearTimeout(timer);
      window.clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
      unsubs.forEach((u) => u());
    };
  }, []);

  // Chart tooltips (reference #ctip): any element with data-tip inside the dashboard.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let tip: HTMLDivElement | null = null;
    const pos = (e: PointerEvent) => {
      if (!tip) return;
      tip.style.left = `${Math.min(e.clientX + 14, window.innerWidth - tip.offsetWidth - 8)}px`;
      tip.style.top = `${e.clientY - tip.offsetHeight - 12}px`;
    };
    const over = (e: PointerEvent) => {
      const h = (e.target as Element | null)?.closest?.('[data-tip]') as HTMLElement | null;
      if (!h || !root.contains(h)) return;
      if (!tip) {
        tip = document.createElement('div');
        tip.id = 'ctip';
        tip.setAttribute('role', 'tooltip');
        root.appendChild(tip);
      }
      tip.textContent = h.dataset.tip || '';
      tip.classList.add('on');
      h.classList.add('hov');
      pos(e);
    };
    const move = (e: PointerEvent) => { if (tip?.classList.contains('on')) pos(e); };
    const out = (e: PointerEvent) => {
      const h = (e.target as Element | null)?.closest?.('[data-tip]');
      if (h) { h.classList.remove('hov'); tip?.classList.remove('on'); }
    };
    const hide = () => tip?.classList.remove('on');
    root.addEventListener('pointerover', over);
    root.addEventListener('pointermove', move);
    root.addEventListener('pointerout', out);
    document.addEventListener('scroll', hide, true);
    return () => {
      root.removeEventListener('pointerover', over);
      root.removeEventListener('pointermove', move);
      root.removeEventListener('pointerout', out);
      document.removeEventListener('scroll', hide, true);
      tip?.remove();
    };
  }, [isLoading]);

  /** Scan card / type-in box: same lookup as the old admin Scan tab. */
  const openCode = async (raw: string) => {
    const code = raw.trim();
    if (!code) { setScanErr('Scan a barcode or type its number.'); return; }
    setScanErr('');
    setScanBusy(true);
    try {
      const res = await resolveQR(code);
      if (res.batch_id) { setScanText(''); onBatchResolved(res.batch_id); return; }
      if (res.sheet_id) { setScanText(''); onTemplateResolved(res.sheet_id); return; }
      setScanErr(`Nothing found for “${code}”.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Super Admin (no onUnregistered): a code with no lot just says so; they don't create lots.
      if (!onUnregistered && isLotMissingError(err)) { setScanErr(lotNotCreatedMessage(code)); return; }
      if (msg.includes('NOT_REGISTERED') || msg.includes("isn't registered") || msg.includes('404')) {
        if (!onUnregistered) { setScanErr(lotNotCreatedMessage(code)); return; }
        setScanText('');
        onUnregistered(code);
        return;
      }
      setScanErr(msg || 'Could not find a checksheet for this code.');
    } finally {
      setScanBusy(false);
    }
  };

  /** "Upload photo": camera app (or file picker on desktop), decode the photo, then open it. */
  const handlePhoto = async (file: File) => {
    setScanErr('');
    setScanBusy(true);
    const code = await decodeImageFile(file).catch(() => null);
    setScanBusy(false);
    if (!code) {
      setScanErr('Couldn’t read a barcode in that photo. Try again closer and steadier, or type the number.');
      return;
    }
    setScanText(code);
    await openCode(code);
  };

  const handleCreateBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSheetId || !lotNumber) return;
    try {
      setIsCreating(true);
      const newBatch = await createBatch({
        sheet_id: selectedSheetId,
        lot_number: lotNumber,
        lot_quantity: Number(lotQuantity),
      });
      setIsNewBatchOpen(false);
      setLotNumber('');
      await loadDashboard();
      void lotsSrv.reload();
      onSelectBatch(newBatch.batch_id);
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to create new batch.');
    } finally {
      setIsCreating(false);
    }
  };

  // Lots table: one page at a time from the server (newest lot first), filtered and searched there.
  const lotsSrv = useServerLots(
    { q: searchQuery, status: selectedStatus === 'all' ? '' : selectedStatus, sort: 'created' },
    LOTS_PAGE_SIZE,
  );

  const handleBarcodeSearchKeyDown = async (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      const hit = await findLotByCode(searchQuery).catch(() => null);
      if (hit) onSelectBatch(hit.id);
    }
  };

  /* ---------- Dashboard sections: one server endpoint each (GET /api/dashboard/...) ----------
     The numbers are worked out on the server (backend/app/dashboard.py, same rules as before); each
     section loads and refreshes on its own. */
  const per = { from, to };
  const pkey = `${from}|${to}`;
  const kpiQ = useLiveFetch(() => fetchDashKpis(per), pkey);
  const daysQ = useLiveFetch(() => fetchDashItemsPerDay(per), pkey);
  const failQ = useLiveFetch(() => fetchDashFailedChecks(per), pkey);
  const pipeQ = useLiveFetch(() => fetchDashPipeline(), 'pipeline');
  const decQ = useLiveFetch(() => fetchDashDecisions(per), pkey);
  const [attPage, setAttPage] = useState(1);
  const attQ = useLiveFetch(() => fetchDashAttention(attPage, attentionPageSize), `${attPage}|${attentionPageSize}`);
  // Only the Admin's dashboard shows the Operators and Supervisors cards (2 rows each).
  const opsQ = useLiveFetch(() => fetchDashOperators(per, 2), pkey, showTeamCards);
  const supsQ = useLiveFetch(() => fetchDashSupervisors(per, 2), pkey, showTeamCards);

  // Needs attention shrank under the current page (live change): go to the last page that exists.
  const attTotal = attQ.data?.total ?? 0;
  const attPages = Math.max(1, Math.ceil(attTotal / attentionPageSize));
  useEffect(() => { if (attPage > attPages) setAttPage(attPages); }, [attPage, attPages]);

  const view = useMemo(() => {
    const k = kpiQ.data;
    const dec = decQ.data;
    const days = daysQ.data ?? [];
    const itemRows: BarRow[] = days.map((d) => {
      const t = Date.parse(`${d.day}T00:00:00`);
      return { label: dLbl(t), v: d.items, tip: `${dLbl(t)}: ${d.items.toLocaleString('en-IN')} part items in ${plural(d.lots, 'lot')}` };
    });
    const PIPE_CLS = { operator: 'p-insp', supervisor: 'p-wait', onhold: 'p-cancel', completed: 'p-done' } as const;
    const pipe = (pipeQ.data ?? []).map((x) => ({ k: x.key, n: x.label, c: PIPE_CLS[x.key], v: x.count }));
    const ptot = pipe.reduce((acc, x) => acc + x.v, 0) || 1;
    const top = failQ.data ?? [];
    const fmx = top.length ? top[0].count : 1;
    const ap = dec?.approved ?? 0;
    const rj = dec?.rejected ?? 0;
    const issue = (r: DashAttentionRow) =>
      r.kind === 'waiting' ? { iss: 'Waiting over 4 h', cls: 'warn', d: waitTxt(r.ts) }
        : r.kind === 'out_of_spec' ? { iss: 'Out-of-spec readings', cls: 'ng', d: `${r.count} reading${(r.count ?? 0) > 1 ? 's' : ''}` }
          : { iss: 'Reopened for correction', cls: 'info', d: r.note || '' };
    const att = (attQ.data?.items ?? []).map((r) => ({ l: r, ...issue(r) }));
    return {
      lotsInspected: k?.lots_inspected ?? 0,
      beingInspected: k?.being_inspected ?? 0,
      items: k?.part_items ?? 0,
      bad: k?.bad_parts ?? 0,
      completed: k?.lots_completed ?? 0,
      onHold: k?.on_hold ?? 0,
      kpiSpots: k?.spot_checks ?? 0,
      waiting: k?.waiting ?? 0,
      oldestWaitTs: k?.oldest_wait_ts ?? null,
      days, itemRows, pipe, ptot, top, fmx,
      ap, rj, spots: dec?.spot_checks ?? 0, spotNg: dec?.problems_found ?? 0, dsum: ap + rj || 1,
      att, attTotal,
      opRows: opsQ.data ?? [],
      supRows: supsQ.data ?? [],
    };
  }, [kpiQ.data, decQ.data, daysQ.data, pipeQ.data, failQ.data, attQ.data, opsQ.data, supsQ.data, attTotal]);

  // 25 rows per page (hooks must run before the early return below).

  if (isLoading) {
    return (
      <div className="sv-page dzpage">
        <div className="adm-loading">
          <div className="adm-spin" />
          Loading dashboard…
        </div>
      </div>
    );
  }

  const v = view;
  const onHoldInPeriod = v.onHold;

  const statusPill = (statusCat: StatusFilter) => {
    switch (statusCat) {
      case 'completed': return <span className="pill ok">Completed</span>;
      case 'onhold': return <span className="pill warn">On hold</span>;
      case 'supervisor': return <span className="pill warn">With supervisor</span>;
      case 'operator': return <span className="pill info">Inspecting</span>;
      default: return <span className="pill neutral">Not scanned</span>;
    }
  };

  return (
    <div className="sv-page dzpage" ref={rootRef}>
      {/* ── Title + period (reference sv-hello + admPeriodBar) ── */}
      <div className="sv-hello">
        <div>
          <h2>Team Overview</h2>
          {/* Selected period: today's date, or the range, e.g. "1 Dec 2026 - 14 Dec 2026" */}
          <p className="sub dz-today">{periodText(from, to)}</p>
        </div>
        <div className="dz-period">
          <div className="dz-pmenu-wrap" ref={periodRef}>
            <button
              type="button"
              className="dz-preset dz-pmenu-btn"
              aria-haspopup="menu"
              aria-expanded={periodOpen}
              aria-label={`View period: ${presetLabel}`}
              onClick={() => {
                setPeriodOpen((o) => !o);
                setShowCustom(preset === 'custom');
                setCustomDraft(preset === 'custom' ? { from, to } : { from: '', to: '' });
              }}
            >
              <svg className="dz-pmenu-cal" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                <path d="M5 6h14v14H5zM5 10h14M9 4v4M15 4v4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span className="dz-pmenu-lbl">{presetLabel}</span>
              <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            {periodOpen && (
              <div className="dz-pmenu" role="menu">
                {PERIOD_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={preset === p.id}
                    className={`dz-pmenu-item${preset === p.id ? ' on' : ''}`}
                    onClick={() => pickPreset(p.id)}
                  >
                    {p.label}
                  </button>
                ))}
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={preset === 'custom'}
                  className={`dz-pmenu-item${preset === 'custom' || showCustom ? ' on' : ''}`}
                  onClick={() => setShowCustom(true)}
                >
                  Custom dates
                </button>
                {showCustom && (
                  <div className="dz-pmenu-custom">
                    <label htmlFor="pfrom" className="sub">From</label>
                    <DateField
                      id="pfrom" label="From date" value={customDraft.from}
                      max={customDraft.to || isoDay(new Date())}
                      onChange={(v) => setCustomDraft((d) => ({ ...d, from: v }))}
                    />
                    <label htmlFor="pto" className="sub">To</label>
                    <DateField
                      id="pto" label="To date" value={customDraft.to}
                      min={customDraft.from || undefined} max={isoDay(new Date())}
                      onChange={(v) => setCustomDraft((d) => ({ ...d, to: v }))}
                    />
                    <button
                      type="button"
                      className="btn primary dz-pmenu-save"
                      disabled={!customDraft.from || !customDraft.to || customDraft.from > customDraft.to}
                      onClick={saveCustom}
                    >
                      Save
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {errorMsg && (
        <div className="errmsg">
          <AlertCircle className="w-4 h-4" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* ── Scan card (reference scanBar) ── */}
      <div className="home-top dashscan">
        {/* Picture and title only (not clickable). The camera opens from "Scan with camera". */}
        <div className="scancard">
          <span className="beam" aria-hidden="true"><span /></span>
          <span>
            <span className="ready"><i />Ready to scan</span>
            <h2>Scan a lot</h2>
            <span className="sub">The lot opens with its status or report.</span>
          </span>
        </div>
        <div className="home-type">
          <form className="typebox" onSubmit={(e) => { e.preventDefault(); openCode(scanText); }}>
            <input
              className="mono"
              placeholder="Or enter the barcode number"
              value={scanText}
              onChange={(e) => setScanText(e.target.value)}
              autoComplete="off"
              autoCapitalize="characters"
              aria-label="Barcode number"
            />
            <button type="submit" className="btn primary" disabled={scanBusy}>Open</button>
          </form>
          {scanErr && <p className="err scanerr">{scanErr}</p>}
          <div className="dz-scanacts">
            <button type="button" className="btn primary" onClick={() => { setScanErr(''); if (liveCameraAvailable()) setCamOpen(true); else photoRef.current?.click(); }} disabled={scanBusy}>Scan with camera</button>
            <button type="button" className="btn" onClick={() => photoRef.current?.click()} disabled={scanBusy}>Upload photo</button>
          </div>
          <input
            ref={photoRef}
            type="file"
            accept="image/*"
            capture="environment"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void handlePhoto(file);
            }}
          />
        </div>
      </div>

      {/* ── KPIs ── */}
      <div className="dz-kpis">
        <div className="dz-kpi">
          <span className="dz-kl">Lots inspected</span>
          <b>{v.lotsInspected}</b>
          <span className="dz-ks">{v.beingInspected} being inspected now</span>
        </div>
        <div className="dz-kpi">
          <span className="dz-kl">Part items checked</span>
          <b>{v.items.toLocaleString('en-IN')}</b>
          <span className="dz-ks">{v.bad} bad part{v.bad === 1 ? '' : 's'} found</span>
        </div>
        <div className="dz-kpi">
          <span className="dz-kl">Lots completed</span>
          <b>{v.completed}</b>
          <span className="dz-ks">{onHoldInPeriod ? `${onHoldInPeriod} on hold, ` : ''}{v.kpiSpots} spot checks</span>
        </div>
        <div className={`dz-kpi ${v.waiting ? 'warn' : ''}`}>
          <span className="dz-kl">Waiting for supervisor</span>
          <b>{v.waiting}</b>
          <span className="dz-ks">{v.waiting ? `Oldest ${waitTxt(v.oldestWaitTs).replace('waiting ', '')}` : 'Nothing waiting'}</span>
        </div>
      </div>

      {/* ── Parts per day + most failed checks ── */}
      <div className="dz-row">
        <section className="dz-card">
          <div className="dz-h">
            <h3>Part items inspected per day</h3>
            <span className="sub">Last {v.days.length} working day{v.days.length === 1 ? '' : 's'}</span>
          </div>
          <VBars rows={v.itemRows} aria="Part items inspected per day" empty="No inspections in this period." />
        </section>
        <section className="dz-card">
          <div className="dz-h">
            <h3>Most failed checks</h3>
            <span className="sub">Operator findings in this period</span>
          </div>
          {v.top.length ? (
            <div className="dz-hb">
              {v.top.map(({ id, name, count: n }) => (
                <div key={id} className="dz-hbr" data-tip={`${name}: ${n} time${n > 1 ? 's' : ''}`}>
                  <span>{name}</span>
                  <span className="dz-hbt"><i style={{ width: `${(n / v.fmx) * 100}%` }} /></span>
                  <b>{n}</b>
                </div>
              ))}
            </div>
          ) : (
            <p className="sub dz-empty">No failed checks in this period.</p>
          )}
        </section>
      </div>

      {/* ── Lot pipeline + supervisor decisions ── */}
      <div className="dz-row">
        <section className="dz-card">
          <div className="dz-h">
            <h3>Lot pipeline</h3>
          </div>
          <div className="dz-stack" role="img" aria-label="Lots by status">
            {v.pipe.some((p) => p.v)
              ? v.pipe.filter((p) => p.v).map((p) => (
                  <i key={p.k} className={p.c} style={{ flex: p.v }} data-tip={`${p.n}: ${plural(p.v, 'lot')}`} />
                ))
              : <i className="p-none" style={{ flex: 1 }} />}
          </div>
          <ul className="dz-legend">
            {v.pipe.map((p) => (
              <li key={p.k}><i className={p.c} /><span>{p.n}</span><b>{p.v}</b><em>{Math.round((p.v / v.ptot) * 100)}%</em></li>
            ))}
          </ul>
        </section>
        <section className="dz-card">
          <div className="dz-h">
            <h3>Supervisor decisions</h3>
          </div>
          <div className="dz-stack" role="img" aria-label="Supervisor decisions">
            {v.ap > 0 && <i className="p-done" style={{ flex: v.ap }} data-tip={`Approved: ${v.ap}`} />}
            {v.rj > 0 && <i className="p-rej" style={{ flex: v.rj }} data-tip={`Rejected: ${v.rj}`} />}
            {v.ap + v.rj === 0 && <i className="p-none" style={{ flex: 1 }} />}
          </div>
          <ul className="dz-legend">
            <li><i className="p-done" /><span>Approved (changed to good)</span><b>{v.ap}</b><em>{Math.round((v.ap / v.dsum) * 100)}%</em></li>
            <li><i className="p-rej" /><span>Rejected (confirmed bad)</span><b>{v.rj}</b><em>{Math.round((v.rj / v.dsum) * 100)}%</em></li>
            <li><i className="p-spot" /><span>Spot checks done</span><b>{v.spots}</b><em /></li>
            <li><i className="p-rej" /><span>Problems found by supervisor</span><b>{v.spotNg}</b><em /></li>
          </ul>
        </section>
      </div>

      {/* ── Needs attention ── */}
      <section className="dz-card">
        <div className="dz-h">
          <h3>Needs attention</h3>
          <span className="sub">{v.attTotal ? `${v.attTotal} item${v.attTotal > 1 ? 's' : ''}` : 'All clear'}</span>
        </div>
        {v.attTotal ? (
          <table className="vt dz-t ctable">
            <thead><tr><th>Lot barcode</th><th>Issue</th><th>Details</th><th>Status</th></tr></thead>
            <tbody>
              {v.att.map(({ l, iss, cls, d }, i) => (
                <tr key={`${l.id}-${i}`} className="click" onClick={openIfNotSelecting(() => onSelectBatch(l.id))}>
                  <td className="ct-h"><span className="mono">{l.code}</span><div className="sub">{l.name}</div></td>
                  <td data-label="Issue"><span className={`pill ${cls} sm`}>{iss}</span></td>
                  <td className="sub" data-label="Details">{d}</td>
                  <td data-label="Status"><span className={`pill ${ST_CLS[l.status]}`}>{ST_LBL[l.status]}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="sub dz-empty">No lots need your attention.</p>
        )}
        {v.attTotal > 0 && (
          <Pager
            page={Math.min(attPage, attPages)} pages={attPages} total={v.attTotal}
            from={(Math.min(attPage, attPages) - 1) * attentionPageSize + 1}
            to={Math.min(v.attTotal, Math.min(attPage, attPages) * attentionPageSize)}
            onPage={setAttPage}
          />
        )}
      </section>

      {/* ── Operators + supervisors (not on the Super Admin's dashboard) ── */}
      {showTeamCards && (
      <div className="dz-row">
        <section className="dz-card">
          <div className="dz-h">
            <h3>Operators</h3>
            <button type="button" className="linkbtn dz-va" onClick={onOpenTeam}>View all ›</button>
          </div>
          <table className="vt dz-t ctable">
            <thead><tr><th>Name</th><th className="n">Lots</th><th className="n">Part items</th><th className="n">Bad</th><th>Bad rate</th><th>Now</th></tr></thead>
            <tbody>
              {v.opRows.length ? v.opRows.slice(0, 2).map((r) => (
                <tr key={r.id}>
                  <td className="ct-h"><b>{r.name}</b></td>
                  <td className="n" data-label="Lots">{r.lots}</td>
                  <td className="n" data-label="Part items">{r.items.toLocaleString('en-IN')}</td>
                  <td className="n" data-label="Bad">{r.bad}</td>
                  <td data-label="Bad rate"><span className="dz-mini"><i className={r.rate > 1 ? 'over' : ''} style={{ width: `${Math.min(100, (r.rate / 3) * 100)}%` }} /></span> {r.rate.toFixed(2)}%</td>
                  <td data-label="Now">{r.current ? <span className="pill info sm">{r.current.done}/{r.current.qty}</span> : <span className="sub">Idle</span>}</td>
                </tr>
              )) : <tr><td colSpan={6} className="sub">No operators yet.</td></tr>}
            </tbody>
          </table>
        </section>
        <section className="dz-card">
          <div className="dz-h">
            <h3>Supervisors</h3>
            <button type="button" className="linkbtn dz-va" onClick={onOpenTeam}>View all ›</button>
          </div>
          <table className="vt dz-t ctable">
            <thead><tr><th>Name</th><th className="n">Lots reviewed</th><th className="n">Approved</th><th className="n">Rejected</th><th className="n">Out of spec</th></tr></thead>
            <tbody>
              {v.supRows.length ? v.supRows.slice(0, 2).map((r) => (
                <tr key={r.id}>
                  <td className="ct-h"><b>{r.name}</b></td>
                  <td className="n" data-label="Lots reviewed">{r.lots}</td>
                  <td className="n" data-label="Approved">{r.approved}</td>
                  <td className="n" data-label="Rejected">{r.rejected}</td>
                  <td className="n" data-label="Out of spec">{r.out_of_spec}</td>
                </tr>
              )) : <tr><td colSpan={5} className="sub">No supervisors yet.</td></tr>}
            </tbody>
          </table>
        </section>
      </div>
      )}

      {/* ── Lots (existing admin functions: new batch, print label, PDF report) ── */}
      <section className="dz-card dz-lots">
        <div className="dz-h">
          <h3>Lots <span className="dz-count">{lotsSrv.data?.total_all ?? 0} total</span></h3>
          {onUnregistered && (
          <button
            type="button"
            onClick={() => {
              // Template Rules: start from the selected template's standard lot size (still editable).
              const t = sheets.find((s) => s.sheet_id === selectedSheetId);
              if (t?.lot_size) setLotQuantity(t.lot_size);
              setIsNewBatchOpen(true);
            }}
            className="btn primary dz-newbatch"
          >
            <Plus className="w-4 h-4" />
            New Lot
          </button>
          )}
        </div>
        <div className="sv-tools">
          <input
            type="text"
            className="search mono"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={handleBarcodeSearchKeyDown}
            placeholder="Search or scan barcode"
            aria-label="Search lots by barcode"
            autoComplete="off"
          />
          <select value={selectedStatus} onChange={(e) => setSelectedStatus(e.target.value as StatusFilter)} aria-label="Filter by status">
            <option value="all">All statuses</option>
            <option value="registered">Not scanned</option>
            <option value="operator">Inspecting</option>
            <option value="supervisor">With supervisor</option>
            <option value="onhold">On hold</option>
            <option value="completed">Completed</option>
          </select>
        </div>

        <div className="tbl">
          <table className="vt sv-table ctable">
            <thead>
              <tr>
                <th>Lot barcode</th>
                <th>Part no.</th>
                <th>Operator</th>
                <th>Supervisor</th>
                <th className="n">Part items</th>
                <th className="n">Bad</th>
                <th>Status</th>
                <th>Updated</th>
                <th className="acts" aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {lotsSrv.loading && !lotsSrv.data ? (
                <tr><td colSpan={9} className="sub" style={{ padding: 22, textAlign: 'center' }}>Loading lots…</td></tr>
              ) : lotsSrv.rows.length === 0 ? (
                <tr>
                  <td colSpan={9} className="sub" style={{ padding: 22, textAlign: 'center' }}>
                    {!lotsSrv.data?.total_all
                      ? 'No batches yet. Create one to get started.'
                      : searchQuery.trim()
                      ? `No lot matches “${searchQuery}”.`
                      : 'No lots with this status.'}
                  </td>
                </tr>
              ) : (
                lotsSrv.rows.map((r) => {
                  const lot = {
                    batch_id: r.id, lot_number: r.code, lot_name: `Lot ${r.code.slice(-9, -3) || r.id}`,
                    part_no: r.part_no || '—', part_name: r.part_name || '—', lot_quantity: r.qty,
                    status_category: r.status as StatusFilter, operator_name: r.prepared_by_name || '—',
                    supervisor_name: r.checked_by_name || '—', ng_count: r.ng_count, rev: r.round,
                    updated_short: fmtDateIST(r.updated_at || r.date || ''),
                  };
                  return (
                  <tr key={lot.batch_id} onClick={openIfNotSelecting(() => onSelectBatch(lot.batch_id))} className="click">
                    <td className="ct-h">
                      <span className="mono">{lot.lot_number}</span>
                      <div className="sub">{lot.lot_name}</div>
                    </td>
                    <td data-label="Part no.">
                      <span className="mono">{lot.part_no}</span>
                      <div className="sub">{lot.part_name}</div>
                    </td>
                    <td data-label="Operator">{lot.operator_name}</td>
                    <td data-label="Supervisor">{lot.supervisor_name}</td>
                    <td className="n" data-label="Part items">{lot.lot_quantity}</td>
                    <td data-label="Bad" className={`n ${typeof lot.ng_count === 'number' && lot.ng_count > 0 ? 'ngc' : ''}`}>
                      {typeof lot.ng_count === 'number' ? lot.ng_count : '—'}
                    </td>
                    <td data-label="Status">
                      {statusPill(lot.status_category)}
                      {lot.rev > 1 && <> <span className="pill neutral sm">Rev {lot.rev}</span></>}
                    </td>
                    <td className="sub nowrap" data-label="Updated">{lot.updated_short}</td>
                    <td className="acts" onClick={(e) => e.stopPropagation()}>
                      <button type="button" onClick={() => onSelectBatch(lot.batch_id)} className="ibtn" title="Open checksheet" aria-label={`Open checksheet for ${lot.lot_number}`}>
                        <ExternalLink className="w-4 h-4" />
                      </button>
                      {lot.status_category === 'registered' || lot.status_category === 'operator' ? (
                        // No report yet: the lot is not scanned, or the operator is still inspecting it.
                        <button
                          type="button"
                          className="ibtn"
                          style={{ opacity: 0.4, cursor: 'not-allowed' }}
                          title={lot.status_category === 'registered'
                            ? 'Report cannot be downloaded: this lot is not yet scanned.'
                            : 'Report cannot be downloaded: this lot is still with the operator.'}
                          aria-label={`Report for ${lot.lot_number} cannot be downloaded yet`}
                          onClick={() => window.alert(lot.status_category === 'registered'
                            ? 'The report cannot be downloaded because this lot is not yet scanned.'
                            : 'The report cannot be downloaded because this lot is still with the operator.')}
                        >
                          <Download className="w-4 h-4" />
                        </button>
                      ) : (
                        <a
                          href={getExportUrl(lot.batch_id, 'pdf')}
                          download
                          onClick={(e) => handleReportDownloadClick(e, () => downloadBatchReport(lot.batch_id, 'pdf'))}
                          className="ibtn"
                          title="Download PDF report"
                          aria-label={`Download PDF report for ${lot.lot_number}`}
                        >
                          <Download className="w-4 h-4" />
                        </a>
                      )}
                    </td>
                  </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {lotsSrv.error && <p className="err">{lotsSrv.error}</p>}
        <Pager {...lotsSrv.pager} />
      </section>

      {/* ── New lot modal ── */}
      {isNewBatchOpen && (
        <>
          <div className="modal-bg" />
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="nb-title">
            <form onSubmit={handleCreateBatch}>
              <div className="modal-h">
                <h3 id="nb-title">New Lot</h3>
                <button type="button" className="ghost" onClick={() => setIsNewBatchOpen(false)} aria-label="Close">✕</button>
              </div>
              <div className="modal-b">
                {errorMsg && (
                  <div className="errmsg" style={{ margin: 0 }}>
                    <AlertCircle className="w-4 h-4" />
                    <span>{errorMsg}</span>
                  </div>
                )}
                <label className="fld">
                  <span>Sheet / template</span>
                  {sheets.length === 0 ? (
                    <p className="sub" style={{ margin: 0 }}>No sheets available. Create a sheet template first.</p>
                  ) : (
                    <select
                      value={selectedSheetId}
                      onChange={(e) => {
                        setSelectedSheetId(e.target.value);
                        // Template Rules: start from this template's standard lot size (still editable).
                        const t = sheets.find((s) => s.sheet_id === e.target.value);
                        if (t?.lot_size) setLotQuantity(t.lot_size);
                      }}
                      required
                    >
                      {sheets.map((s) => (
                        <option key={s.sheet_id} value={s.sheet_id}>{s.part_name || s.sheet_id}</option>
                      ))}
                    </select>
                  )}
                </label>
                <label className="fld">
                  <span>Lot number / barcode</span>
                  <input type="text" className="mono" value={lotNumber} onChange={(e) => setLotNumber(e.target.value)} required placeholder="e.g. 1234567890123" />
                </label>
                <label className="fld">
                  <span>Lot quantity</span>
                  <input type="number" min={1} value={lotQuantity} onChange={(e) => setLotQuantity(Number(e.target.value))} required />
                </label>
              </div>
              <div className="modal-f">
                <span className="grow" />
                <button type="button" onClick={() => setIsNewBatchOpen(false)} className="btn">Cancel</button>
                <button type="submit" disabled={isCreating || !selectedSheetId || !lotNumber} className="btn primary">
                  {isCreating ? 'Creating…' : 'Create lot'}
                </button>
              </div>
            </form>
          </div>
        </>
      )}

      {camOpen && (
        <CameraScanModal
          onDetected={(code) => { setCamOpen(false); setScanText(code); openCode(code); }}
          onUnavailable={(msg) => { setCamOpen(false); setScanErr(msg); }}
          onClose={() => setCamOpen(false)}
        />
      )}
    </div>
  );
};
