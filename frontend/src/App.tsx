import React, { useState, useEffect, useRef } from 'react';
import { User, InspectionBatch, QRResolveResult } from './types';
import { getCurrentStoredUser, logoutUser, fetchBatches, fetchProgressDashboard, startInspectionFromTemplate, fetchPendingScan, apiRequest, openBatchWorkflow } from './api';
import { onBatchCreated, onBatchUpdated, onSheetUpdated, onScanNotFound, liveSync } from './liveSync';
import { guardedNavigate } from './lib/navGuard';
import { isAdminRole, isSuperAdmin, canCreateLotsAndTemplates } from './lib/roles';
import { Header } from './components/Header';
import { UniversalScanBar } from './components/UniversalScanBar';
import { Sidebar } from './components/Sidebar';
import { CreateBatchModal } from './components/CreateBatchModal';
import { LoginPage } from './pages/LoginPage';
import { ChecksheetView } from './pages/ChecksheetView';
import { AdminDashboard } from './pages/AdminDashboard';
import { AdminLots } from './pages/AdminLots';
import { AdminLotView } from './pages/AdminLotView';
import { AdminSheetBuilder } from './pages/AdminSheetBuilder';
import { AdminUserManagement } from './pages/AdminUserManagement';
import { AuditLogsView } from './pages/AuditLogsView';
import { NotificationsView } from './pages/NotificationsView';
import { MobileScannerPage } from './pages/MobileScannerPage';
import { SupervisorApp } from './supervisor/SupervisorApp';
import { OperatorHome } from './pages/OperatorHome';
import { OperatorInspection } from './pages/OperatorInspection';
// Admin portal styles (reference design). Every rule is limited to .adm-root, so operator and
// supervisor screens are not affected.
import './admin/admin.css';
import './admin/admin-additions.css';

function isMobileDevice() {
  return /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);
}

/**
 * True only on a phone-sized screen. The phone scanner page replaces the whole admin UI, so it must
 * depend on the real screen width and not on the browser's user-agent text alone: a mobile
 * user-agent (device emulation in browser dev tools, tablets) on a wide window would otherwise
 * switch the admin to the scanner page on the next click, with no sidebar.
 */
const PHONE_MAX_WIDTH = 767;
function useIsPhoneScreen(): boolean {
  const get = () => isMobileDevice() && window.innerWidth <= PHONE_MAX_WIDTH;
  const [isPhone, setIsPhone] = useState<boolean>(get);
  useEffect(() => {
    const onResize = () => setIsPhone(get());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return isPhone;
}

export const App: React.FC = () => {
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const isPhoneScreen = useIsPhoneScreen();
  const [authChecked, setAuthChecked] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<string>('dashboard');
  const [currentBatchId, setCurrentBatchId] = useState<number | null>(null);
  // Admin Lots tab: false = the list of all lots, true = one lot's checksheet.
  const [lotDetail, setLotDetail] = useState<boolean>(false);
  const [batches, setBatches] = useState<InspectionBatch[]>([]);
  // Phones: operators inspect directly; they can opt into "phone as scanner for a desktop" mode
  const [phoneScannerMode, setPhoneScannerMode] = useState<boolean>(false);
  const [progressSummary, setProgressSummary] = useState<any>(null);
  const [isCreateBatchOpen, setIsCreateBatchOpen] = useState<boolean>(false);
  const [createBatchCode, setCreateBatchCode] = useState<string>('');
  const [createBatchSheetId, setCreateBatchSheetId] = useState<string>('');
  const [createBatchLinkBarcode, setCreateBatchLinkBarcode] = useState<string>('');

  // Admin portal: the nav and the page scroll below the sticky header, so the page area needs the
  // header's real height (--hdr, used by the reference CSS). Measured, so it stays right if it wraps.
  const admRootRef = useRef<HTMLDivElement | null>(null);
  const isAdminLayout = isAdminRole(currentUser?.role) && !isPhoneScreen;
  useEffect(() => {
    const root = admRootRef.current;
    const header = root?.querySelector<HTMLElement>('[data-adm-header]');
    if (!root || !header) return;
    const measure = () => root.style.setProperty('--hdr', `${Math.round(header.getBoundingClientRect().height)}px`);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(header);
    return () => ro.disconnect();
  }, [currentUser?.user_id, isAdminLayout]);

  // Verify stored token with backend on startup — prevents stale/expired token from bypassing login
  useEffect(() => {
    const stored = getCurrentStoredUser();
    if (!stored) {
      setAuthChecked(true);
      return;
    }
    apiRequest<User>('/api/auth/me')
      .then((user) => {
        setCurrentUser(user);
      })
      .catch(() => {
        // Token invalid/expired — apiRequest already cleared localStorage
        setCurrentUser(null);
      })
      .finally(() => setAuthChecked(true));
  }, []);
  const handleOpenCreateBatch = (code = '', sheetId = '', linkBarcode = '') => {
    // The Super Admin views lots but does not create them.
    if (!canCreateLotsAndTemplates(currentUser?.role)) return;
    setCreateBatchCode(code);
    setCreateBatchSheetId(sheetId);
    setCreateBatchLinkBarcode(linkBarcode);
    setIsCreateBatchOpen(true);
  };

  const handleBatchCreatedFromModal = (newBatchId: number) => {
    setIsCreateBatchOpen(false);
    setCurrentBatchId(newBatchId);
    setLotDetail(true);
    setActiveTab('sheet');
    loadBatches();
  };

  useEffect(() => {
    if (!currentUser) return;

    loadBatches();

    // Real-Time Live Sync: Automatically refresh batches and progress when any change occurs
    const unsub1 = onBatchCreated(() => loadBatches());
    const unsub2 = onBatchUpdated(() => loadBatches());
    const unsub3 = onSheetUpdated(() => loadBatches());

    // SCAN_NOT_FOUND: phone scanned an unregistered barcode — open CreateBatchModal on desktop
    const unsub4 = onScanNotFound((data) => {
      if (canCreateLotsAndTemplates(currentUser.role) && !isMobileDevice()) {
        handleOpenCreateBatch(data.raw_code, '', data.raw_code);
      }
    });

    return () => {
      unsub1();
      unsub2();
      unsub3();
      unsub4();
    };
  }, [currentUser]);

  // Polling fallback: catches SCAN_NOT_FOUND events if WebSocket missed them
  useEffect(() => {
    if (!currentUser || isMobileDevice()) return;
    // The WebSocket normally delivers this instantly; this poll is only a safety net, so it is slow and
    // idle while the tab is hidden (it used to run every 2 seconds on every desktop).
    const interval = setInterval(async () => {
      if (document.hidden) return;
      try {
        const scan = await fetchPendingScan();
        if (!scan) return;
        if (scan.type === 'SCAN_NOT_FOUND' && canCreateLotsAndTemplates(currentUser.role)) {
          handleOpenCreateBatch(scan.raw_code, '', scan.raw_code);
        }
      } catch {}
    }, 10000);
    return () => clearInterval(interval);
  }, [currentUser]);

  const loadBatches = async () => {
    try {
      const bList = await fetchBatches();
      setBatches(bList);
      // Operators start on their home screen, so don't auto-open the first batch for them
      if (bList.length > 0 && !currentBatchId && currentUser?.role !== 'operator') {
        setCurrentBatchId(bList[0].batch_id);
      }

      if (isAdminRole(currentUser?.role)) {
        const prog = await fetchProgressDashboard();
        setProgressSummary(prog?.summary || null);
      }
    } catch (err) {
      console.warn('Failed to load batch list:', err);
    }
  };

  // Clear the open lot and screen so the next user starts on their home screen,
  // not on a sheet left open by whoever was signed in before.
  const resetSession = () => {
    setCurrentBatchId(null);
    setActiveTab('dashboard'); // admins always land on the dashboard
    setPhoneScannerMode(false);
    setBatches([]);
  };

  const handleLogout = () => {
    guardedNavigate(() => {
      logoutUser();
      setCurrentUser(null);
      resetSession();
    });
  };

  // Operators: record the scan on the lot (prepared_by) so it appears in their recent lots.
  const claimForOperator = async (bId: number) => {
    if (currentUser?.role !== 'operator') return;
    try { await openBatchWorkflow(bId); } catch { /* already submitted or finished */ }
  };

  // Every in-app tab change goes through here so a screen with unsaved work can ask first.
  const requestTab = (tab: string) => guardedNavigate(() => setActiveTab(tab));
  // Left nav: Lots always opens the list of all lots.
  const navTab = (tab: string) => guardedNavigate(() => { if (tab === 'sheet') setLotDetail(false); setActiveTab(tab); });

  const handleSelectBatchByCode = (batchCode: string) => {
    const found = batches.find((b) => b.lot_number === batchCode || b.lot_number === `TAA-${batchCode}`);
    if (found) {
      guardedNavigate(() => {
        setCurrentBatchId(found.batch_id);
        setLotDetail(true);
        setActiveTab('sheet');
      });
    }
  };

  const handleTemplateResolved = async (sheetId: string) => {
    if (isAdminRole(currentUser?.role)) {
      requestTab('builder');
      return;
    }
    try {
      const { batch_id } = await startInspectionFromTemplate(sheetId);
      await claimForOperator(batch_id);
      await loadBatches();
      setCurrentBatchId(batch_id);
      setLotDetail(true);
      setActiveTab('sheet');
    } catch (err) {
      console.error('Failed to open checksheet for scanned part:', err);
    }
  };

  const handleOpenBatch = (bId: number) => {
    guardedNavigate(async () => {
      setCurrentBatchId(bId);
      setLotDetail(true);
      setActiveTab('sheet');
      await claimForOperator(bId);
      loadBatches();
    });
  };
  if (!authChecked) {
    return (
      <div className="min-h-screen bg-slate-900 flex items-center justify-center">
        <div className="w-6 h-6 border-2 border-slate-500 border-t-white rounded-full animate-spin" />
      </div>
    );
  }

  if (!currentUser) {
    return (
      <LoginPage
        onLoginSuccess={(u) => {
          resetSession();
          setCurrentUser(u);
          liveSync.reconnect();
        }}
      />
    );
  }

  // Supervisors get their own app (scan → lots → review). Checked before the mobile
  // check so supervisors on tablets (which match isMobileDevice) get it too.
  if (currentUser.role === 'supervisor') {
    return <SupervisorApp currentUser={currentUser} onLogout={handleLogout} />;
  }

  // Mobile phones get a simplified scanning interface
  // Admins always get the normal (responsive) admin UI, on phones too: Dashboard first, scanning from the
  // Scan tab. The full-screen phone scanner is only for an operator who chose "phone as scanner".
  if (isPhoneScreen && currentUser.role === 'operator' && phoneScannerMode) {
    return (
      <div className="op-root op-root-contents">
        <MobileScannerPage
          currentUser={currentUser}
          onLogout={() => { logoutUser(); setCurrentUser(null); resetSession(); }}
          onExitScannerMode={currentUser.role === 'operator' ? () => setPhoneScannerMode(false) : undefined}
        />
      </div>
    );
  }

  // ---------- Operator layout: home (scan + today + recent lots) <-> checksheet ----------
  if (currentUser.role === 'operator') {
    return (
      <div className="op-root min-h-screen bg-canvas text-slate-900 flex flex-col font-sans">
        <Header
          user={currentUser}
          onLogout={handleLogout}
          activeTab={activeTab}
          setActiveTab={setActiveTab}
          onSelectBatchByCode={handleSelectBatchByCode}
        />

        {currentBatchId ? (
          <>
            {/* No visible scan bar here (per design), but a hardware scan still opens the next lot */}
            <UniversalScanBar
              variant="listener"
              currentUser={currentUser}
              onBatchResolved={handleOpenBatch}
              onTemplateResolved={handleTemplateResolved}
            />
            <OperatorInspection
              key={currentBatchId}
              batchId={currentBatchId}
              currentUser={currentUser}
              onBack={() => {
                setCurrentBatchId(null);
                loadBatches();
              }}
              onBatchUpdated={loadBatches}
              onSubmitted={() => {
                setCurrentBatchId(null);
                loadBatches();
              }}
            />
          </>
        ) : (
          <main className="flex-1 w-full max-w-7xl mx-auto px-4 py-5 sm:px-6 sm:py-8">
            <OperatorHome
              currentUser={currentUser}
              batches={batches}
              onOpenBatch={handleOpenBatch}
              onTemplateResolved={handleTemplateResolved}
              onUsePhoneAsScanner={isPhoneScreen ? () => setPhoneScannerMode(true) : undefined}
            />
          </main>
        )}
      </div>
    );
  }
  const onHoldCount = batches.filter((b) => (b.status as string) === 'ON_HOLD' || (b.status as string) === 'hold').length;

  return (
    <div className="adm-root adm-app" ref={admRootRef}>
      {/* Top Header */}
      <Header
        user={currentUser}
        onLogout={handleLogout}
        activeTab={activeTab}
        setActiveTab={requestTab}
        onSelectBatchByCode={handleSelectBatchByCode}
      />

      {/* The scan card and type-in box are on the Dashboard. On every tab a hardware scanner
          (keyboard wedge) still opens the scanned lot, with no visible bar (FR-017 - FR-019). */}
      <UniversalScanBar
        variant={isAdminRole(currentUser.role) ? 'listener' : 'bar'}
        currentUser={currentUser}
        onBatchResolved={handleOpenBatch}
        onTemplateResolved={handleTemplateResolved}
        onRequestCreateBatch={canCreateLotsAndTemplates(currentUser.role) ? (code) => handleOpenCreateBatch(code, '', code) : undefined}
      />

      {/* Body: left nav + page (reference .svshell / .svnav2 / .svbody) */}
      <div className="svshell">
        <Sidebar
          user={currentUser}
          activeTab={activeTab}
          setActiveTab={navTab}
          onHoldCount={onHoldCount}
        />

        {/* Page area: each page renders its own reference wrapper (.sv-page, .tp-wrap ...) */}
        <main className="svbody">
          {/* Lots (reference admLots / admLot): the list of all lots, or one lot's checksheet */}
          {activeTab === 'sheet' && (!lotDetail || !currentBatchId) && (
            <AdminLots
              onOpenLot={(bId) => {
                setCurrentBatchId(bId);
                setLotDetail(true);
              }}
              onNewLot={canCreateLotsAndTemplates(currentUser.role) ? () => handleOpenCreateBatch() : undefined}
            />
          )}
          {activeTab === 'sheet' && lotDetail && currentBatchId && (
            <AdminLotView
              key={currentBatchId}
              batchId={currentBatchId}
              currentUser={currentUser}
              onBack={() => guardedNavigate(() => setLotDetail(false))}
              onBatchUpdated={loadBatches}
            />
          )}

          {activeTab === 'dashboard' && isAdminRole(currentUser.role) && (
            <AdminDashboard
              onSelectBatch={(bId) => {
                setCurrentBatchId(bId);
                setLotDetail(true);
                setActiveTab('sheet');
              }}
              onFilterLots={() => {
                setLotDetail(false);
                setActiveTab('sheet');
              }}
              onBatchResolved={handleOpenBatch}
              onTemplateResolved={handleTemplateResolved}
              onUnregistered={canCreateLotsAndTemplates(currentUser.role) ? (code) => handleOpenCreateBatch(code, '', code) : undefined}
              onOpenTeam={() => requestTab('users')}
            />
          )}

          {activeTab === 'builder' && isAdminRole(currentUser.role) && (
            <AdminSheetBuilder readOnly={!canCreateLotsAndTemplates(currentUser.role)} />
          )}

          {activeTab === 'users' && isAdminRole(currentUser.role) && (
            <AdminUserManagement canManage={isSuperAdmin(currentUser.role)} />
          )}

          {activeTab === 'audit' && isAdminRole(currentUser.role) && (
            <AuditLogsView />
          )}

          {activeTab === 'notifications' && isAdminRole(currentUser.role) && (
            <NotificationsView onOpenLot={handleSelectBatchByCode} />
          )}
          {/* Powered by footer (scrolls with the page) */}
          {activeTab !== 'builder' && !(activeTab === 'sheet' && lotDetail && currentBatchId) && (
            <footer className="adm-foot no-print">
              <span>Powered by</span>
              <img src="/srs-logo.png" alt="SRS Consulting" />
              <b>SRS Consulting Inc.</b>
            </footer>
          )}
        </main>
      </div>

      {/* CreateBatchModal — opens when an unregistered barcode is scanned */}
      {isCreateBatchOpen && (
        <CreateBatchModal
          isOpen={isCreateBatchOpen}
          onClose={() => setIsCreateBatchOpen(false)}
          onBatchCreated={handleBatchCreatedFromModal}
          initialCode={createBatchCode}
          initialSheetId={createBatchSheetId}
          linkBarcode={createBatchLinkBarcode}
        />
      )}
    </div>
  );
};

export default App;
