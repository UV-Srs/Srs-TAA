import type { ControlItem, SheetTemplate } from '../../types';

/**
 * Template builder model.
 *
 * Nothing here adds backend concepts. Every UI choice is turned into the fields the
 * backend already stores on a template row (row_mode, html_input_type, sample_columns,
 * min_val, max_val, unit, assigned_role, is_required), using the same rules the Operator
 * screen (OperatorInspection.tsx) and the Supervisor data builder (supervisor_workspace.py) read.
 */

export type Section = 'operator' | 'supervisor';
export type CheckKind = 'yesno' | 'passfail' | 'numeric' | 'text' | 'other';

export interface DraftItem extends ControlItem {
  /** UI-only key so new rows have a stable identity. Never sent to the server. */
  _uid: string;
}

export interface DraftTemplate {
  sheet_id: string;
  document_title: string;
  part_no: string;
  part_name: string;
  model_name: string;
  vendor_name: string;
  customer_name: string;
  part_category: string;
  /** Rules (kept as text while typing): measured spot checks the supervisor must do per lot. */
  spot_check_count: string;
  /** Rules: the most parts an operator may enter as a lot's quantity (1 to MAX_LOT_QUANTITY_LIMIT). */
  max_lot_quantity: string;
  /** Old "standard lot size": no longer shown; kept so saving a template does not change it. */
  lot_size: string;
  /** Rules: sample parts measured for every supervisor dimension ('' = each dimension keeps its own count). */
  samples_per_lot: string;
  /** Rules: free-text frequency. */
  frequency: string;
  items: DraftItem[];
}

export type FieldErrors = Record<string, string>;
export interface ValidationResult {
  basic: FieldErrors;
  items: Record<string, FieldErrors>; // keyed by _uid
  basicCount: number;
  operatorCount: number;
  supervisorCount: number;
  total: number;
}

let uidCounter = 0;
export const newUid = () => `row-${Date.now().toString(36)}-${++uidCounter}`;

export const SAMPLE_MIN = 1;
export const SAMPLE_MAX = 50;

export const KIND_INFO: Record<Exclude<CheckKind, 'other'>, { label: string; hint: string }> = {
  yesno: { label: 'Yes / No', hint: 'Tick box. Ticked counts as OK.' },
  passfail: { label: 'Pass / Fail', hint: 'Pass and Fail buttons. Fail counts as out of spec.' },
  numeric: { label: 'Numeric measurement', hint: 'A reading checked against a minimum and maximum.' },
  text: { label: 'Text', hint: 'A free-text entry with no pass / fail limit.' },
};

export const KINDS_BY_SECTION: Record<Section, Exclude<CheckKind, 'other'>[]> = {
  operator: ['yesno', 'passfail', 'numeric', 'text'],
  supervisor: ['numeric'],
};

export const sectionOf = (item: ControlItem): Section | 'other' =>
  item.assigned_role === 'supervisor' ? 'supervisor' : item.assigned_role === 'admin' ? 'other' : 'operator';

/** Reads the stored fields back into the UI's kind (same precedence the checksheet screen uses). */
export function detectKind(item: ControlItem): CheckKind {
  if (item.row_mode === 'NUMERIC_SAMPLE' || item.html_input_type === 'number') return 'numeric';
  if (item.html_input_type === 'pf') return 'passfail';
  if (item.row_mode === 'SERIAL_TICKBOX' || item.html_input_type === 'checkbox') return 'yesno';
  if (item.row_mode === 'STANDARD_INPUT' && item.html_input_type === 'text') return 'text';
  return 'other';
}

export const kindLabel = (k: CheckKind) => (k === 'other' ? 'Other (kept as saved)' : KIND_INFO[k].label);

export const defaultSamples = (kind: CheckKind): number => (kind === 'numeric' ? 5 : kind === 'text' ? 1 : 10);

/** Existing convention: tick rows use "1", "2", ... and numeric rows use "S1", "S2", ... */
const prefixFor = (kind: CheckKind) => (kind === 'numeric' ? 'S' : '');

export function makeColumns(kind: CheckKind, n: number): string[] {
  if (kind === 'text') return ['val'];
  return Array.from({ length: n }, (_, i) => `${prefixFor(kind)}${i + 1}`);
}

/** Resize while keeping the names already saved, so existing column keys never change. */
export function resizeColumns(cols: string[], kind: CheckKind, n: number): string[] {
  if (kind === 'text') return ['val'];
  const out = cols.slice(0, n);
  let next = out.length + 1;
  while (out.length < n) {
    const name = `${prefixFor(kind)}${next++}`;
    if (!out.includes(name)) out.push(name);
  }
  return out;
}

/** Applies a kind to a row, writing exactly the fields the backend and other screens read. */
export function applyKind(item: DraftItem, kind: Exclude<CheckKind, 'other'>): DraftItem {
  const prev = detectKind(item);
  const base = { ...item };
  switch (kind) {
    case 'yesno':
      Object.assign(base, { row_mode: 'SERIAL_TICKBOX', html_input_type: 'checkbox', min_val: null, max_val: null, unit: null });
      break;
    case 'passfail':
      Object.assign(base, { row_mode: 'SERIAL_TICKBOX', html_input_type: 'pf', min_val: null, max_val: null, unit: null });
      break;
    case 'numeric':
      Object.assign(base, { row_mode: 'NUMERIC_SAMPLE', html_input_type: 'number' });
      break;
    case 'text':
      Object.assign(base, { row_mode: 'STANDARD_INPUT', html_input_type: 'text', min_val: null, max_val: null, unit: null });
      break;
  }
  // Keep the saved count when switching between tick styles or numeric <-> tick. Only the naming
  // changes (1, 2.. for tick rows; S1, S2.. for numeric rows). Text rows have a single "val" column.
  const hadSamples = prev !== 'text' && prev !== 'other' && item.sample_columns.length > 0;
  const count = hadSamples ? item.sample_columns.length : defaultSamples(kind);
  const sameStyle = hadSamples && (prev === 'numeric') === (kind === 'numeric');
  base.sample_columns = kind === 'text'
    ? ['val']
    : sameStyle ? resizeColumns(item.sample_columns, kind, count) : makeColumns(kind, count);
  return base;
}

export function createItem(section: Section, kind: Exclude<CheckKind, 'other'>, stage: string): DraftItem {
  const blank: DraftItem = {
    _uid: newUid(),
    serial_no: 0,
    display_order: 0,
    stage_name: stage,
    control_item_name: '',
    specification_content: '',
    application_method: section === 'operator' ? 'Visual' : '',
    normal_frequency: '100%',
    ifm_frequency: '200%',
    row_mode: 'SERIAL_TICKBOX',
    html_input_type: 'checkbox',
    sample_columns: [],
    min_val: null,
    max_val: null,
    unit: null,
    assigned_role: section,
    is_supervisor_checkpoint: false,
    visible_to_operator: true,
    editable_by_operator: true,
    visible_to_supervisor: true,
    is_required: true,
  };
  return applyKind(blank, kind);
}

export function duplicateItem(item: DraftItem): DraftItem {
  // No item_id: a copy is a new row. The server assigns its id when the template is saved.
  const { item_id: _id, sheet_id: _sid, ...rest } = item;
  return { ...rest, _uid: newUid(), control_item_name: item.control_item_name ? `${item.control_item_name} (copy)` : '' };
}

/** Moves a row to the previous / next row of the same section, so interleaved sheets keep their order. */
export function moveWithinSection(items: DraftItem[], uid: string, dir: -1 | 1): DraftItem[] {
  const idx = items.findIndex((i) => i._uid === uid);
  if (idx < 0) return items;
  const sec = sectionOf(items[idx]);
  let j = idx + dir;
  while (j >= 0 && j < items.length && sectionOf(items[j]) !== sec) j += dir;
  if (j < 0 || j >= items.length) return items;
  const copy = [...items];
  [copy[idx], copy[j]] = [copy[j], copy[idx]];
  return copy;
}

export const SPOT_COUNT_MAX = 50;
export const LOT_SIZE_MAX = 5000;
export const DEFAULT_SPOT_COUNT = Math.max(1, parseInt(import.meta.env.VITE_DEFAULT_SPOT_CHECKS ?? '3', 10) || 3);
/** Highest "max quantity allowed in lot" an Admin can set, and the value a new template starts with. */
export const MAX_LOT_QUANTITY_LIMIT = 100000;
export const DEFAULT_MAX_LOT_QUANTITY = 5000;
/** Part number: exactly 11 letters and digits (characters 6 to 16 of every lot barcode for the part). */
export const PART_NO_LENGTH = 11;
export const PART_NO_RE = /^[A-Za-z0-9]{11}$/;
const LOT_BARCODE_RE = /^[A-Z0-9]{25}$/;

/**
 * What the part number box keeps from typed or scanned text: capitals, and when a whole 25-character lot
 * barcode is scanned or pasted, only its part number (characters 6 to 16).
 */
export function partNoFromInput(raw: string): string {
  const up = String(raw ?? '').toUpperCase();
  const compact = up.replace(/\s+/g, '');
  return LOT_BARCODE_RE.test(compact) ? compact.slice(5, 16) : up;
}
/** Frequency a template starts with (Rules), editable. */
export const DEFAULT_FREQUENCY = 'Visual: 100% (IFM 200%). Dimensions: 5 per lot (IFM 10).';

/** A whole number from min to max, or null when the text isn't one (empty text is null too). */
export function parseWhole(v: string, min: number, max: number): number | null {
  const t = String(v ?? '').trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return n >= min && n <= max ? n : null;
}

/** The spot-check count as a whole number from 1 to SPOT_COUNT_MAX, or null when it isn't one. */
export function parseSpotCount(v: string): number | null {
  const t = String(v ?? '').trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return n >= 1 && n <= SPOT_COUNT_MAX ? n : null;
}

export function blankTemplate(): DraftTemplate {
  return {
    sheet_id: '', document_title: '', part_no: '', part_name: '', model_name: '',
    vendor_name: '', customer_name: '', part_category: 'MAIN PART', spot_check_count: String(DEFAULT_SPOT_COUNT),
    max_lot_quantity: String(DEFAULT_MAX_LOT_QUANTITY), lot_size: '250', samples_per_lot: '',
    frequency: DEFAULT_FREQUENCY, items: [],
  };
}

export function toDraft(s: SheetTemplate): DraftTemplate {
  const items = [...(s.control_items || [])]
    .sort((a, b) => (a.display_order || 0) - (b.display_order || 0) || (a.serial_no || 0) - (b.serial_no || 0))
    .map((i) => ({
      ...i,
      application_method: i.application_method ?? '',
      normal_frequency: i.normal_frequency ?? '100%',
      ifm_frequency: i.ifm_frequency ?? '200%',
      sample_columns: Array.isArray(i.sample_columns) ? i.sample_columns.map(String) : [],
      min_val: i.min_val ?? null,
      max_val: i.max_val ?? null,
      unit: i.unit ?? null,
      _uid: i.item_id != null ? `item-${i.item_id}` : newUid(),
    }));
  return {
    sheet_id: s.sheet_id,
    document_title: s.document_title || '',
    part_no: s.part_no || '',
    part_name: s.part_name || '',
    model_name: s.model_name || '',
    vendor_name: s.vendor_name || '',
    customer_name: s.customer_name || '',
    part_category: s.part_category || 'MAIN PART',
    spot_check_count: String(s.spot_check_count ?? DEFAULT_SPOT_COUNT),
    max_lot_quantity: String(s.max_lot_quantity ?? DEFAULT_MAX_LOT_QUANTITY),
    lot_size: String(s.lot_size ?? 250),
    samples_per_lot: s.samples_per_lot != null ? String(s.samples_per_lot) : '',
    frequency: s.frequency || DEFAULT_FREQUENCY,
    items,
  };
}

/** Builds the existing POST / PUT payload. Order, serial_no and display_order follow the list order. */
export function toPayload(d: DraftTemplate): SheetTemplate {
  return {
    sheet_id: d.sheet_id.trim(),
    document_title: d.document_title.trim(),
    part_no: d.part_no.trim().toUpperCase(),
    part_name: d.part_name.trim(),
    model_name: d.model_name.trim(),
    vendor_name: d.vendor_name.trim(),
    customer_name: d.customer_name.trim(),
    part_category: d.part_category,
    spot_check_count: parseSpotCount(d.spot_check_count) ?? DEFAULT_SPOT_COUNT,
    max_lot_quantity: parseWhole(d.max_lot_quantity, 1, MAX_LOT_QUANTITY_LIMIT) ?? DEFAULT_MAX_LOT_QUANTITY,
    lot_size: parseWhole(d.lot_size, 1, LOT_SIZE_MAX) ?? 250,
    samples_per_lot: parseWhole(d.samples_per_lot, SAMPLE_MIN, SAMPLE_MAX),
    frequency: d.frequency.trim() || null,
    control_items: d.items.map((it, idx) => {
      const { _uid, ...rest } = it;
      // Rules: "samples measured per lot" sets the sample count of every supervisor dimension.
      const samples = parseWhole(d.samples_per_lot, SAMPLE_MIN, SAMPLE_MAX);
      const kind = detectKind(it);
      const sample_columns = samples != null && sectionOf(it) === 'supervisor' && kind !== 'text' && kind !== 'other'
        ? resizeColumns(it.sample_columns, kind, samples)
        : it.sample_columns;
      return {
        ...rest,
        sample_columns,
        serial_no: idx + 1,
        display_order: idx + 1,
        stage_name: it.stage_name.trim(),
        control_item_name: it.control_item_name.trim(),
        specification_content: it.specification_content.trim(),
        application_method: (it.application_method || '').trim(),
        unit: detectKind(it) === 'numeric'
          ? (it.unit || '').trim() || (sectionOf(it) === 'supervisor' ? 'mm' : null)
          : null,
      };
    }),
  };
}

/** Stable text of the saved content, used to tell whether the editor has unsaved changes. */
export const snapshot = (d: DraftTemplate): string => JSON.stringify(toPayload(d));

/**
 * A new random Sheet ID, e.g. IFM-7K3Q9XM2PD. It does not depend on the part number, so it is unique
 * per template and safe to print on a QR code. Letters that look alike (O/0, I/1) are left out.
 * `taken` lets the caller avoid IDs that already exist.
 */
export const generateSheetId = (taken: Iterable<string> = []): string => {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const used = new Set(Array.from(taken, (t) => t.toUpperCase()));
  for (let attempt = 0; attempt < 20; attempt++) {
    const bytes = new Uint8Array(10);
    crypto.getRandomValues(bytes);
    const id = `IFM-${Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('')}`;
    if (!used.has(id)) return id;
  }
  return `IFM-${Date.now().toString(36).toUpperCase()}`;
};

export function validate(d: DraftTemplate, isNew: boolean): ValidationResult {
  const basic: FieldErrors = {};
  if (isNew) {
    if (!d.sheet_id.trim()) basic.sheet_id = 'The Sheet ID was not generated. Reopen the new template and try again.';
    else if (!/^[A-Za-z0-9._-]+$/.test(d.sheet_id.trim())) basic.sheet_id = 'Use letters, numbers, dots, dashes or underscores only.';
  }
  if (!d.document_title.trim()) basic.document_title = 'Enter a template name.';
  if (!d.part_no.trim()) basic.part_no = 'Enter a part number.';
  else if (!PART_NO_RE.test(d.part_no.trim())) basic.part_no = `Enter exactly ${PART_NO_LENGTH} letters and digits, e.g. 18569M75T30 (no spaces or dashes).`;
  if (!d.part_name.trim()) basic.part_name = 'Enter a part name.';
  if (parseSpotCount(d.spot_check_count) === null) basic.spot_check_count = `Enter a whole number from 1 to ${SPOT_COUNT_MAX}.`;
  if (parseWhole(d.max_lot_quantity, 1, MAX_LOT_QUANTITY_LIMIT) === null) basic.max_lot_quantity = `Enter a whole number from 1 to ${MAX_LOT_QUANTITY_LIMIT}.`;
  if (d.samples_per_lot.trim() && parseWhole(d.samples_per_lot, SAMPLE_MIN, SAMPLE_MAX) === null) basic.samples_per_lot = `Enter a whole number from ${SAMPLE_MIN} to ${SAMPLE_MAX}, or leave it empty.`;
  if (d.frequency.length > 500) basic.frequency = 'Keep it under 500 characters.';

  if (d.items.length === 0) basic.control_items = 'Add at least one checklist item before saving.';

  const items: Record<string, FieldErrors> = {};
  let operatorCount = 0;
  let supervisorCount = 0;
  for (const it of d.items) {
    const e: FieldErrors = {};
    const kind = detectKind(it);
    if (!it.control_item_name.trim()) e.control_item_name = 'Enter a name.';
    if (!it.stage_name.trim()) e.stage_name = 'Enter a stage.';
    if (kind === 'numeric') {
      const lo = it.min_val, hi = it.max_val;
      if (lo != null && hi != null && lo >= hi) e.max_val = 'Max must be greater than min.';
    }
    if (kind !== 'text' && kind !== 'other') {
      const n = it.sample_columns.length;
      if (n < SAMPLE_MIN || n > SAMPLE_MAX) e.samples = `Use ${SAMPLE_MIN} to ${SAMPLE_MAX}.`;
    }
    if (Object.keys(e).length) {
      items[it._uid] = e;
      if (sectionOf(it) === 'supervisor') supervisorCount++;
      else operatorCount++;
    }
  }
  const basicCount = Object.keys(basic).length;
  return { basic, items, basicCount, operatorCount, supervisorCount, total: basicCount + operatorCount + supervisorCount };
}

// ── Server errors → fields ─────────────────────────────────────────────────────────────────────────

export interface ServerErrors {
  basic: FieldErrors;
  items: Record<string, FieldErrors>; // keyed by _uid
  /** Messages that don't belong to a field the screen shows. */
  general: string[];
}

const ITEM_FIELD_TO_UI: Record<string, string> = {
  control_item_name: 'control_item_name',
  stage_name: 'stage_name',
  min_val: 'min_val',
  max_val: 'max_val',
  unit: 'unit',
  sample_columns: 'samples',
  row_mode: 'kind',
  html_input_type: 'kind',
  assigned_role: 'kind',
};

const BASIC_FIELDS = ['sheet_id', 'document_title', 'part_no', 'part_name', 'model_name', 'vendor_name', 'customer_name', 'part_category', 'spot_check_count', 'max_lot_quantity', 'samples_per_lot', 'frequency'];

/** "Value error, must not be empty" → "Must not be empty". */
export const tidyMessage = (msg: string): string => {
  const m = msg.replace(/^Value error,\s*/i, '').trim();
  return m ? m.charAt(0).toUpperCase() + m.slice(1) : 'Invalid value';
};

/**
 * Reads the API's validation errors (422 list, or 409 {message, errors}) and files each message
 * under the row and field it is about. `draft` must be the draft that was sent: a 422 locates a row
 * by its position in the list, a 409 by its item_id.
 */
export function mapServerErrors(detail: unknown, draft: DraftTemplate): ServerErrors {
  const out: ServerErrors = { basic: {}, items: {}, general: [] };
  const addItem = (uid: string, field: string, message: string) => {
    (out.items[uid] ||= {})[field] ||= message;
  };

  if (Array.isArray(detail)) {
    for (const e of detail as { loc?: (string | number)[]; msg?: string }[]) {
      const loc = (e.loc || []).slice(e.loc?.[0] === 'body' ? 1 : 0);
      const message = tidyMessage(e.msg || '');
      if (loc[0] === 'control_items' && typeof loc[1] === 'number') {
        const row = draft.items[loc[1]];
        const field = typeof loc[2] === 'string' ? ITEM_FIELD_TO_UI[loc[2]] : undefined;
        if (row && field) addItem(row._uid, field, message);
        else out.general.push(`Row ${loc[1] + 1}${row?.control_item_name ? ` (${row.control_item_name})` : ''}: ${message}`);
      } else if (typeof loc[0] === 'string' && BASIC_FIELDS.includes(loc[0])) {
        out.basic[loc[0]] ||= message;
      } else {
        out.general.push(message);
      }
    }
    return out;
  }

  const d = detail as { message?: string; errors?: { item_id?: number; field?: string; message?: string }[] } | null;
  if (d && Array.isArray(d.errors)) {
    for (const e of d.errors) {
      const uid = e.item_id != null ? `item-${e.item_id}` : '';
      const field = e.field ? ITEM_FIELD_TO_UI[e.field] : undefined;
      if (uid && field && draft.items.some((i) => i._uid === uid)) addItem(uid, field, e.message || 'Not allowed');
    }
  }
  return out;
}

/** Client-side validation plus whatever the server said about the last save, counted per section. */
export function withServerErrors(v: ValidationResult, d: DraftTemplate, server: ServerErrors | null): ValidationResult {
  if (!server) return v;
  const items: Record<string, FieldErrors> = { ...v.items };
  for (const [uid, errs] of Object.entries(server.items)) items[uid] = { ...errs, ...(items[uid] || {}) };
  let operatorCount = 0;
  let supervisorCount = 0;
  for (const uid of Object.keys(items)) {
    const it = d.items.find((i) => i._uid === uid);
    if (!it) continue;
    if (sectionOf(it) === 'supervisor') supervisorCount++;
    else operatorCount++;
  }
  const basicCount = Object.keys({ ...v.basic, ...server.basic }).length;
  return { ...v, items, basicCount, operatorCount, supervisorCount, total: basicCount + operatorCount + supervisorCount };
}

// ── LotSure standard template (same values as the reference prototype) ─────────────────────────────

const STD_OPERATOR: [string, string, string, string][] = [
  ['Visual checks', 'Hose sealing surface', 'Free from burr, scratch, rust, dent, flash, flaw and concave on the jointing and sealing surface, both sides.', 'Visual'],
  ['Visual checks', 'Fuel passage', 'Free from any foreign body inside the fuel passage.', 'Block testing or air blow'],
  ['Visual checks', 'Metal tube', 'Free from scratch, dent, burr, ditch-line, damage, crack, deformation, metal chip, bending roller marks and pinch.', 'Visual'],
  ['Visual checks', 'Bulge and quick spool area', 'Free from burrs.', 'Visual'],
  ['Visual checks', 'Clamp marking M1', '10±3 mm, yellow colour, covering half or more. As per drawing.', 'Visual'],
  ['Visual checks', 'Clamp marking M2', '10±3 mm, yellow colour, covering half or more. As per drawing.', 'Visual'],
  ['Visual checks', 'Clamp marking M3', '10±3 mm, yellow colour, covering half or more. As per drawing.', 'Visual'],
  ['Visual checks', 'Hose marking', '10±5 mm and 3±2 mm, 1 place, yellow colour. As per drawing.', 'Visual'],
  ['Visual checks', 'Leak test mark', 'QR code sticker should be available on the part.', 'Visual'],
  ['Visual checks', 'QR code sticker appearance', 'No damage, light print, half print or duplicate sticker. Must scan.', 'Visual'],
  ['Visual checks', 'Traceability (batch code)', 'J.O. or batch code number should be available on the part.', 'Visual'],
  ['Functional checks', 'Part profile', 'Shape matches the drawing.', 'Profile gauge'],
  ['Functional checks', 'Leak testing', 'No leakage at 490 kPa minimum. Leak rate below 150 Pa.', 'Leak test machine'],
];

export const CHILD_STAGE_PREFIX = 'Child part';
export const PRODUCT_STAGE = 'Product, flare';
export const isChildStage = (stage: string) => stage.trim().toLowerCase().startsWith('child part');

const STD_DIMS: [string, string, number, number, string][] = [
  [`${CHILD_STAGE_PREFIX}, Tube 8.0 TSW PP`, 'Tube OD after coating', 7.97, 8.17, '7.97 – 8.17'],
  [`${CHILD_STAGE_PREFIX}, Tube 8.0 TSW PP`, 'Wall thickness after coating', 0.67, 0.83, '0.67 – 0.83'],
  [`${CHILD_STAGE_PREFIX}, Tube 8.0 TSW PP`, 'Tube OD with PP cover', 9.8, 10.4, 'Ø10 +0.4 / −0.2'],
  [PRODUCT_STAGE, 'Bulge dia, start side', 9.0, 9.6, '9.30 ± 0.30'],
  [PRODUCT_STAGE, 'SQ dia, end side', 7.9, 8.0, '7.95 ± 0.05'],
  [PRODUCT_STAGE, 'Quick bead dia, end side', 10.8, 11.4, '11.10 ± 0.30'],
];

export function standardItems(): DraftItem[] {
  const ops = STD_OPERATOR.map(([stage, name, spec, method]) => ({
    ...createItem('operator', 'yesno', stage),
    control_item_name: name, specification_content: spec, application_method: method,
  }));
  const dims = STD_DIMS.map(([stage, name, lo, hi, spec]) => ({
    ...createItem('supervisor', 'numeric', stage),
    control_item_name: name, specification_content: spec, application_method: 'Vernier caliper / micrometer',
    min_val: lo, max_val: hi, unit: 'mm', sample_columns: makeColumns('numeric', 10),
  }));
  return [...ops, ...dims];
}
