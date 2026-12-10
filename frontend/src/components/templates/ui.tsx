import React, { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';

/** Input style shared by the template builder: the reference design's editable box (.ti). */
export const inputCls = (error?: string) => `ti${error ? ' bad' : ''}`;

interface FieldProps {
  label: string;
  htmlFor?: string;
  error?: string;
  hint?: string;
  required?: boolean;
  /** Extra classes; "wide" spans two columns of the .tp-pd grid. */
  className?: string;
  children: React.ReactNode;
}

/** A labelled box in the reference's part-details grid (.tp-pd). */
export const Field: React.FC<FieldProps> = ({ label, htmlFor, error, hint, required, className = '', children }) => (
  <div className={`tpf ${className}`}>
    <label htmlFor={htmlFor}>
      {label}
      {required && <span className="req"> *</span>}
    </label>
    {children}
    {error ? (
      <p role="alert" className="err">{error}</p>
    ) : hint ? (
      <small>{hint}</small>
    ) : null}
  </div>
);

interface NumberInputProps {
  id?: string;
  value: number | null;
  onChange: (v: number | null) => void;
  placeholder?: string;
  error?: string;
  className?: string;
  ariaLabel?: string;
}

/** Keeps what the user is typing ("1.", "-") while exposing a clean number | null to the parent. */
export const NumberInput: React.FC<NumberInputProps> = ({ id, value, onChange, placeholder, error, className = '', ariaLabel }) => {
  const toText = (v: number | null) => (v == null ? '' : String(v));
  const [text, setText] = useState(toText(value));
  useEffect(() => {
    const parsed = text.trim() === '' ? null : Number(text);
    if (parsed !== value) setText(toText(value));
    // Only resync when the parent value changes (for example after Save or a type switch).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  return (
    <input
      id={id}
      type="number"
      step="any"
      inputMode="decimal"
      aria-label={ariaLabel}
      value={text}
      placeholder={placeholder}
      onChange={(e) => {
        const raw = e.target.value;
        setText(raw);
        if (raw.trim() === '') onChange(null);
        else if (!Number.isNaN(Number(raw))) onChange(Number(raw));
      }}
      className={`${inputCls(error)} tnum mono ${className}`}
    />
  );
};

interface ConfirmDialogProps {
  title: string;
  children: React.ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  /** When set, the confirm button stays disabled until this exact text is typed. */
  requireText?: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Confirmation dialog in the reference design's modal (.modal-bg / .modal). */
export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  title, children, confirmLabel, cancelLabel = 'Cancel', danger, requireText, busy, onConfirm, onCancel,
}) => {
  const [typed, setTyped] = useState('');
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel, busy]);

  const blocked = busy || (requireText != null && typed.trim() !== requireText);

  return (
    <>
      <div className="modal-bg" />
      <div className="modal cd-modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-h">
          <h3>{title}</h3>
        </div>
        <div className="modal-b">
          <div className="cd-row">
            {danger && (
              <span className="cd-ico" aria-hidden="true">
                <AlertTriangle className="w-5 h-5" />
              </span>
            )}
            <div className="cd-txt">{children}</div>
          </div>

          {requireText != null && (
            <Field label={`Type ${requireText} to confirm`} htmlFor="confirm-text">
              <input
                id="confirm-text"
                autoFocus
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                className={`${inputCls()} mono`}
                autoComplete="off"
              />
            </Field>
          )}
        </div>
        <div className="modal-f end">
          <button type="button" className="btn" onClick={onCancel} disabled={busy}>{cancelLabel}</button>
          <button
            type="button"
            className={`btn ${danger ? 'danger' : 'primary'}`}
            onClick={onConfirm}
            disabled={blocked}
          >
            {busy ? 'Working...' : confirmLabel}
          </button>
        </div>
      </div>
    </>
  );
};
