import React, { useState } from 'react';
import { toast } from 'react-toastify';
import { FiEdit3 } from 'react-icons/fi';
import { correctCheckInTime } from '../services/api';
import { Badge } from './ui';
import { formatTime, formatDateTime, toDate } from '../utils/format';

const overlay = { position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 16 };
const label = { fontSize: 13, fontWeight: 600, color: '#5d6d7e' };

const pad = (n) => String(n).padStart(2, '0');
function toHHMM(value) {
  const d = toDate(value);
  return d ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : '';
}

/**
 * "Corrected" badge for a sign-in an admin changed. Hover shows the time the
 * phone recorded and the reason, so the change is never hidden.
 */
export function CorrectedBadge({ record }) {
  if (!record?.corrected_at) return null;
  const title = [
    `Phone recorded ${formatTime(record.original_check_in_time)}`,
    `Corrected ${formatDateTime(record.corrected_at)}`,
    record.correction_reason ? `Reason: ${record.correction_reason}` : null,
  ].filter(Boolean).join('\n');
  return (
    <span title={title}>
      <Badge tone="blue" icon={FiEdit3}>Corrected</Badge>
    </span>
  );
}

/**
 * Dialog for an admin to correct a sign-in time (same day). The server keeps
 * the phone's time, works out "late" again and records the change in the
 * audit log.
 */
export function CorrectCheckInDialog({ record, onClose, onSaved }) {
  const [time, setTime] = useState(() => toHHMM(record.check_in_time));
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (!time) { toast.error('Enter the time they actually arrived'); return; }
    if (reason.trim().length < 3) { toast.error('Give a reason for the correction'); return; }
    setSaving(true);
    try {
      const { data } = await correctCheckInTime(record.id, { time, reason: reason.trim() });
      toast.success(`${record.first_name}'s sign-in is now ${formatTime(data.check_in_time)}${data.is_late ? ' (late)' : ' (on time)'}`);
      onSaved?.(data);
      onClose();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not correct the sign-in time');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={overlay} onClick={(e) => { if (e.target === e.currentTarget && !saving) onClose(); }}>
      <div className="ga-card" role="dialog" aria-modal="true" aria-labelledby="correct-title" style={{ padding: 24, width: 440, maxWidth: '100%' }}>
        <h3 id="correct-title" style={{ fontSize: 18, marginBottom: 10 }}>Correct sign-in time</h3>
        <p style={{ fontSize: 14, color: '#555', marginBottom: 4 }}>
          <strong>{record.first_name} {record.last_name}</strong> ({record.staff_id})
        </p>
        <p style={{ fontSize: 13, color: '#7f8c8d', marginBottom: 14 }}>
          Phone recorded {formatTime(record.original_check_in_time || record.check_in_time)}
          {record.is_late ? ' · marked late' : ''}
        </p>

        <label htmlFor="correct-time" style={label}>Time they actually arrived</label>
        <input
          id="correct-time"
          type="time"
          className="ga-input"
          value={time}
          onChange={(e) => setTime(e.target.value)}
          style={{ width: '100%', margin: '6px 0 14px' }}
        />

        <label htmlFor="correct-reason" style={label}>Reason</label>
        <textarea
          id="correct-reason"
          className="ga-input"
          autoFocus
          maxLength={300}
          placeholder="e.g. Arrived 7:20 AM but could not sign in (account problem)."
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          style={{ width: '100%', minHeight: 72, resize: 'vertical', margin: '6px 0 8px' }}
        />
        <p style={{ fontSize: 12, color: '#95a5a6', marginBottom: 16 }}>
          The phone's time is kept, Late is worked out again, and this change is saved in the Audit Log.
        </p>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="ga-btn" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="button" className="ga-btn ga-btn-primary" onClick={save} disabled={saving}>
            {saving ? 'Saving...' : 'Save correction'}
          </button>
        </div>
      </div>
    </div>
  );
}
