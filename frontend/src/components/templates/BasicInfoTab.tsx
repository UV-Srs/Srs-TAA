import React from 'react';
import { Field, inputCls } from './ui';
import type { DraftTemplate, FieldErrors } from './templateModel';
import { partNoFromInput } from './templateModel';

type BasicField = Exclude<keyof DraftTemplate, 'items'>;

interface BasicInfoTabProps {
  draft: DraftTemplate;
  errors: FieldErrors;
  isNew: boolean;
  /** Errors that only the server can know (duplicate part number or sheet ID). */
  serverErrors: FieldErrors;
  onChange: (field: BasicField, value: string) => void;
  onScan: () => void;
  /** Called when the part number field loses focus, so an existing template can be reused. */
  onPartNoBlur?: () => void;
}

/** "Part details" section (reference section.ts + .tp-pd). */
/** Vendor / customer names: letters, numbers, spaces and . , & ( ) ' / - only. */
const companyText = (v: string) => v.replace(/[^\p{L}\p{N} .,&()'/-]/gu, '');

export const BasicInfoTab: React.FC<BasicInfoTabProps> = ({ draft, errors, isNew, serverErrors, onChange, onScan, onPartNoBlur }) => {
  const err = (f: string) => errors[f] || serverErrors[f];

  return (
    <section className="ts">
      <div className="ts-h">
        <div>
          <h3>Part details</h3>
          <p className="sub">{isNew ? 'Connect a part number to this template. It appears on reports and printed labels.' : 'Identifies the part this checksheet is for. It appears on reports and printed labels.'}</p>
        </div>
        <button type="button" className="btn ts-act" onClick={onScan} title="Scan a barcode or QR to use as this template's part number">
          {isNew ? 'Connect part number' : 'Scan part number'}
        </button>
      </div>

      <div className="tp-pd">
        <Field label="Template name" htmlFor="tpl-title" required error={err('document_title')} hint="Shown as the title of the checksheet and its reports." className="wide">
          <input
            id="tpl-title"
            value={draft.document_title}
            onChange={(e) => onChange('document_title', e.target.value)}
            placeholder="e.g. Initial flow management checksheet, purge line pipe"
            className={inputCls(err('document_title'))}
          />
        </Field>

        <Field label="Part no." htmlFor="tpl-part-no" required error={err('part_no')} hint={isNew
          ? 'Exactly 11 letters and digits: the part number inside the lot barcode (characters 6 to 16). Connect it to this template: scan it or type it. One template per part number.'
          : 'Exactly 11 letters and digits: the part number inside the lot barcode (characters 6 to 16). One template per part number. Typing one that already has a template opens it.'}>
          <input
            id="tpl-part-no"
            value={draft.part_no}
            onChange={(e) => onChange('part_no', partNoFromInput(e.target.value))}
            onBlur={onPartNoBlur}
            placeholder="e.g. 18569M75T30"
            autoCapitalize="characters"
            spellCheck={false}
            className={`${inputCls(err('part_no'))} mono`}
          />
        </Field>

        <Field label="Part name" htmlFor="tpl-part-name" required error={err('part_name')}>
          <input
            id="tpl-part-name"
            value={draft.part_name}
            onChange={(e) => onChange('part_name', e.target.value)}
            placeholder="e.g. Pipe, purge line (RH)"
            className={inputCls(err('part_name'))}
          />
        </Field>

        <Field label="Category" htmlFor="tpl-category" error={err('part_category')}>
          <select
            id="tpl-category"
            value={draft.part_category}
            onChange={(e) => onChange('part_category', e.target.value)}
            className={inputCls()}
          >
            <option value="MAIN PART">Main part</option>
            <option value="CHILD PART">Child part</option>
          </select>
        </Field>

        <Field
          label="Sheet ID"
          htmlFor="tpl-sheet-id"
          error={err('sheet_id')}
          hint={isNew ? 'Generated automatically. Used for the QR code and barcode, and fixed after saving.' : 'Generated automatically. Fixed after the template is created.'}
        >
          <input
            id="tpl-sheet-id"
            value={draft.sheet_id}
            readOnly
            disabled
            className={`${inputCls(err('sheet_id'))} mono`}
          />
        </Field>

        <Field label="Model" htmlFor="tpl-model" error={err('model_name')}>
          <input
            id="tpl-model"
            value={draft.model_name}
            onChange={(e) => onChange('model_name', e.target.value)}
            placeholder="Model"
            className={inputCls()}
          />
        </Field>

        <Field label="Vendor" htmlFor="tpl-vendor" error={err('vendor_name')}>
          <input
            id="tpl-vendor"
            value={draft.vendor_name}
            onChange={(e) => onChange('vendor_name', companyText(e.target.value))}
            placeholder="Vendor"
            className={inputCls()}
          />
        </Field>

        <Field label="Customer" htmlFor="tpl-customer" error={err('customer_name')}>
          <input
            id="tpl-customer"
            value={draft.customer_name}
            onChange={(e) => onChange('customer_name', companyText(e.target.value))}
            placeholder="Customer"
            className={inputCls()}
          />
        </Field>
      </div>
    </section>
  );
};
