import React, { useRef } from 'react';

/** yyyy-mm-dd -> dd/mm/yyyy */
export const dmy = (iso: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
};

/**
 * Date box that always shows dd/mm/yyyy. A native date input shows the computer's own format
 * (mm/dd/yyyy on US settings), so the input is kept hidden and only used for its calendar picker.
 */
export const DateField: React.FC<{
  id: string; value: string; min?: string; max?: string; label: string; onChange: (v: string) => void;
}> = ({ id, value, min, max, label, onChange }) => {
  const ref = useRef<HTMLInputElement | null>(null);
  const open = () => {
    const el = ref.current;
    if (!el) return;
    try {
      el.showPicker();
    } catch {
      el.focus();
      el.click();
    }
  };
  return (
    <span className="dfield">
      <button type="button" id={id} className="dfield-btn" onClick={open} aria-label={`${label}: ${dmy(value) || 'not set'}`}>
        <span className={value ? undefined : 'dfield-ph'}>{dmy(value) || 'DD/MM/YYYY'}</span>
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
          <path d="M5 6h14v14H5zM5 10h14M9 4v4M15 4v4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <input
        ref={ref}
        type="date"
        className="dfield-native"
        value={value}
        min={min}
        max={max}
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => onChange(e.target.value)}
      />
    </span>
  );
};
