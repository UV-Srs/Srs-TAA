import React, { useState, useEffect, useMemo, useRef } from 'react';
import { fmtDateIST } from '../lib/time';
import {
  apiRequest, fetchProgressDashboard, createBatch, fetchSheets, getExportUrl,
  downloadBatchReport, handleReportDownloadClick, resolveQR,
} from '../api';
import { SheetTemplate } from '../types';
import { onBatchCreated, onBatchUpdated, onCellUpdated, onSheetUpdated } from '../liveSync';
import { Plus, ExternalLink, AlertCircle, Download } from 'lucide-react';
import { CameraScanModal } from '../supervisor/components/CameraScanModal';
import { isLotMissingError, lotNotCreatedMessage } from '../lib/roles';
import { decodeImageFile, liveCameraAvailable } from '../lib/barcodeDecode';
import type { Lot, ProtoStatus, Workspace } from '../supervisor/data/types';
import { doneN, itemById, lotTs, spotsOf, stats } from '../supervisor/logic/rules';
import { shortName, waitTxt } from '../supervisor/logic/format';
import '../admin/dashboard.css';
import { DateField } from '../admin/DateField';
import { Pager, usePagination } from '../components/Pager';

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
}

type StatusFilter = 'all' | 'registered' | 'operator' | 'supervisor' | 'onhold' | 'completed';

interface LotItem {
  batch_id: number;
  lot_number: string;
  lot_name: string;
  sheet_id: string;
  part_no: string;
  part_name: string;
  lot_quantity: number;
  status: string;
  status_category: StatusFilter;
  operator_name: string;
  supervisor_name: string;
  ng_count: number | null;
  items_checked: number;
  rev: number;
  updated_at?: string;
  updated_short: string;
}

/* ---------- reference helpers (admin section of the HTML) ---------- */
const ST_LBL: Record<ProtoStatus, string> = { registered: 'New', operator: 'Inspecting', supervisor: 'With supervisor', onhold: 'On hold', completed: 'Completed' };
const ST_CLS: Record<ProtoStatus, string> = { registered: 'neutral', operator: 'info', supervisor: 'warn', onhold: 'warn', completed: 'ok' };

const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const ms = (iso: string | null | undefined): number | null => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? null : t;
};
const dayKey = (t: number) => { const x = new Date(t); return new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(); };
const dLbl = (t: number) => new Date(t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
const niceMax = (v: number) => {
  if (v <= 4) return 4;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  return (n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
};
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const isBadPart = (p: Lot['parts'][number]): p is Extract<NonNullable<Lot['parts'][number]>, { r: 'NG' }> => !!p && p.r === 'NG';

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
  onSelectBatch, onBatchResolved, onTemplateResolved, onUnregistered, onOpenTeam,
}) => {
  const [data, setData] = useState<any>(null);
  const [ws, setWs] = useState<Workspace | null>(null);
  const [sheets, setSheets] = useState<SheetTemplate[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Period (reference admPeriodBar). Both boxes start empty; with no dates picked the dashboard
  // shows today. Picking only one end leaves the other side open.
  const [from, setFrom] = useState<string>('');
  const [to, setTo] = useState<string>('');
  const hasRange = !!(from || to);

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
      const [prog, sList, wsp] = await Promise.all([
        fetchProgressDashboard().catch(() => null),
        fetchSheets().catch(() => null),
        apiRequest<Workspace>('/api/supervisor/workspace').catch(() => null),
      ]);
      if (seq !== requestSeq.current) return;
      if (prog || !silent) setData(prog);
      if (wsp || !silent) setWs(wsp);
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

  /** "Take photo and scan": camera app (or file picker on desktop), decode the photo, then open it. */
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
      onSelectBatch(newBatch.batch_id);
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to create new batch.');
    } finally {
      setIsCreating(false);
    }
  };

  const allLots = useMemo<LotItem[]>(() => {
    const backendBatches = data?.batches || [];
    return backendBatches.map((b: any) => {
      let category: StatusFilter = 'registered';
      if (['APPROVED', 'REJECTED'].includes(b.status)) category = 'completed';
      else if (['ON_HOLD', 'hold'].includes(b.status)) category = 'onhold';
      else if (['OPERATOR_APPROVED', 'OPERATOR_REJECTED', 'SUPERVISOR_IN_PROGRESS'].includes(b.status)) category = 'supervisor';
      else if (['OPERATOR_IN_PROGRESS', 'op_progress'].includes(b.status)) category = 'operator';

      return {
        batch_id: b.batch_id,
        lot_number: b.lot_number,
        lot_name: `Lot ${b.lot_number.slice(-9, -3) || b.batch_id}`,
        sheet_id: b.sheet_id,
        part_no: b.part_no || '—',
        part_name: b.part_name || '—',
        lot_quantity: b.lot_quantity || 0,
        status: b.status,
        status_category: category,
        operator_name: b.operator_name || '—',
        supervisor_name: b.supervisor_name || '—',
        ng_count: typeof b.ng_count === 'number' ? b.ng_count : null,
        items_checked: typeof b.items_checked === 'number' ? b.items_checked : 0,
        rev: b.round || 1,
        updated_at: b.updated_at || b.created_at,
        updated_short: fmtDateIST(b.updated_at || b.created_at),
      };
    });
  }, [data]);

  const displayedLots = useMemo<LotItem[]>(() => {
    return allLots.filter((lot) => {
      if (selectedStatus !== 'all' && lot.status_category !== selectedStatus) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const matches =
          lot.lot_number.toLowerCase().includes(q) ||
          lot.lot_name.toLowerCase().includes(q) ||
          lot.operator_name.toLowerCase().includes(q) ||
          lot.supervisor_name.toLowerCase().includes(q);
        if (!matches) return false;
      }
      return true;
    });
  }, [allLots, selectedStatus, searchQuery]);

  const handleBarcodeSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      const exactMatch = allLots.find((l) => l.lot_number.toLowerCase() === searchQuery.trim().toLowerCase());
      if (exactMatch) onSelectBatch(exactMatch.batch_id);
    }
  };

  /* ---------- Team overview numbers (reference admDashboard + teamNums) ---------- */
  const view = useMemo(() => {
    const lotsAll = ws?.lots ?? [];
    const users = ws?.users ?? [];
    // No dates picked: today only.
    const today = isoDay(new Date());
    const fromD = from || (to ? '' : today);
    const toD = to || (from ? '' : today);
    const f = fromD ? Date.parse(`${fromD}T00:00:00`) : -Infinity;
    const t = toD ? Date.parse(`${toD}T23:59:59.999`) : Infinity;
    const inPeriod = (d: number | null) => d != null && d >= f && d <= t;
    const opAt = (l: Lot) => ms(l.op?.at);
    const supAt = (l: Lot) => ms(l.sup?.at);
    const ngOf = (l: Lot) => l.parts.filter(isBadPart).length;
    const st = (l: Lot) => (ws ? stats(ws, l) : { bad: [] as unknown[] });

    const lots = lotsAll.filter((l) => l.op && inPeriod(opAt(l)));
    const items = lots.reduce((a, l) => a + l.qty, 0);
    const bad = lots.reduce((a, l) => a + ngOf(l), 0);
    const done = lotsAll.filter((l) => l.status === 'completed' && l.sup && inPeriod(supAt(l)));
    const wait = lotsAll.filter((l) => l.status === 'supervisor').sort((a, b) => lotTs(a) - lotTs(b));
    const insp = lotsAll.filter((l) => l.status === 'operator');

    // parts per day (operator submit date), last 10 days with data
    const byDay: Record<number, { items: number; bad: number; lots: number }> = {};
    lots.forEach((l) => {
      const k = dayKey(opAt(l) as number);
      const o = byDay[k] || (byDay[k] = { items: 0, bad: 0, lots: 0 });
      o.items += l.qty; o.bad += ngOf(l); o.lots++;
    });
    const days = Object.keys(byDay).map(Number).sort((a, b) => a - b).slice(-10);
    const itemRows: BarRow[] = days.map((k) => ({
      label: dLbl(k), v: byDay[k].items,
      tip: `${dLbl(k)}: ${byDay[k].items.toLocaleString('en-IN')} part items in ${plural(byDay[k].lots, 'lot')}`,
    }));

    // pipeline (all lots, right now)
    const pipe = ([['operator', 'Inspecting', 'p-insp'], ['supervisor', 'With supervisor', 'p-wait'], ['onhold', 'On hold', 'p-cancel'], ['completed', 'Completed', 'p-done']] as const)
      .map(([k, n, c]) => ({ k, n, c, v: lotsAll.filter((l) => l.status === k).length }));
    const ptot = pipe.reduce((a, p) => a + p.v, 0) || 1;

    // supervisor decisions on parts the operator marked bad
    const rev = lotsAll.filter((l) => l.sup && (l.status === 'completed' || l.status === 'onhold') && inPeriod(supAt(l)));
    const dec = (ls: Lot[], v: string) => ls.reduce((a, l) => a + l.parts.filter((p) => isBadPart(p) && p.disp === v).length, 0);
    const ap = dec(rev, 'Approved');
    const rj = dec(rev, 'Rejected');
    const spots = rev.reduce((a, l) => a + spotsOf(l).length, 0);
    const spotNg = rev.reduce((a, l) => a + spotsOf(l).filter((k) => l.spot[String(k)]?.r === 'NG').length, 0)
      + rev.reduce((a, l) => a + Object.values(l.svd || {}).filter((x) => x?.d === 'Rejected').length, 0);
    const dsum = ap + rj || 1;

    // most failed checks (operator findings in the period)
    const fc: Record<string, number> = {};
    lots.forEach((l) => l.parts.forEach((p) => { if (isBadPart(p)) p.ng.forEach((n) => { fc[n.id] = (fc[n.id] || 0) + 1; }); }));
    const top = Object.entries(fc).sort((a, b) => b[1] - a[1]).slice(0, 5);
    const fmx = top.length ? top[0][1] : 1;
    const checkName = (id: string) => (ws ? itemById(ws, id)?.t : undefined) || id;

    // needs attention
    const att: { l: Lot; iss: string; cls: string; d: string }[] = [];
    wait.forEach((l) => { if (Date.now() - lotTs(l) > 4 * 3600e3) att.push({ l, iss: 'Waiting over 4 h', cls: 'warn', d: waitTxt(l.ts) }); });
    lotsAll.filter((l) => (l.status === 'supervisor' || l.status === 'onhold') && st(l).bad.length).forEach((l) => {
      const n = st(l).bad.length;
      att.push({ l, iss: 'Out-of-spec readings', cls: 'ng', d: `${n} reading${n > 1 ? 's' : ''}` });
    });
    lotsAll.filter((l) => l.status === 'supervisor' && l.returnNote).forEach((l) => att.push({ l, iss: 'Reopened for correction', cls: 'info', d: l.returnNote || '' }));

    // operators and supervisors (period numbers)
    const opRows = users.filter((u) => u.role === 'operator').map((u) => {
      const ls = lots.filter((l) => l.op?.by?.id === u.id);
      const its = ls.reduce((a, l) => a + l.qty, 0);
      const b = ls.reduce((a, l) => a + ngOf(l), 0);
      const cur = lotsAll.find((l) => l.status === 'operator' && l.opBy?.id === u.id);
      return { id: u.id, n: shortName(u.name), lots: ls.length, items: its, bad: b, rate: its ? (b / its) * 100 : 0, cur };
    });
    const supRows = users.filter((u) => u.role === 'supervisor').map((u) => {
      const ls = rev.filter((l) => l.sup?.by?.id === u.id);
      return { id: u.id, n: shortName(u.name), lots: ls.length, ap: dec(ls, 'Approved'), rj: dec(ls, 'Rejected'), oos: ls.reduce((a, l) => a + st(l).bad.length, 0) };
    });

    return { lots, items, bad, done, wait, insp, days, itemRows, pipe, ptot, rev, ap, rj, spots, spotNg, dsum, top, fmx, checkName, att, opRows, supRows };
  }, [ws, from, to]);

  // 25 rows per page (hooks must run before the early return below).
  const lotsPg = usePagination(displayedLots, `${selectedStatus}|${searchQuery}`);
  const attPg = usePagination(view.att, `${from}|${to}`);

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
  const onHoldInPeriod = v.rev.length - v.done.length;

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
          {/* Today's date, e.g. "9 Dec, 2026" */}
          <p className="sub dz-today">{(() => { const d = new Date(); return `${d.getDate()} ${d.toLocaleDateString('en-GB', { month: 'short' })}, ${d.getFullYear()}`; })()}</p>
        </div>
        <div className="drange">
          <label htmlFor="afrom" className="sub">From</label>
          <DateField id="afrom" label="From date" value={from} max={to || undefined} onChange={setFrom} />
          <label htmlFor="ato" className="sub">to</label>
          <DateField id="ato" label="To date" value={to} min={from || undefined} onChange={setTo} />
          {hasRange && <button type="button" className="linkbtn" onClick={() => { setFrom(''); setTo(''); }}>Clear</button>}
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
        <button type="button" className="scancard" onClick={() => { setScanErr(''); if (liveCameraAvailable()) setCamOpen(true); else photoRef.current?.click(); }} aria-label="Scan a barcode with the camera">
          <span className="beam" aria-hidden="true"><span /></span>
          <span>
            <span className="ready"><i />Ready to scan</span>
            <h2>Scan a lot</h2>
            <span className="sub">The lot opens with its status or report.</span>
          </span>
        </button>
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
            <button type="button" className="btn" onClick={() => photoRef.current?.click()} disabled={scanBusy}>Take photo and scan</button>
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
          <b>{v.lots.length}</b>
          <span className="dz-ks">{v.insp.length} being inspected now</span>
        </div>
        <div className="dz-kpi">
          <span className="dz-kl">Part items checked</span>
          <b>{v.items.toLocaleString('en-IN')}</b>
          <span className="dz-ks">{v.bad} bad part{v.bad === 1 ? '' : 's'} found</span>
        </div>
        <div className="dz-kpi">
          <span className="dz-kl">Lots completed</span>
          <b>{v.done.length}</b>
          <span className="dz-ks">{onHoldInPeriod ? `${onHoldInPeriod} on hold, ` : ''}{v.spots} spot checks</span>
        </div>
        <div className={`dz-kpi ${v.wait.length ? 'warn' : ''}`}>
          <span className="dz-kl">Waiting for supervisor</span>
          <b>{v.wait.length}</b>
          <span className="dz-ks">{v.wait.length ? `Oldest ${waitTxt(v.wait[0].ts).replace('waiting ', '')}` : 'Nothing waiting'}</span>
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
              {v.top.map(([id, n]) => (
                <div key={id} className="dz-hbr" data-tip={`${v.checkName(id)}: ${n} time${n > 1 ? 's' : ''}`}>
                  <span>{v.checkName(id)}</span>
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
          <span className="sub">{v.att.length ? `${v.att.length} item${v.att.length > 1 ? 's' : ''}` : 'All clear'}</span>
        </div>
        {v.att.length ? (
          <table className="vt dz-t ctable">
            <thead><tr><th>Lot barcode</th><th>Issue</th><th>Details</th><th>Status</th></tr></thead>
            <tbody>
              {attPg.pageItems.map(({ l, iss, cls, d }, i) => (
                <tr key={`${l.id}-${i}`} className="click" onClick={() => onSelectBatch(l.id)}>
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
        {v.att.length > 0 && (
          <Pager page={attPg.page} pages={attPg.pages} total={attPg.total} from={attPg.from} to={attPg.to} onPage={attPg.setPage} />
        )}
      </section>

      {/* ── Operators + supervisors ── */}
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
                  <td className="ct-h"><b>{r.n}</b></td>
                  <td className="n" data-label="Lots">{r.lots}</td>
                  <td className="n" data-label="Part items">{r.items.toLocaleString('en-IN')}</td>
                  <td className="n" data-label="Bad">{r.bad}</td>
                  <td data-label="Bad rate"><span className="dz-mini"><i className={r.rate > 1 ? 'over' : ''} style={{ width: `${Math.min(100, (r.rate / 3) * 100)}%` }} /></span> {r.rate.toFixed(2)}%</td>
                  <td data-label="Now">{r.cur ? <span className="pill info sm">{doneN(r.cur)}/{r.cur.qty}</span> : <span className="sub">Idle</span>}</td>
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
                  <td className="ct-h"><b>{r.n}</b></td>
                  <td className="n" data-label="Lots reviewed">{r.lots}</td>
                  <td className="n" data-label="Approved">{r.ap}</td>
                  <td className="n" data-label="Rejected">{r.rj}</td>
                  <td className="n" data-label="Out of spec">{r.oos}</td>
                </tr>
              )) : <tr><td colSpan={5} className="sub">No supervisors yet.</td></tr>}
            </tbody>
          </table>
        </section>
      </div>

      {/* ── Lots (existing admin functions: new batch, print label, PDF report) ── */}
      <section className="dz-card dz-lots">
        <div className="dz-h">
          <h3>Lots <span className="dz-count">{allLots.length} total</span></h3>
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
              {displayedLots.length === 0 ? (
                <tr>
                  <td colSpan={9} className="sub" style={{ padding: 22, textAlign: 'center' }}>
                    {allLots.length === 0
                      ? 'No batches yet. Create one to get started.'
                      : searchQuery.trim()
                      ? `No lot matches “${searchQuery}”.`
                      : 'No lots with this status.'}
                  </td>
                </tr>
              ) : (
                lotsPg.pageItems.map((lot) => (
                  <tr key={lot.batch_id} onClick={() => onSelectBatch(lot.batch_id)} className="click">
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
                ))
              )}
            </tbody>
          </table>
        </div>

        <Pager page={lotsPg.page} pages={lotsPg.pages} total={lotsPg.total} from={lotsPg.from} to={lotsPg.to} onPage={lotsPg.setPage} />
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
