import type { CheckResult, Disposition, ItemAnswer, LotListPage, LotListQuery, OpenLotResult, ProtoStatus, SpotCheck, SupervisorDashboard, Workspace } from './types';

/**
 * Everything the supervisor screens read or write goes through this interface
 * (replaces the prototype's seed() / load() / save() / localStorage).
 * The live implementation is apiSupervisorService; another backend can be
 * plugged in by implementing this and changing data/index.ts.
 * Every write requires the lot to be locked to the current supervisor (openLot).
 */
export interface SupervisorDataService {
  /** Users and the one open lot (with its template). lotId 0 = no lot (just me and the users). */
  getWorkspace(lotId: number): Promise<Workspace>;
  /** One page of the Lots list, filtered and sorted on the server. */
  listLots(query: LotListQuery): Promise<LotListPage>;
  /** The lot with exactly this barcode (any status), or null. */
  findLot(code: string): Promise<Workspace['lots'][number] | null>;
  /** Dashboard numbers. */
  getDashboard(): Promise<SupervisorDashboard>;
  /** Prototype ACT.svopen: lock a reviewable lot to me, or open a completed one read-only. */
  openLot(lotId: number): Promise<OpenLotResult>;
  /** True when this code is a sheet (template) the admin has not created a batch for yet. */
  batchNotCreated(code: string): Promise<boolean>;
  /** Prototype ACT.svdec: decision for one bad item (column key). */
  setDisposition(lotId: number, columnKey: string, disposition: Disposition | null): Promise<void>;
  /** Prototype keypad: one dimension reading; null clears it. */
  setReading(lotId: number, paramId: string, sampleKey: string, value: number | null): Promise<void>;
  /** A supervisor-assigned check for one sample: Good (OK) / Bad (NG); null clears it. */
  setCheck(lotId: number, checkId: string, sampleKey: string, value: CheckResult | null): Promise<void>;
  /** Prototype ACT.oos: action taken for out-of-spec readings. */
  setOos(lotId: number, action: string | null): Promise<void>;
  /** Prototype ACT.svspot / svspotf / svspotdel: spot check of one good item (column key); null removes it. */
  setSpot(lotId: number, columnKey: string, spot: SpotCheck | null): Promise<void>;
  /** The supervisor's Yes/No answers for one item, saved on every tap (ng = checks answered No). */
  saveItem(lotId: number, columnKey: string, ng: string[], remarks?: Record<string, string>): Promise<ItemAnswer>;
  /** A dimension reading the supervisor measured on a spot-checked item; null clears it. */
  setSpotReading(lotId: number, columnKey: string, paramId: string, value: number | null): Promise<void>;
  /** Prototype #svcomment: supervisor comments for the report. */
  setComment(lotId: number, comment: string): Promise<void>;
  /** Prototype svDownload: the lot report as a PDF file. */
  downloadReportPdf(lotId: number, code: string): Promise<void>;
  /** Prototype ACT.sign (Save): returns the lot's new status. */
  sign(lotId: number): Promise<{ status: ProtoStatus }>;
}
