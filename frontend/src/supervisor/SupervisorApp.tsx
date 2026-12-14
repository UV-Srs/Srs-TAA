import React, { useLayoutEffect, useRef, useState } from 'react';
import type { User } from '../types';
import { Header } from '../components/Header';
import { LotQuotaBadge } from '../components/LotQuotaBadge';
import { useSupervisorController } from './hooks/useSupervisorController';
import { REVIEWABLE_STATUSES } from './logic/rules';
import { supervisorService } from './data';
import { useLiveFetch } from '../components/useLiveFetch';
import { DashboardScreen } from './screens/DashboardScreen';
import { LotsScreen } from './screens/LotsScreen';
import { ReportScreen } from './screens/ReportScreen';
import { ReviewScreen } from './screens/ReviewScreen';
import './supervisor.css';
import './supervisor-additions.css';

interface SupervisorAppProps {
  currentUser: User;
  onLogout: () => void;
}

/**
 * Supervisor app: our existing Header (unchanged) above the prototype's supervisor shell
 * (renderSupervisor): left nav Dashboard / Lots and the current screen. Scanning is on the dashboard.
 */
export const SupervisorApp: React.FC<SupervisorAppProps> = ({ currentUser, onLogout }) => {
  const c = useSupervisorController();
  const headerRef = useRef<HTMLDivElement>(null);
  const [hdr, setHdr] = useState(74);

  // Prototype render(): --hdr = header height, used by the .svshell / .opshell heights.
  useLayoutEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const update = () => setHdr(el.offsetHeight);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Header notification click: open that lot like a row in the Lots list (looked up on the server).
  const openByCode = async (code: string) => {
    const lot = await supervisorService.findLot(code).catch(() => null);
    if (lot) void c.openFromList(lot);
  };

  // Dashboard numbers (and the Lots badge): one server call, refreshed live.
  const summary = useLiveFetch(() => supervisorService.getDashboard(), 'sv-dashboard');
  const nWaiting = summary.data?.waiting ?? 0;
  const v = c.svView;
  const L = c.supLot;
  const lotReviewable = !!L && REVIEWABLE_STATUSES.includes(L.status);

  let body: React.ReactNode;
  /** A lot sheet is open (review, preview or saved report): the left nav collapses to icons. */
  let lotOpen = false;
  if (!c.ws) {
    body = c.loadError
      ? <section className="empty"><h2>Couldn’t load lots</h2><p className="sub">{c.loadError}</p><button className="btn" onClick={() => void c.reload()}>Try again</button></section>
      : <section className="empty"><p className="sub">Loading…</p></section>;
  } else if (v === 'review' && L && lotReviewable) {
    body = <ReviewScreen ws={c.ws} c={c} lot={L} />;
    lotOpen = true;
  } else if (v === 'preview' && L && lotReviewable) {
    body = <ReportScreen ws={c.ws} c={c} lot={L} readOnly={false} />;
    lotOpen = true;
  } else if (v === 'saved' && L && L.status === 'completed') {
    body = <ReportScreen ws={c.ws} c={c} lot={L} readOnly />;
    lotOpen = true;
  } else if (v === 'dash') {
    body = <DashboardScreen ws={c.ws} summary={summary.data} onGo={c.svgo} onScan={c.scan} msg={c.supMsg} />;
  } else {
    body = <LotsScreen ws={c.ws} c={c} />;
  }

  return (
    <div className="sv-font min-h-screen flex flex-col">
      <div ref={headerRef}>
        <Header
          user={currentUser}
          onLogout={onLogout}
          activeTab="sheet"
          setActiveTab={() => undefined}
          onSelectBatchByCode={(code) => void openByCode(code)}
          sidebar="supervisor"
        />
      </div>
      <div className="sv-root" style={{ '--hdr': `${hdr}px` } as React.CSSProperties}>
        <div className={`svshell${lotOpen ? ' compact' : ''}`}>
          <nav className="svnav2" aria-label="Supervisor">
            <div className="nv-sec">Supervisor</div>
            <button className={v === 'dash' ? 'on' : ''} onClick={() => c.svnav('dash')} title="Dashboard">
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" /></svg>
              <span>Dashboard</span>
            </button>
            <button className={v !== 'dash' ? 'on' : ''} onClick={() => c.svnav('lots')} title="Lots">
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
              <span>Lots</span>
              {nWaiting > 0 && <em className="nb">{nWaiting}</em>}
            </button>
            <LotQuotaBadge userId={currentUser.user_id} />
          </nav>
          <div className="svbody">{body}</div>
        </div>
      </div>
    </div>
  );
};
