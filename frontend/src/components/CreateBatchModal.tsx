import React, { useState, useEffect } from 'react';
import { X, Barcode, Layers, AlertCircle, CheckCircle2 } from 'lucide-react';
import { SheetTemplate } from '../types';
import { fetchSheets, createBatch } from '../api';
import '../admin/dashboard.css';

interface CreateBatchModalProps {
  isOpen: boolean;
  initialCode?: string;
  initialSheetId?: string;
  linkBarcode?: string;
  onClose: () => void;
  onBatchCreated: (batchId: number) => void;
}

export const CreateBatchModal: React.FC<CreateBatchModalProps> = ({
  isOpen,
  initialCode = '',
  initialSheetId = '',
  linkBarcode = '',
  onClose,
  onBatchCreated,
}) => {
  const [templates, setTemplates] = useState<SheetTemplate[]>([]);
  const [selectedSheetId, setSelectedSheetId] = useState<string>('');
  const [lotNumber, setLotNumber] = useState<string>('');
  const [productName, setProductName] = useState<string>('');
  const [lotQuantity, setLotQuantity] = useState<number>(100);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [isLoadingTemplates, setIsLoadingTemplates] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setErrorMsg(null);

      let cleanLot = initialCode ? initialCode.trim() : '';
      if (cleanLot.startsWith('TAA:SHEET:')) cleanLot = '';
      setLotNumber(cleanLot);

      loadTemplates();
    }
  }, [isOpen, initialCode, initialSheetId]);

  const loadTemplates = async () => {
    try {
      setIsLoadingTemplates(true);
      const sheets = await fetchSheets();
      setTemplates(sheets);

      // Determine initial template selection
      let targetSheetId = '';
      if (initialSheetId && sheets.some(s => s.sheet_id === initialSheetId)) {
        targetSheetId = initialSheetId;
      } else {
        targetSheetId = sheets[0]?.sheet_id || '';
      }
      setSelectedSheetId(targetSheetId);
      const activeTpl = sheets.find(s => s.sheet_id === targetSheetId);
      setProductName(activeTpl?.part_name || activeTpl?.document_title || '');
      // Template Rules: start from the template's standard lot size (still editable).
      if (activeTpl?.lot_size) setLotQuantity(activeTpl.lot_size);
    } catch (err: any) {
      setErrorMsg('Failed to load inspection templates.');
    } finally {
      setIsLoadingTemplates(false);
    }
  };

  const handleTemplateChange = (sheetId: string) => {
    setSelectedSheetId(sheetId);
    const tmpl = templates.find(t => t.sheet_id === sheetId);
    if (tmpl) setProductName(tmpl.part_name || tmpl.document_title || '');
    // Template Rules: start from the template's standard lot size (still editable).
    if (tmpl?.lot_size) setLotQuantity(tmpl.lot_size);
  };

  const selectedTemplate = templates.find(t => t.sheet_id === selectedSheetId);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSheetId) { setErrorMsg('Please select an inspection sheet template.'); return; }
    if (!lotNumber.trim()) { setErrorMsg('Please enter a lot / barcode number. It can’t be only spaces.'); return; }

    try {
      setIsSubmitting(true);
      setErrorMsg(null);
      const newBatch = await createBatch({
        sheet_id: selectedSheetId,
        lot_number: lotNumber.trim(),
        lot_quantity: Number(lotQuantity) || 100,
        product_name: productName,
      });
      onBatchCreated(newBatch.batch_id);
      onClose();
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to create batch.');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!isOpen) return null;


  return (
    <>
      <div className="modal-bg" />
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="cbm-title">
        <form onSubmit={handleSubmit}>
          {/* Header */}
          <div className="modal-h">
            <div>
              <h3 id="cbm-title">New Lot</h3>
              <p className="sub">Release lot to shop floor for operator inspection</p>
            </div>
            <button type="button" className="ghost" onClick={onClose} aria-label="Close">
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Body */}
          <div className="modal-b">
            {/* Lot Number */}
            <label className="fld">
              <span className="lblrow">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Barcode className="w-4 h-4" />
                  Lot / Barcode Number
                </span>
                {initialCode && <span className="scanned">Scanned</span>}
              </span>
              <input
                type="text"
                className="mono"
                required
                autoFocus
                value={lotNumber}
                onChange={e => setLotNumber(e.target.value)}
                placeholder="e.g. B-24125 or LOT-2026-500"
              />
            </label>

            {/* Template Selection */}
            <label className="fld">
              <span className="lblrow">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Layers className="w-4 h-4" />
                  Inspection sheet template
                </span>
              </span>
              <select
                value={selectedSheetId}
                onChange={e => handleTemplateChange(e.target.value)}
                disabled={isLoadingTemplates}
              >
                {templates.map(t => (
                  <option key={t.sheet_id} value={t.sheet_id}>
                    {t.sheet_id} — {t.part_name || t.document_title} ({t.part_no})
                  </option>
                ))}
              </select>
            </label>

            {selectedTemplate && (
              <div className="tplinfo">
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <b>{selectedTemplate.part_name || 'Standard Part'}</b>
                  <span className="mono sub" style={{ fontSize: 12 }}>Part #{selectedTemplate.part_no}</span>
                </div>
                <p>{selectedTemplate.document_title}</p>
                <small>
                  Customer: {selectedTemplate.customer_name || 'N/A'} · Vendor: {selectedTemplate.vendor_name || 'N/A'} · {selectedTemplate.control_items?.length || 0} checkpoints
                </small>
              </div>
            )}

            {/* Lot Quantity */}
            <label className="fld">
              <span>Lot quantity (pcs)</span>
              <input
                type="number"
                value={lotQuantity}
                onChange={e => setLotQuantity(Number(e.target.value))}
                min="1"
                required
              />
            </label>

            {errorMsg && (
              <div className="errmsg" style={{ margin: 0 }}>
                <AlertCircle className="w-4 h-4" />
                <span>{errorMsg}</span>
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="modal-f">
            <span className="grow" />
            <button type="button" className="btn" onClick={onClose}>Cancel</button>
            <button
              type="submit"
              className="btn primary"
              disabled={isSubmitting || !lotNumber.trim() || !selectedSheetId}
            >
              <CheckCircle2 className="w-4 h-4" />
              {isSubmitting ? 'Creating…' : 'Create lot'}
            </button>
          </div>
        </form>
      </div>
    </>
  );
};
