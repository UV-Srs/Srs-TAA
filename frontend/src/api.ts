import {
  User, SheetTemplate, InspectionBatch, CellResponse,
  QRResolveResult, OfflineMutation, InAppNotification,
  NotificationPage, AuditLogPage, AuditLogFilters
} from './types';

const API_BASE = '';

export interface ApiError extends Error {
  status?: number;
  /** Seconds to wait before retrying, from the Retry-After header of a 429 (rate limit) response. */
  retryAfter?: number;
  /** The response's `detail` as sent: a string, `{message, errors}` (409) or a list of field errors (422). */
  detail?: unknown;
}

function getAuthHeader(): Record<string, string> {
  const token = localStorage.getItem('taa_jwt_token');
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers = {
    'Content-Type': 'application/json',
    ...getAuthHeader(),
    ...(options.headers || {}),
  };

  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });

  if (response.status === 401) {
    // Token missing or expired — clear session and force re-login
    localStorage.removeItem('taa_jwt_token');
    localStorage.removeItem('taa_user');
    window.location.href = '/';
    throw new Error('Session expired. Please log in again.');
  }

  if (!response.ok) {
    let errorDetail = 'API request failed';
    let rawDetail: unknown;
    try {
      const errorJson = await response.json();
      rawDetail = errorJson.detail;
      errorDetail = errorJson.detail?.message || errorJson.detail || JSON.stringify(errorJson);
    } catch {
      errorDetail = await response.text();
    }
    // Same Error and message as before, plus the structured detail (for example the list of
    // per-field validation errors) for callers that want to show it beside the right field.
    const error = new Error(typeof errorDetail === 'string' ? errorDetail : JSON.stringify(errorDetail)) as ApiError;
    error.status = response.status;
    error.detail = rawDetail;
    if (response.status === 429) {
      const wait = Number(response.headers.get('Retry-After'));
      if (Number.isFinite(wait) && wait > 0) error.retryAfter = wait;
    }
    throw error;
  }

  return response.json();
}

// --- Auth ---
export async function loginUser(username: string, password: string): Promise<{ access_token: string; user: User }> {
  // Use fetch directly — apiRequest redirects on 401, but a login 401 means wrong password, not expired session.
  const response = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.detail || 'Invalid username or password');
  }
  const res = await response.json();
  localStorage.setItem('taa_jwt_token', res.access_token);
  localStorage.setItem('taa_user', JSON.stringify(res.user));
  return res;
}

export function getCurrentStoredUser(): User | null {
  const u = localStorage.getItem('taa_user');
  return u ? JSON.parse(u) : null;
}

export function logoutUser(): void {
  // Best effort: tell the server so the sign-out is in the audit trail. Never blocks or fails the sign-out.
  try {
    const headers = getAuthHeader();
    if (headers.Authorization) {
      void fetch(`${API_BASE}/api/auth/logout`, { method: 'POST', headers, keepalive: true }).catch(() => {});
    }
  } catch { /* ignore */ }
  localStorage.removeItem('taa_jwt_token');
  localStorage.removeItem('taa_user');
}

// --- Users (FR-002, FR-005) ---
export async function fetchUsers(): Promise<User[]> {
  return apiRequest<User[]>('/api/admin/users');
}

export async function createUser(data: { username: string; employee_id?: string; full_name: string; password: string; role: string }): Promise<User> {
  return apiRequest<User>('/api/admin/users', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateUser(
  userId: number,
  data: { username?: string; employee_id?: string; full_name?: string; password?: string; role?: string }
): Promise<User> {
  return apiRequest<User>(`/api/admin/users/${userId}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function deactivateUser(userId: number): Promise<{ success: boolean; message: string; purged_audit_logs_count: number }> {
  return apiRequest(`/api/admin/users/${userId}/deactivate`, { method: 'PATCH' });
}

export async function activateUser(userId: number): Promise<{ success: boolean; message: string }> {
  return apiRequest(`/api/admin/users/${userId}/activate`, { method: 'PATCH' });
}

export async function deleteUser(userId: number): Promise<{ success: boolean; message: string; purged_audit_logs_count: number }> {
  return apiRequest(`/api/admin/users/${userId}`, { method: 'DELETE' });
}

// --- Sheet Templates ---
export async function fetchSheets(): Promise<SheetTemplate[]> {
  return apiRequest<SheetTemplate[]>('/api/admin/sheets');
}

export async function fetchSheet(sheetId: string): Promise<SheetTemplate> {
  return apiRequest<SheetTemplate>(`/api/admin/sheets/${sheetId}`);
}

export async function createSheet(data: SheetTemplate): Promise<SheetTemplate> {
  return apiRequest<SheetTemplate>('/api/admin/sheets', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateSheet(sheetId: string, data: SheetTemplate): Promise<SheetTemplate> {
  return apiRequest<SheetTemplate>(`/api/admin/sheets/${sheetId}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

// --- Paged lot lists (GET /api/lots): one page at a time, filtered and sorted on the server ---
export type LotStatus = 'registered' | 'operator' | 'supervisor' | 'onhold' | 'completed';

/** One lot table row (no parts or readings: those load only when a lot is opened). */
export interface LotRow {
  id: number;
  code: string;
  name: string;
  sheet_id: string;
  part_no: string | null;
  part_name: string | null;
  qty: number;
  status: LotStatus;
  backend_status: string;
  round: number;
  rev: number;
  reopened: boolean;
  operator: string | null;
  supervisor: string | null;
  prepared_by_name: string | null;
  checked_by_name: string | null;
  items_checked: number;
  operator_ng: number;
  ng_count: number;
  ts: string | null;
  date: string | null;
  op_at: string | null;
  sup_at: string | null;
  updated_at: string | null;
}

export interface LotPage {
  items: LotRow[];
  total: number;
  page: number;
  page_size: number;
  /** Every lot, ignoring the filters (the "N total" in a table header). */
  total_all: number;
  /** Part numbers that have lots (for the part-number filter). */
  part_numbers: string[];
}

export interface LotQuery {
  page?: number;
  page_size?: number;
  status?: LotStatus | '';
  q?: string;
  part?: string;
  code?: string;
  sort?: 'activity' | 'created' | 'updated';
}

export async function fetchLots(query: LotQuery = {}): Promise<LotPage> {
  const params = new URLSearchParams();
  Object.entries(query).forEach(([k, v]) => {
    if (v !== undefined && v !== null && String(v).trim() !== '') params.set(k, String(v).trim());
  });
  return apiRequest<LotPage>(`/api/lots?${params.toString()}`);
}

/** The lot with exactly this barcode, or null (search box: Enter / scan opens it). */
export async function findLotByCode(code: string): Promise<LotRow | null> {
  if (!code.trim()) return null;
  const res = await fetchLots({ code, page_size: 1 });
  return res.items[0] ?? null;
}

// --- Admin / Super Admin dashboard: one endpoint per section (GET /api/dashboard/...) ---
export interface DashPeriod { from?: string; to?: string }
export interface DashKpis {
  lots_inspected: number; being_inspected: number; part_items: number; bad_parts: number;
  lots_completed: number; on_hold: number; spot_checks: number; waiting: number; oldest_wait_ts: string | null;
}
export interface DashDay { day: string; items: number; bad: number; lots: number }
export interface DashFailedCheck { id: string; name: string; count: number }
export interface DashPipelineRow { key: 'operator' | 'supervisor' | 'onhold' | 'completed'; label: string; count: number }
export interface DashDecisions { approved: number; rejected: number; spot_checks: number; problems_found: number }
export interface DashAttentionRow {
  id: number; code: string; name: string; status: LotStatus;
  kind: 'waiting' | 'out_of_spec' | 'reopened'; ts: string | null; count?: number; note?: string;
}
export interface DashAttentionPage { items: DashAttentionRow[]; total: number; page: number; page_size: number }
export interface DashOperatorRow {
  id: number; name: string; lots: number; items: number; bad: number; rate: number;
  current: { done: number; qty: number } | null;
}
export interface DashSupervisorRow { id: number; name: string; lots: number; approved: number; rejected: number; out_of_spec: number }

const dashQuery = (params: Record<string, string | number | undefined>) => {
  const sp = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => { if (v !== undefined && v !== '') sp.set(k, String(v)); });
  const s = sp.toString();
  return s ? `?${s}` : '';
};
export const fetchDashKpis = (p: DashPeriod) => apiRequest<DashKpis>(`/api/dashboard/kpis${dashQuery({ ...p })}`);
export const fetchDashItemsPerDay = (p: DashPeriod) => apiRequest<DashDay[]>(`/api/dashboard/items-per-day${dashQuery({ ...p })}`);
export const fetchDashFailedChecks = (p: DashPeriod) => apiRequest<DashFailedCheck[]>(`/api/dashboard/failed-checks${dashQuery({ ...p })}`);
export const fetchDashPipeline = () => apiRequest<DashPipelineRow[]>('/api/dashboard/pipeline');
export const fetchDashDecisions = (p: DashPeriod) => apiRequest<DashDecisions>(`/api/dashboard/decisions${dashQuery({ ...p })}`);
export const fetchDashAttention = (page: number, pageSize: number) =>
  apiRequest<DashAttentionPage>(`/api/dashboard/attention${dashQuery({ page, page_size: pageSize })}`);
export const fetchDashOperators = (p: DashPeriod, limit?: number) =>
  apiRequest<DashOperatorRow[]>(`/api/dashboard/operators${dashQuery({ ...p, limit })}`);
export const fetchDashSupervisors = (p: DashPeriod, limit?: number) =>
  apiRequest<DashSupervisorRow[]>(`/api/dashboard/supervisors${dashQuery({ ...p, limit })}`);

// --- Team page: one role's table, one page at a time, with each person's numbers (GET /api/admin/team) ---
export interface TeamOperatorStats { lots: number; items: number; bad: number; rate: number; current: { code: string; done: number; qty: number } | null }
export interface TeamSupervisorStats { lots: number; approved: number; on_hold: number; rejected: number; out_of_spec: number; reviewing: boolean }
export type TeamMember = User & { stats: TeamOperatorStats | TeamSupervisorStats | null };
export interface TeamPage { items: TeamMember[]; total: number; page: number; page_size: number }
export async function fetchTeamPage(role: 'operator' | 'supervisor' | 'admin', page: number, pageSize: number): Promise<TeamPage> {
  return apiRequest<TeamPage>(`/api/admin/team?role=${role}&page=${page}&page_size=${pageSize}`);
}

// --- Templates table: one page of templates with their counts (GET /api/admin/sheet-list) ---
export interface SheetListRow {
  sheet_id: string; document_title: string; part_no: string | null; part_name: string | null; customer_name: string | null;
  operator_checks: number; supervisor_dimensions: number; lots: number; inspected_lots: number;
  created_by_name: string | null; created_at: string | null;
}
export interface SheetListPage { items: SheetListRow[]; total: number; page: number; page_size: number }
export async function fetchSheetList(page: number, pageSize: number, q = '', partNo = ''): Promise<SheetListPage> {
  const sp = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
  if (q.trim()) sp.set('q', q.trim());
  if (partNo.trim()) sp.set('part_no', partNo.trim());
  return apiRequest<SheetListPage>(`/api/admin/sheet-list?${sp.toString()}`);
}

// --- Operator home: the operator's own lots, one page at a time (GET /api/batches/mine) ---
export interface OperatorLotsPage {
  items: InspectionBatch[];
  total: number;
  page: number;
  page_size: number;
  today: { lots: number; items: number; bad: number; total: number };
}
export async function fetchMyLots(page: number, pageSize: number, q = ''): Promise<OperatorLotsPage> {
  const sp = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
  if (q.trim()) sp.set('q', q.trim());
  return apiRequest<OperatorLotsPage>(`/api/batches/mine?${sp.toString()}`);
}
/** The lot with exactly this barcode (any role), or null. */
export async function findBatchByCode(code: string): Promise<{ batch_id: number; lot_number: string; status: string } | null> {
  if (!code.trim()) return null;
  try {
    return await apiRequest(`/api/batches/find?code=${encodeURIComponent(code.trim())}`);
  } catch {
    return null;
  }
}

// --- Batches ---
export async function fetchBatches(): Promise<InspectionBatch[]> {
  return apiRequest<InspectionBatch[]>('/api/batches');
}

export async function createBatch(data: {
  sheet_id: string;
  lot_number: string;
  product_name?: string;
  line_name?: string;
  lot_quantity?: number;
  inspection_mode?: string;
}): Promise<InspectionBatch> {
  const result = await apiRequest<InspectionBatch>('/api/admin/batches', {
    method: 'POST',
    body: JSON.stringify(data),
  });
  notifyQuotaChanged();
  return result;
}

export async function quickRegisterBatch(data: {
  code: string;
  sheet_id: string;
  product_name: string;
  line_name: string;
  lot_quantity: number;
}): Promise<InspectionBatch> {
  const result = await apiRequest<InspectionBatch>('/api/admin/batches/quick-register', {
    method: 'POST',
    body: JSON.stringify(data),
  });
  notifyQuotaChanged();
  return result;
}

export async function fetchBatchDetail(batchId: number): Promise<InspectionBatch> {
  return apiRequest<InspectionBatch>(`/api/batches/${batchId}`);
}

export interface LotQuota {
  day: string;
  resets_at: string;
  /** 'SCAN' = lots opened today (operator, supervisor); 'CREATE' = lots created today (admin). */
  action: 'SCAN' | 'CREATE' | null;
  used: number;
  limit: number | null;
  remaining: number | null;
}

export async function fetchMyQuota(): Promise<LotQuota> {
  return apiRequest<LotQuota>('/api/quota/me');
}

/** Tell the header to refresh the "lots today" count (after a lot is opened or created). */
export function notifyQuotaChanged(): void {
  window.dispatchEvent(new Event('taa:quota'));
}

export async function openBatchWorkflow(batchId: number): Promise<InspectionBatch> {
  const result = await apiRequest<InspectionBatch>(`/api/batches/${batchId}/open`, {
    method: 'POST',
  });
  notifyQuotaChanged();
  return result;
}

export async function updateCellResponse(batchId: number, data: { item_id: number; column_key: string; cell_value?: string | null; checker_initials?: string; client_mutation_id?: string }): Promise<any> {
  return apiRequest(`/api/batches/${batchId}/cell`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
}

// --- Operator & Supervisor Decisions ---
export async function submitOperatorBatch(
  batchId: number,
  data: {
    decision: 'APPROVE' | 'REJECT'; rejected_item_ids?: number[]; rejected_field_names?: string[]; remarks?: string; cells: any[];
    clearance?: string; clearance_note?: string;
  }
): Promise<any> {
  return apiRequest(`/api/operator/batches/${batchId}/submit`, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function reviewSingleField(
  batchId: number,
  field_key: string,
  review: 'confirm' | 'overrule'
): Promise<any> {
  return apiRequest(`/api/supervisor/batches/${batchId}/review-field`, {
    method: 'POST',
    body: JSON.stringify({ field_key, review }),
  });
}

export async function reviewSupervisorBatch(
  batchId: number,
  data: { decision: string; rejected_item_ids?: number[]; hold_reason?: string; hold_note?: string; hold_due_hours?: number; remarks?: string }
): Promise<any> {
  return apiRequest(`/api/supervisor/batches/${batchId}/review`, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function releaseBatchHold(
  batchId: number,
  data: { outcome: 'approve' | 'reject' | 'reinspect'; release_note: string; rejected_item_ids?: number[] }
): Promise<any> {
  return apiRequest(`/api/batches/${batchId}/release-hold`, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

// --- Notifications ---
export async function fetchNotifications(limit: number = 50): Promise<InAppNotification[]> {
  return apiRequest<InAppNotification[]>(`/api/notifications?limit=${limit}`);
}

export async function fetchNotificationsPage(
  opts: { offset?: number; limit?: number; unreadOnly?: boolean; kind?: string } = {}
): Promise<NotificationPage> {
  const params = new URLSearchParams({ offset: String(opts.offset ?? 0), limit: String(opts.limit ?? 25) });
  if (opts.unreadOnly) params.set('unread_only', 'true');
  if (opts.kind) params.set('kind', opts.kind);
  return apiRequest<NotificationPage>(`/api/notifications/page?${params.toString()}`);
}

export async function markNotificationsRead(notificationId?: number): Promise<any> {
  return apiRequest('/api/notifications/mark-read', {
    method: 'POST',
    body: JSON.stringify({ notification_id: notificationId }),
  });
}

// --- Attachments / Photo Evidence ---
export async function uploadBatchAttachment(batchId: number, file: Blob, captureSource: 'TFT_CAMERA' | 'FILE_UPLOAD', itemId?: number): Promise<any> {
  const formData = new FormData();
  formData.append('file', file, `evidence_${Date.now()}.jpg`);
  formData.append('capture_source', captureSource);
  if (itemId) formData.append('item_id', itemId.toString());

  const token = localStorage.getItem('taa_jwt_token');
  const response = await fetch(`/api/batches/${batchId}/attachments`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: formData,
  });

  if (!response.ok) {
    const err = await response.text();
    throw new Error(err || 'Failed to upload photo evidence');
  }
  return response.json();
}

// --- QR / Barcode ---
export async function resolveQR(code: string): Promise<QRResolveResult> {
  return apiRequest<QRResolveResult>(`/api/qr/resolve/${encodeURIComponent(code)}`);
}

export async function startInspectionFromTemplate(sheetId: string): Promise<{ batch_id: number }> {
  const result = await apiRequest<{ batch_id: number }>(`/api/qr/templates/${encodeURIComponent(sheetId)}/start`, {
    method: 'POST',
  });
  notifyQuotaChanged();
  return result;
}

export async function fetchSheetQRCodes(sheetId: string): Promise<{
  sheet_id: string;
  document_title: string;
  part_no?: string;
  qr_code_value: string;
  barcode_value: string;
  qr_image_url: string;
  barcode_image_url: string;
}> {
  return apiRequest(`/api/qr/codes/${sheetId}`);
}

// --- Dashboard & Sync ---
export async function fetchProgressDashboard(): Promise<any> {
  return apiRequest('/api/admin/progress');
}

export async function fetchAuditLogs(): Promise<any[]> {
  return apiRequest<any[]>('/api/admin/audit-logs');
}

function auditQuery(filters: AuditLogFilters, extra: Record<string, string | number> = {}): string {
  const params = new URLSearchParams();
  Object.entries({ ...filters, ...extra }).forEach(([k, v]) => {
    if (v !== undefined && v !== null && String(v).trim() !== '') params.set(k, String(v));
  });
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export async function fetchAuditLogsPage(filters: AuditLogFilters, page: number, pageSize: number): Promise<AuditLogPage> {
  return apiRequest<AuditLogPage>(`/api/admin/audit-logs/search${auditQuery(filters, { page, page_size: pageSize })}`);
}

export async function fetchAuditActions(): Promise<string[]> {
  return apiRequest<string[]>('/api/admin/audit-logs/actions');
}

export function downloadAuditCsv(filters: AuditLogFilters): Promise<void> {
  return downloadAuthenticatedFile(`/api/admin/audit-logs/export${auditQuery(filters)}`, 'audit-trail.csv');
}

export async function syncOfflineQueue(mutations: OfflineMutation[]): Promise<any> {
  return apiRequest('/api/sync/offline-queue', {
    method: 'POST',
    body: JSON.stringify({ mutations }),
  });
}

export type BatchReportFormat = 'pdf' | 'xlsx' | 'csv';

export function getExportUrl(batchId: number, format: BatchReportFormat): string {
  return `/api/admin/batches/${batchId}/export?format=${format}`;
}

export function getCsvExportUrl(): string {
  return `/api/admin/export-csv`;
}

// --- Authenticated File Downloads ---
// Plain <a href> links cannot send the Bearer token, so report exports are
// fetched with the stored JWT and saved from a Blob instead.

function parseContentDispositionFilename(header: string | null): string | null {
  if (!header) return null;
  const utf8 = /filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i.exec(header);
  if (utf8) {
    try {
      return decodeURIComponent(utf8[1].trim().replace(/^"|"$/g, ''));
    } catch {
      /* fall through to plain filename */
    }
  }
  const plain = /filename\s*=\s*("?)([^";]+)\1/i.exec(header);
  return plain ? plain[2].trim() : null;
}

export async function downloadAuthenticatedFile(path: string, fallbackFilename: string): Promise<void> {
  const response = await fetch(`${API_BASE}${path}`, { headers: getAuthHeader() });

  if (!response.ok) {
    let errorDetail = `Download failed (HTTP ${response.status})`;
    try {
      const errorJson = await response.json();
      errorDetail = errorJson.detail?.message || errorJson.detail || errorDetail;
    } catch {
      /* non-JSON error body; keep the generic message */
    }
    throw new Error(errorDetail);
  }

  const filename =
    parseContentDispositionFilename(response.headers.get('Content-Disposition')) || fallbackFilename;
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  // Give the browser time to start the save before releasing the Blob.
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

export function downloadBatchReport(batchId: number, format: BatchReportFormat): Promise<void> {
  return downloadAuthenticatedFile(getExportUrl(batchId, format), `IFM_Checksheet_batch_${batchId}.${format}`);
}

export function downloadCsvReport(): Promise<void> {
  return downloadAuthenticatedFile(getCsvExportUrl(), 'ai-smart-scan-records.csv');
}

/** Click handler for existing report <a> links: keeps the markup, swaps in an authenticated download. */
export function handleReportDownloadClick(
  event: { preventDefault: () => void },
  download: () => Promise<void>
): void {
  event.preventDefault();
  download().catch((err: unknown) => {
    window.alert(`Report download failed: ${err instanceof Error ? err.message : String(err)}`);
  });
}

// Polling fallback: returns and clears the latest pending scan event for this user
export async function fetchPendingScan(): Promise<any | null> {
  const result = await apiRequest<{ scan: any | null }>('/api/qr/pending-scan', { method: 'GET' });
  return result.scan ?? null;
}
