import React, { useState, useEffect } from 'react';
import { X, Printer } from 'lucide-react';
import { fetchSheetQRCodes } from '../api';
import '../admin/dashboard.css';

interface PrintLabelModalProps {
  isOpen: boolean;
  onClose: () => void;
  sheetId: string;
}

export const PrintLabelModal: React.FC<PrintLabelModalProps> = ({
  isOpen,
  onClose,
  sheetId,
}) => {
  const [data, setData] = useState<{
    sheet_id: string;
    document_title: string;
    part_no?: string;
    qr_code_value: string;
    barcode_value: string;
    qr_image_url: string;
    barcode_image_url: string;
  } | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  useEffect(() => {
    if (isOpen && sheetId) {
      loadCodes();
    }
  }, [isOpen, sheetId]);

  const loadCodes = async () => {
    try {
      setLoading(true);
      const res = await fetchSheetQRCodes(sheetId);
      setData(res);
    } catch (err) {
      console.error('Failed to load QR codes:', err);
    } finally {
      setLoading(false);
    }
  };

  const handlePrint = () => {
    window.print();
  };

  if (!isOpen) return null;

  return (
    <>
      <div className="modal-bg no-print" />
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="plm-title">
        {/* Header */}
        <div className="modal-h no-print">
          <h3 id="plm-title">Print sheet QR / barcode label</h3>
          <button type="button" className="ghost" onClick={onClose} aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Printable Label */}
        <div className="modal-b">
          {loading ? (
            <div className="adm-loading" style={{ padding: 32 }}>
              <div className="adm-spin" />
              Loading codes…
            </div>
          ) : data ? (
            <div className="lbl-card">
              <div className="lbl-t">
                <b>AI-Smart Scan Checksheet</b>
                <span>{data.document_title}</span>
              </div>

              <dl className="dl">
                <div>
                  <dt>Sheet ID</dt>
                  <dd>{data.sheet_id}</dd>
                </div>
                <div>
                  <dt>Part no</dt>
                  <dd>{data.part_no || 'N/A'}</dd>
                </div>
              </dl>

              <div className="lbl-codes">
                <div>
                  <img src={data.qr_image_url} alt="QR Code" className="qr" />
                  <small className="mono">{data.qr_code_value}</small>
                </div>
                <div>
                  <img src={data.barcode_image_url} alt="Barcode" className="bc" />
                  <small className="mono">{data.barcode_value}</small>
                </div>
              </div>
            </div>
          ) : null}
        </div>

        {/* Footer */}
        <div className="modal-f no-print">
          <button type="button" className="btn" onClick={onClose}>Close</button>
          <span className="grow" />
          <button type="button" className="btn primary" onClick={handlePrint}>
            <Printer className="w-4 h-4" />
            Print label
          </button>
        </div>
      </div>
    </>
  );
};
