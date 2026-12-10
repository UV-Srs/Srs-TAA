import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Trash2 } from 'lucide-react';
import {
  CHILD_STAGE_PREFIX, PRODUCT_STAGE, KIND_INFO, KINDS_BY_SECTION, detectKind, isChildStage, kindLabel, sectionOf,
  type CheckKind, type DraftItem, type FieldErrors, type Section,
} from './templateModel';

interface ItemsTabProps {
  section: Section;
  items: DraftItem[];
  errors: Record<string, FieldErrors>;
  showErrors: boolean;
  /** Adds a row to the given group (stage) and returns its uid. */
  onAdd: (stage: string) => string;
  onChange: (uid: string, patch: Partial<DraftItem>) => void;
  onKindChange: (uid: string, kind: Exclude<CheckKind, 'other'>) => void;
  onMove: (uid: string, dir: -1 | 1) => void;
  onDuplicate: (uid: string) => string;
  onRequestDelete: (uid: string) => void;
  onLoadStandard?: () => void;
}

const METHODS = ['Visual', 'Block testing or air blow', 'Profile gauge', 'Leak test machine'];

/**
 * Method box: type any method, or pick one from the list. The list always shows every method (a browser
 * datalist only offers the ones matching what is already typed, so a filled box showed just one).
 */
const MethodInput: React.FC<{ value: string; onChange: (v: string) => void }> = ({ value, onChange }) => {
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLSpanElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [pos, setPos] = useState<React.CSSProperties>({});

  // The list is placed on the screen (position: fixed), so the card edge and the editor's scroll box can't
  // cut it off. It opens upwards when there is no room below, above the "Save changes" bar.
  const place = useCallback(() => {
    const box = boxRef.current;
    if (!box) return;
    const r = box.getBoundingClientRect();
    const listH = METHODS.length * 40 + 12;
    const bar = box.closest('.tp-ed')?.querySelector('.actionbar')?.getBoundingClientRect();
    const floor = (bar && bar.top > 0 ? bar.top : window.innerHeight) - 8;
    const up = r.bottom + 4 + listH > floor && r.top - 4 - listH > 8;
    setPos({
      position: 'fixed', zIndex: 60, left: r.left, right: 'auto', width: Math.max(r.width, 200),
      ...(up ? { top: 'auto', bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4, bottom: 'auto' }),
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => { window.removeEventListener('scroll', place, true); window.removeEventListener('resize', place); };
  }, [open, place]);

  return (
    <span className="ti-combo" ref={boxRef}>
      <input ref={inputRef} className="ti" placeholder="Method" aria-label="Method" value={value} autoComplete="off"
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onBlur={() => setOpen(false)}
        onKeyDown={(e) => { if (e.key === 'Escape' || e.key === 'Enter') setOpen(false); }} />
      <button type="button" className="ti-combo-btn" tabIndex={-1} aria-label="Show methods"
        onMouseDown={(e) => {
          e.preventDefault();
          // Focus the box too, so clicking anywhere else closes the list (only one list is ever open).
          if (open) setOpen(false); else { inputRef.current?.focus(); setOpen(true); }
        }}>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open && (
        <ul className="ti-combo-list" role="listbox" aria-label="Methods" style={pos}>
          {METHODS.map((m) => (
            <li key={m} role="option" aria-selected={m === value} className={m === value ? 'on' : ''}
              onMouseDown={(e) => { e.preventDefault(); onChange(m); setOpen(false); }}>{m}</li>
          ))}
        </ul>
      )}
    </span>
  );
};

const num = (v: string): number | null => (v.trim() === '' || isNaN(+v) ? null : +v);

/**
 * "Operator checks" / "Supervisor dimensions" section (reference section.ts + .tt table:
 * .th column titles, .tg group rows, .tr rows of .ti boxes, .tr-x remove, .tr-add add).
 */
export const ItemsTab: React.FC<ItemsTabProps> = ({
  section, items, errors, showErrors, onAdd, onChange, onKindChange, onRequestDelete, onLoadStandard,
}) => {
  const mine = useMemo(() => items.filter((i) => sectionOf(i) === section), [items, section]);

  // Operator: Visual checks, then Functional checks, then any other stage.
  // Supervisor: child part group(s) first, then the product group(s).
  const groups = useMemo(() => {
    const seen: string[] = [];
    mine.forEach((i) => { const s = i.stage_name.trim(); if (!seen.includes(s)) seen.push(s); });
    if (section === 'operator') {
      const first = ['Visual checks', 'Functional checks'];
      return [...first, ...seen.filter((s) => !first.includes(s))];
    }
    const child = seen.filter(isChildStage);
    const rest = seen.filter((s) => !isChildStage(s));
    if (!child.length) child.push(`${CHILD_STAGE_PREFIX}, `);
    if (!rest.length) rest.push(PRODUCT_STAGE);
    return [...child, ...rest];
  }, [mine, section]);

  const renameStage = (oldStage: string, newStage: string) =>
    mine.filter((i) => i.stage_name.trim() === oldStage.trim()).forEach((i) => onChange(i._uid, { stage_name: newStage }));

  const errOf = (uid: string, f: string) => (showErrors || f === 'max_val') && !!errors[uid]?.[f];
  const bad = (on: boolean) => (on ? ' bad' : '');

  const renderRow = (x: DraftItem, n: number) => {
    const kind = detectKind(x);
    const numeric = kind === 'numeric';
    const typeSel = (
      <select
        className="ti"
        aria-label="Type"
        value={kind === 'other' ? '' : kind}
        title={kind === 'other' ? 'Kept as saved' : KIND_INFO[kind].hint}
        onChange={(e) => e.target.value && onKindChange(x._uid, e.target.value as Exclude<CheckKind, 'other'>)}
      >
        {kind === 'other' && <option value="">{kindLabel(kind)}</option>}
        {KINDS_BY_SECTION[section].map((k) => <option key={k} value={k}>{KIND_INFO[k].label}</option>)}
      </select>
    );
    const limits = (
      <>
        <input className="ti tnum" inputMode="decimal" placeholder="Min" aria-label="Min" defaultValue={x.min_val ?? ''}
          key={`${x._uid}-min`} onChange={(e) => onChange(x._uid, { min_val: num(e.target.value) })} />
        <input className={`ti tnum${bad(errOf(x._uid, 'max_val'))}`} inputMode="decimal" placeholder="Max" aria-label="Max" defaultValue={x.max_val ?? ''}
          key={`${x._uid}-max`} onChange={(e) => onChange(x._uid, { max_val: num(e.target.value) })} />
      </>
    );
    const del = (
      <button type="button" className="tr-x" onClick={() => onRequestDelete(x._uid)} aria-label={`Delete ${x.control_item_name || 'row'}`} title="Delete">
        <Trash2 size={16} aria-hidden="true" />
      </button>
    );
    const name = (
      <input
        className={`ti tn${bad(errOf(x._uid, 'control_item_name'))}`}
        placeholder={section === 'operator' ? 'Check name' : 'Dimension name'}
        aria-label={section === 'operator' ? 'Check name' : 'Dimension name'}
        value={x.control_item_name}
        onChange={(e) => onChange(x._uid, { control_item_name: e.target.value })}
      />
    );
    if (section === 'operator') {
      return (
        <React.Fragment key={x._uid}>
          <div className="tr">
            <span className="tr-n">{n}</span>
            {name}
            <input className="ti td" placeholder="Description, as on the checksheet" aria-label="Description" value={x.specification_content}
              onChange={(e) => onChange(x._uid, { specification_content: e.target.value })} />
            <MethodInput value={x.application_method || ''} onChange={(v) => onChange(x._uid, { application_method: v })} />
            {typeSel}
            {del}
          </div>
          {numeric && (
            <div className="tr lim">
              <span />
              {limits}
              <input className="ti" placeholder="Unit" aria-label="Unit" value={x.unit || ''} onChange={(e) => onChange(x._uid, { unit: e.target.value })} />
              <span className="tr-note">Reading must be between min and max.</span>
            </div>
          )}
        </React.Fragment>
      );
    }
    return (
      <div key={x._uid} className="tr dim">
        {name}
        {typeSel}
        {numeric ? limits : <span className="tr-note">{kind === 'passfail' ? 'Pass is OK, Fail is out of spec' : 'Ticked is OK'}</span>}
        {del}
      </div>
    );
  };

  const title = section === 'operator' ? 'Operator checks' : 'Supervisor dimensions';
  const desc = section === 'operator' ? 'Answered Yes or No for every part item.' : 'Measured on the sample part items in each lot.';

  return (
    <section className="ts">
      <div className="ts-h">
        <div>
          <h3>{title} <span>{mine.length}</span></h3>
          <p className="sub">{desc} Every box is editable.</p>
        </div>
        {items.length === 0 && onLoadStandard && (
          <button type="button" className="btn primary ts-act" onClick={onLoadStandard}>
            Load standard checks and dimensions
          </button>
        )}
      </div>

      <div className={`tt ${section === 'operator' ? 'op' : 'sv'}`}>
        {section === 'operator' && (
          <div className="th">
            <span className="hn">#</span><span>Check</span><span>Description</span><span>Method</span><span>Type</span><span />
          </div>
        )}
        {groups.map((g, gi) => {
          const rows = mine.filter((i) => i.stage_name.trim() === g.trim());
          const child = section === 'supervisor' && isChildStage(g);
          const childName = g.replace(/^child part,?\s*/i, '');
          const heading = section === 'supervisor' && /^product/i.test(g) ? 'Product (flare)' : g;
          return (
            <React.Fragment key={gi}>
              {child ? (
                <div className="tg row">
                  <b>Child part</b>
                  <input className="ti tchild" placeholder="Child part name, e.g. Tube 8.0 TSW PP" aria-label="Child part name" value={childName}
                    onChange={(e) => renameStage(g, `${CHILD_STAGE_PREFIX}, ${e.target.value}`)} />
                </div>
              ) : (
                <div className="tg">{heading}</div>
              )}
              {section === 'supervisor' && (
                <div className="th dim"><span>Dimension</span><span>Type</span><span>Min</span><span>Max</span><span /></div>
              )}
              {rows.map((x, i) => renderRow(x, i + 1))}
              <button type="button" className="tr-add" onClick={() => onAdd(g)}>
                {section === 'operator'
                  ? `+ Add ${g.toLowerCase().replace(/s$/, '')}`
                  : child ? '+ Add child part dimension' : '+ Add flare dimension'}
              </button>
            </React.Fragment>
          );
        })}
      </div>
    </section>
  );
};
