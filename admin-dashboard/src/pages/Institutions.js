import React, { useState, useEffect, useMemo } from 'react';
import { toast } from 'react-toastify';
import { useNavigate } from 'react-router-dom';
import { FiSearch, FiMapPin, FiUsers, FiCopy, FiEye, FiEyeOff, FiRefreshCw, FiLock, FiTrash2, FiShield, FiHome, FiCheckCircle, FiClock, FiAlertTriangle, FiPlusCircle, FiCalendar, FiDownload } from 'react-icons/fi';
import { PageHeader, StatCard } from '../components/ui';
import { formatDate, timeAgo } from '../utils/format';
import InstitutionLogo from '../components/InstitutionLogo';
import { getAllInstitutions, getInstitutionAdminCredentials, createInstitutionAdminCredentials, deleteInstitution, extendInstitutionTrial, setInstitutionType, downloadInstitutionTracking } from '../services/api';

const styles = {
  header: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' },
  title: { fontSize: '24px', fontWeight: '700' },
  searchBox: {
    display: 'flex', alignItems: 'center', gap: '8px',
    background: '#fff', border: '1px solid #e0e0e0', borderRadius: '10px',
    padding: '9px 14px', width: '100%', maxWidth: '380px',
  },
  searchInput: { border: 'none', flex: 1, fontSize: '14px', outline: 'none' },
  table: { width: '100%', background: '#fff', borderRadius: '12px', overflow: 'hidden', boxShadow: '0 2px 8px rgba(0,0,0,0.06)', borderCollapse: 'collapse' },
  th: { padding: '14px 16px', textAlign: 'left', fontSize: '12px', fontWeight: '600', color: '#7f8c8d', textTransform: 'uppercase', borderBottom: '2px solid #f0f0f0' },
  td: { padding: '14px 16px', fontSize: '13px', borderBottom: '1px solid #f5f5f5', verticalAlign: 'top' },
  code: { fontFamily: 'monospace', fontSize: '12px', background: '#f6f8fa', padding: '2px 6px', borderRadius: '4px' },
  badge: (color, bg) => ({
    padding: '3px 8px', borderRadius: '10px', fontSize: '11px', fontWeight: '600', color, background: bg,
    display: 'inline-block', textTransform: 'capitalize',
  }),
  copyBtn: { background: 'none', color: '#7f8c8d', padding: '2px', marginLeft: '4px', verticalAlign: 'middle', cursor: 'pointer', border: 'none' },
  credsBox: { background: '#f6f8fa', borderRadius: '8px', padding: '8px 10px', minWidth: '160px' },
  credsLabel: { fontSize: '11px', color: '#7f8c8d', textTransform: 'uppercase', letterSpacing: '0.3px' },
  credsValue: { fontFamily: 'monospace', fontSize: '13px', fontWeight: '600', color: '#2c3e50' },
  actionBtn: {
    marginTop: '8px', padding: '4px 10px', borderRadius: '6px', fontSize: '12px', fontWeight: '600',
    border: '1px solid #d0d0d0', background: '#fff', color: '#1a5276', cursor: 'pointer',
    display: 'inline-flex', alignItems: 'center', gap: '5px',
  },
  resetBtn: { color: '#e74c3c', borderColor: '#f5c6cb' },
  revealBtn: { background: 'none', border: 'none', color: '#7f8c8d', cursor: 'pointer', padding: '2px 4px', verticalAlign: 'middle' },
  empty: { textAlign: 'center', padding: '40px', color: '#95a5a6' },
  deleteRowBtn: {
    padding: '6px 10px', borderRadius: '6px', fontSize: '12px', fontWeight: '600',
    border: '1px solid #f5c6cb', background: '#fff', color: '#e74c3c', cursor: 'pointer',
    display: 'inline-flex', alignItems: 'center', gap: '5px',
  },
  modalOverlay: {
    position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
    background: 'rgba(0,0,0,0.5)', display: 'flex',
    alignItems: 'center', justifyContent: 'center', zIndex: 1000,
  },
  modal: {
    background: '#fff', borderRadius: '12px', padding: '24px',
    width: '440px', maxWidth: '90vw', boxShadow: '0 20px 60px rgba(0,0,0,0.3)',
  },
  confirmInput: {
    width: '100%', padding: '10px 12px', border: '1px solid #e0e0e0', borderRadius: '8px',
    fontSize: '14px', fontFamily: 'monospace', margin: '6px 0 20px', boxSizing: 'border-box',
  },
  cancelBtn: {
    padding: '8px 20px', borderRadius: '6px', fontSize: '14px',
    background: '#f0f0f0', color: '#333', border: 'none', cursor: 'pointer',
  },
  extendBtn: {
    marginTop: '6px', padding: '3px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: '600',
    border: '1px solid #d0d0d0', background: '#fff', color: '#1a5276', cursor: 'pointer',
    display: 'inline-flex', alignItems: 'center', gap: '4px',
  },
  presetBtn: (active) => ({
    padding: '6px 12px', borderRadius: '16px', fontSize: '13px', fontWeight: '600', cursor: 'pointer',
    border: `1px solid ${active ? '#1a5276' : '#d0d0d0'}`, background: active ? '#1a5276' : '#fff', color: active ? '#fff' : '#2c3e50',
  }),
  primaryBtn: {
    padding: '8px 20px', borderRadius: '6px', fontSize: '14px',
    background: '#1a5276', color: '#fff', border: 'none', cursor: 'pointer',
  },
  deleteBtn: {
    padding: '8px 20px', borderRadius: '6px', fontSize: '14px',
    background: '#e74c3c', color: '#fff', border: 'none', cursor: 'pointer',
  },
};

const SUBSCRIPTION_COLORS = {
  trialing: { color: '#f39c12', bg: '#fff8e1' },
  active: { color: '#27ae60', bg: '#e8f5e9' },
  past_due: { color: '#e74c3c', bg: '#ffebee' },
  cancelled: { color: '#7f8c8d', bg: '#f0f0f0' },
};

function daysRemaining(dateStr) {
  if (!dateStr) return null;
  const ms = new Date(dateStr).getTime() - Date.now();
  return Math.max(0, Math.ceil(ms / (24 * 60 * 60 * 1000)));
}

function remainingFor(inst) {
  if (inst.subscription_status === 'trialing') return daysRemaining(inst.subscription_trial_end);
  if (inst.subscription_status === 'active') return daysRemaining(inst.subscription_period_end);
  return null;
}

const EXTEND_PRESETS = [7, 14, 30, 60];

// When the trial (or paid plan) ends now; extra days count from then or from today, whichever is later
function currentEnd(inst) {
  return inst.subscription_status === 'active' ? inst.subscription_period_end : inst.subscription_trial_end;
}

function extendedEnd(inst, days) {
  const end = currentEnd(inst) ? new Date(currentEnd(inst)).getTime() : 0;
  return new Date(Math.max(end, Date.now()) + days * 24 * 60 * 60 * 1000);
}

const STATUS_FILTERS = [
  { key: '', label: 'All' },
  { key: 'active', label: 'Paying' },
  { key: 'trialing', label: 'On trial' },
  { key: 'ending', label: 'Ending in 7 days' },
  { key: 'past_due', label: 'Overdue' },
  { key: 'cancelled', label: 'Cancelled' },
];

const SORTS = {
  newest: (a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0),
  name: (a, b) => (a.name || '').localeCompare(b.name || ''),
  staff: (a, b) => Number(b.staff_count || 0) - Number(a.staff_count || 0),
  ending: (a, b) => (remainingFor(a) ?? 9999) - (remainingFor(b) ?? 9999),
};

function matchesStatus(inst, key) {
  if (!key) return true;
  if (key === 'ending') {
    const r = remainingFor(inst);
    return r !== null && r <= 7;
  }
  return (inst.subscription_status || 'cancelled') === key;
}

export default function Institutions() {
  const navigate = useNavigate();
  const [statusFilter, setStatusFilter] = useState('');
  const [sortBy, setSortBy] = useState('newest');
  const [skipInstallDay, setSkipInstallDay] = useState(true);
  const [downloading, setDownloading] = useState(false);

  const downloadTracking = async () => {
    setDownloading(true);
    try {
      const res = await downloadInstitutionTracking(skipInstallDay);
      const url = URL.createObjectURL(res.data);
      const link = document.createElement('a');
      link.href = url;
      link.download = `geoattend_institution_tracking_${new Date().toISOString().slice(0, 10)}.xlsx`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch {
      toast.error('Could not download the tracking sheet. Please try again.');
    } finally {
      setDownloading(false);
    }
  };
  const [institutions, setInstitutions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [creds, setCreds] = useState({});
  const [resettingId, setResettingId] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [confirmText, setConfirmText] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [typeSaving, setTypeSaving] = useState(null);

  // School or business: decides whether its staff and admin see Leave
  const changeType = async (inst, type) => {
    if (type === (inst.institution_type || 'school')) return;
    setTypeSaving(inst.id);
    try {
      await setInstitutionType(inst.id, type);
      setInstitutions((list) => list.map((i) => (i.id === inst.id ? { ...i, institution_type: type } : i)));
      toast.success(`${inst.name} is now a ${type}. Leave is ${type === 'business' ? 'on' : 'hidden'} for it.`);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not change the type');
    } finally {
      setTypeSaving(null);
    }
  };
  const [extendTarget, setExtendTarget] = useState(null);
  const [extendDays, setExtendDays] = useState('7');
  const [extending, setExtending] = useState(false);

  useEffect(() => {
    getAllInstitutions()
      .then(r => setInstitutions(r.data))
      .catch(() => toast.error('Failed to load institutions'))
      .finally(() => setLoading(false));
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return institutions
      .filter(i => matchesStatus(i, statusFilter))
      .filter(i => !q ||
        (i.name || '').toLowerCase().includes(q) ||
        (i.institution_code || '').toLowerCase().includes(q) ||
        (i.city || '').toLowerCase().includes(q) ||
        (i.region || '').toLowerCase().includes(q))
      .sort(SORTS[sortBy]);
  }, [institutions, search, statusFilter, sortBy]);

  const overview = useMemo(() => {
    const o = { total: institutions.length, members: 0, active: 0, trialing: 0, ending: 0, overdue: 0, newThisMonth: 0 };
    const now = new Date();
    institutions.forEach((i) => {
      o.members += Number(i.staff_count || 0);
      if (i.subscription_status === 'active') o.active += 1;
      if (i.subscription_status === 'trialing') o.trialing += 1;
      if (i.subscription_status === 'past_due') o.overdue += 1;
      const r = remainingFor(i);
      if (r !== null && r <= 7) o.ending += 1;
      const c = i.created_at ? new Date(i.created_at) : null;
      if (c && c.getMonth() === now.getMonth() && c.getFullYear() === now.getFullYear()) o.newThisMonth += 1;
    });
    return o;
  }, [institutions]);

  const countFor = (key) => institutions.filter(i => matchesStatus(i, key)).length;

  const copyText = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Copied to clipboard');
    } catch {
      toast.info(text);
    }
  };

  const showCredentials = async (id) => {
    setCreds(prev => ({ ...prev, [id]: { ...prev[id], loading: true } }));
    try {
      const { data } = await getInstitutionAdminCredentials(id);
      setCreds(prev => ({
        ...prev,
        [id]: {
          loaded: true,
          staffId: data.credentials.staffId,
          password: data.credentials.password,
          passwordUnavailable: Boolean(data.credentials.passwordUnavailable),
          revealed: true,
          loading: false,
        },
      }));
      if (data.credentials.passwordUnavailable) {
        toast.warn('Stored password unreadable with the current server key — use Generate Credentials to replace it');
      }
    } catch (err) {
      if (err.response?.status === 404) {
        setCreds(prev => ({ ...prev, [id]: { loaded: true, missing: true, loading: false } }));
      } else {
        setCreds(prev => ({ ...prev, [id]: { loaded: false, loading: false, error: err.response?.data?.error || 'Failed to load' } }));
        toast.error(err.response?.data?.error || 'Failed to load admin credentials');
      }
    }
  };

  const generateCredentials = async (id) => {
    setResettingId(id);
    try {
      const { data } = await createInstitutionAdminCredentials(id);
      setCreds(prev => ({
        ...prev,
        [id]: { loaded: true, staffId: data.credentials.staffId, password: data.credentials.password, revealed: true, loading: false },
      }));
      toast.success(data.message || 'Admin credentials generated');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to generate admin credentials');
    } finally {
      setResettingId(null);
    }
  };

  // Codes are unique but names repeat (e.g. several "Rising Soul"), so confirm with the code
  const confirmValue = (inst) => inst.institution_code || inst.name;

  const openDelete = (inst) => {
    setDeleteTarget(inst);
    setConfirmText('');
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteInstitution(deleteTarget.id);
      setInstitutions(prev => prev.filter(i => i.id !== deleteTarget.id));
      toast.success(`${deleteTarget.name} deleted`);
      setDeleteTarget(null);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to delete institution');
    } finally {
      setDeleting(false);
    }
  };

  const openExtend = (inst) => {
    setExtendTarget(inst);
    setExtendDays('7');
  };

  const daysValue = Number(extendDays);
  const daysValid = Number.isInteger(daysValue) && daysValue >= 1 && daysValue <= 365;

  const handleExtend = async () => {
    if (!extendTarget || !daysValid) return;
    setExtending(true);
    try {
      const { data } = await extendInstitutionTrial(extendTarget.id, daysValue);
      const sub = data.subscription;
      setInstitutions(prev => prev.map(i => (i.id === extendTarget.id ? {
        ...i,
        subscription_status: sub.status,
        subscription_plan: sub.planName,
        subscription_trial_end: sub.trialEnd,
        subscription_period_end: sub.currentPeriodEnd,
      } : i)));
      toast.success(data.message || 'Extended');
      setExtendTarget(null);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to extend');
    } finally {
      setExtending(false);
    }
  };

  const toggleReveal = (id) => {
    setCreds(prev => ({ ...prev, [id]: { ...prev[id], revealed: !prev[id].revealed } }));
  };

  const copyCode = async (code) => {
    try {
      await navigator.clipboard.writeText(code);
      toast.success('Institution code copied');
    } catch {
      toast.info(`Code: ${code}`);
    }
  };

  const renderCredentialsCell = (inst) => {
    const c = creds[inst.id];

    if (c?.loading) {
      return <div style={{ color: '#95a5a6', fontSize: '12px' }}>Loading...</div>;
    }

    if (c?.loaded) {
      if (c.missing) {
        return (
          <div style={styles.credsBox}>
            <div style={{ fontSize: '12px', color: '#856404', background: '#fff3cd', borderRadius: '4px', padding: '4px 8px', marginBottom: '6px' }}>
              No credentials stored
            </div>
            <button style={styles.actionBtn} onClick={() => generateCredentials(inst.id)} disabled={resettingId === inst.id}>
              <FiLock size={12} /> {resettingId === inst.id ? 'Generating...' : 'Generate Credentials'}
            </button>
          </div>
        );
      }

      return (
        <div style={styles.credsBox}>
          <div>
            <span style={styles.credsLabel}>Admin ID</span>
            <div style={{ display: 'flex', alignItems: 'center' }}>
              <span style={styles.credsValue}>{c.staffId}</span>
              <button style={styles.copyBtn} title="Copy Admin ID" onClick={() => copyText(c.staffId)}><FiCopy size={12} /></button>
            </div>
          </div>
          <div style={{ marginTop: '4px' }}>
            <span style={styles.credsLabel}>Password</span>
            {c.passwordUnavailable ? (
              <div style={{ fontSize: '12px', color: '#856404', background: '#fff3cd', borderRadius: '4px', padding: '4px 8px', marginTop: '2px' }}>
                Cannot be decrypted with this server's key — generate new credentials to replace it
              </div>
            ) : (
              <div style={{ display: 'flex', alignItems: 'center' }}>
                <span style={styles.credsValue}>{c.revealed ? c.password : '••••••••'}</span>
                <button style={styles.revealBtn} title={c.revealed ? 'Hide' : 'Show'} onClick={() => toggleReveal(inst.id)}>
                  {c.revealed ? <FiEyeOff size={13} /> : <FiEye size={13} />}
                </button>
                <button style={styles.copyBtn} title="Copy Password" onClick={() => copyText(c.password)}><FiCopy size={12} /></button>
              </div>
            )}
          </div>
          <button style={{ ...styles.actionBtn, ...styles.resetBtn }} onClick={() => generateCredentials(inst.id)} disabled={resettingId === inst.id}>
            <FiRefreshCw size={12} /> {resettingId === inst.id ? 'Resetting...' : 'Reset Password'}
          </button>
        </div>
      );
    }

    return (
      <button style={styles.actionBtn} onClick={() => showCredentials(inst.id)}>
        <FiLock size={12} /> Show Credentials
      </button>
    );
  };

  return (
    <div>
      <PageHeader
        title="Institutions"
        subtitle={`${overview.total} institutions · ${overview.members} member accounts · ${overview.newThisMonth} joined this month`}
        actions={(
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <label style={{ fontSize: 13, color: '#566573', display: 'inline-flex', alignItems: 'center', gap: 6 }} title="Each institution's first day of sign-ins is the setup day, so it is not a normal working day">
              <input type="checkbox" checked={skipInstallDay} onChange={e => setSkipInstallDay(e.target.checked)} />
              Leave out installation day
            </label>
            <button type="button" className="ga-btn" onClick={downloadTracking} disabled={downloading}>
              <FiDownload size={14} /> {downloading ? 'Preparing...' : 'Download tracking (Excel)'}
            </button>
            <button type="button" className="ga-btn ga-btn-primary" onClick={() => navigate('/institutions/new')}><FiPlusCircle size={14} /> New institution</button>
          </div>
        )}
      />

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 14, marginBottom: 18 }}>
        <StatCard label="Institutions" value={loading ? '–' : overview.total} hint={`${overview.members} members in total`} icon={FiHome} color="#3498db" onClick={() => setStatusFilter('')} />
        <StatCard label="Paying" value={loading ? '–' : overview.active} hint="Active subscriptions" icon={FiCheckCircle} color="#27ae60" onClick={() => setStatusFilter('active')} />
        <StatCard label="On trial" value={loading ? '–' : overview.trialing} hint="Free trial running" icon={FiClock} color="#8e44ad" onClick={() => setStatusFilter('trialing')} />
        <StatCard label="Ending soon" value={loading ? '–' : overview.ending} hint="Trial or plan ends within 7 days" icon={FiAlertTriangle} color="#f39c12" onClick={() => { setStatusFilter('ending'); setSortBy('ending'); }} />
        <StatCard label="Overdue" value={loading ? '–' : overview.overdue} hint="Payment past due" icon={FiAlertTriangle} color="#e74c3c" onClick={() => setStatusFilter('past_due')} />
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        {STATUS_FILTERS.map(f => (
          <button key={f.key || 'all'} type="button" className={`ga-chip${statusFilter === f.key ? ' is-active' : ''}`} onClick={() => setStatusFilter(f.key)}>
            {f.label} <span className="ga-chip-count">{countFor(f.key)}</span>
          </button>
        ))}
      </div>

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 14 }}>
        <div style={styles.searchBox}>
          <FiSearch size={16} color="#95a5a6" />
          <input
            style={styles.searchInput}
            placeholder="Search by name, code, city or region..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            aria-label="Search institutions"
          />
        </div>
        <label style={{ fontSize: 13, color: '#7f8c8d', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          Sort
          <select className="ga-input" value={sortBy} onChange={e => setSortBy(e.target.value)} style={{ padding: '7px 10px' }}>
            <option value="newest">Newest first</option>
            <option value="name">Name (A–Z)</option>
            <option value="staff">Most members</option>
            <option value="ending">Ending soonest</option>
          </select>
        </label>
      </div>

      <div style={{ overflowX: 'auto', borderRadius: 12 }}>
      <table style={styles.table}>
        <thead>
          <tr>
            <th style={styles.th}>Institution</th>
            <th style={styles.th}>Code</th>
            <th style={styles.th}>Location</th>
            <th style={styles.th}>Type</th>
            <th style={styles.th}>Geofence</th>
            <th style={styles.th}>Members</th>
            <th style={styles.th}>Admin Credentials</th>
            <th style={styles.th}>Subscription</th>
            <th style={styles.th}>Created</th>
            <th style={styles.th}>Actions</th>
          </tr>
        </thead>
        <tbody>
          {filtered.map(inst => {
            const subColor = SUBSCRIPTION_COLORS[inst.subscription_status] || SUBSCRIPTION_COLORS.cancelled;
            const remaining = remainingFor(inst);

            return (
              <tr key={inst.id}>
                <td style={styles.td}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {inst.has_logo && <InstitutionLogo institutionId={inst.id} size={28} style={{ borderRadius: 4 }} />}
                    <strong>{inst.name}</strong>
                  </div>
                  {(inst.city || inst.region) && (
                    <div style={{ color: '#95a5a6', fontSize: '12px', marginTop: '2px' }}>
                      <FiMapPin size={11} /> {[inst.city, inst.region].filter(Boolean).join(', ')}
                    </div>
                  )}
                </td>
                <td style={styles.td}>
                  <span style={styles.code}>{inst.institution_code || 'N/A'}</span>
                  {inst.institution_code && (
                    <button style={styles.copyBtn} title="Copy code" onClick={() => copyCode(inst.institution_code)}>
                      <FiCopy size={12} />
                    </button>
                  )}
                </td>
                <td style={styles.td}>
                  {inst.address || '-'}
                  {(inst.latitude && inst.longitude) && (
                    <div style={{ color: '#95a5a6', fontSize: '11px', marginTop: '2px' }}>
                      {Number(inst.latitude).toFixed(5)}, {Number(inst.longitude).toFixed(5)}
                    </div>
                  )}
                </td>
                <td style={styles.td}>
                  <select
                    aria-label={`Type of ${inst.name}`}
                    value={inst.institution_type === 'business' ? 'business' : 'school'}
                    disabled={typeSaving === inst.id}
                    onChange={(e) => changeType(inst, e.target.value)}
                    style={{ padding: '4px 6px', borderRadius: 6, border: '1px solid #e0e0e0', fontSize: 12, background: '#fff' }}
                  >
                    <option value="school">School</option>
                    <option value="business">Business</option>
                  </select>
                  <div style={{ color: '#95a5a6', fontSize: '11px', marginTop: '3px' }}>
                    {inst.institution_type === 'business' ? 'Leave on' : 'No leave'}
                  </div>
                </td>
                <td style={styles.td}>{inst.geofence_radius ? `${inst.geofence_radius}m` : '-'}</td>
                <td style={styles.td}>
                  <div><FiUsers size={12} /> {inst.staff_count} total</div>
                  <div style={{ color: '#95a5a6', fontSize: '11px', marginTop: '2px' }}>
                    {inst.active_staff_count} active · {inst.admin_count} admin(s)
                  </div>
                </td>
                <td style={styles.td}>{renderCredentialsCell(inst)}</td>
                <td style={styles.td}>
                  <span style={styles.badge(subColor.color, subColor.bg)}>
                    {(inst.subscription_status || 'none').replace('_', ' ')}
                  </span>
                  {remaining !== null && (
                    <div style={{ color: remaining <= 3 ? '#e74c3c' : remaining <= 7 ? '#f39c12' : '#95a5a6', fontWeight: remaining <= 7 ? 700 : 400, fontSize: '11px', marginTop: '4px' }}>
                      {remaining} day(s) left
                    </div>
                  )}
                  {currentEnd(inst) && (
                    <div style={{ color: '#95a5a6', fontSize: '11px', marginTop: '2px' }}>
                      Ends {formatDate(currentEnd(inst))}
                    </div>
                  )}
                  <div>
                    <button style={styles.extendBtn} onClick={() => openExtend(inst)} title="Add days to this institution's trial or plan">
                      <FiCalendar size={11} /> Extend
                    </button>
                  </div>
                </td>
                <td style={{ ...styles.td, whiteSpace: 'nowrap' }}>
                  {formatDate(inst.created_at)}
                  {inst.created_at && <div style={{ color: '#95a5a6', fontSize: '11px', marginTop: '2px' }}>{timeAgo(inst.created_at)}</div>}
                </td>
                <td style={styles.td}>
                  {Number(inst.super_admin_count) > 0 ? (
                    <span style={{ color: '#95a5a6', fontSize: '12px', display: 'inline-flex', alignItems: 'center', gap: '4px' }} title="Holds the super admin account">
                      <FiShield size={12} /> Protected
                    </span>
                  ) : (
                    <button style={styles.deleteRowBtn} onClick={() => openDelete(inst)}>
                      <FiTrash2 size={12} /> Delete
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
          {!loading && filtered.length === 0 && (
            <tr><td colSpan={10} style={styles.empty}>No institutions found</td></tr>
          )}
          {loading && (
            <tr><td colSpan={10} style={styles.empty}>Loading institutions...</td></tr>
          )}
        </tbody>
      </table>
      </div>

      {extendTarget && (
        <div style={styles.modalOverlay} onClick={() => !extending && setExtendTarget(null)}>
          <div style={styles.modal} onClick={e => e.stopPropagation()} role="dialog" aria-label="Extend trial">
            <h3 style={{ margin: '0 0 12px', fontSize: '18px', color: '#2c3e50' }}>
              {extendTarget.subscription_status === 'active' ? 'Extend plan' : 'Extend trial'}
            </h3>
            <p style={{ margin: '0 0 6px', color: '#555', fontSize: '14px' }}>
              <strong>{extendTarget.name}</strong>
              {extendTarget.institution_code && <> (<span style={styles.code}>{extendTarget.institution_code}</span>)</>}
            </p>
            <p style={{ margin: '0 0 16px', color: '#7f8c8d', fontSize: '13px' }}>
              {currentEnd(extendTarget)
                ? <>Currently ends {formatDate(currentEnd(extendTarget))}{remainingFor(extendTarget) !== null && <> ({remainingFor(extendTarget)} day(s) left)</>}.</>
                : <>No end date set yet.</>}
              {!['trialing', 'active'].includes(extendTarget.subscription_status) && <> Its access has ended; this restarts it as a trial.</>}
            </p>
            <label style={{ fontSize: '13px', color: '#555' }}>Days to add</label>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', margin: '8px 0 10px' }}>
              {EXTEND_PRESETS.map(d => (
                <button key={d} type="button" style={styles.presetBtn(String(d) === extendDays)} onClick={() => setExtendDays(String(d))}>
                  +{d} days
                </button>
              ))}
            </div>
            <input
              style={{ ...styles.confirmInput, fontFamily: 'inherit', margin: '0 0 8px' }}
              type="number"
              min={1}
              max={365}
              step={1}
              value={extendDays}
              onChange={e => setExtendDays(e.target.value)}
              aria-label="Days to add"
            />
            <p style={{ margin: '0 0 20px', fontSize: '13px', color: daysValid ? '#27ae60' : '#e74c3c' }}>
              {daysValid
                ? <>New end date: <strong>{formatDate(extendedEnd(extendTarget, daysValue))}</strong></>
                : 'Enter a whole number from 1 to 365'}
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
              <button onClick={() => setExtendTarget(null)} style={styles.cancelBtn} disabled={extending}>Cancel</button>
              <button
                onClick={handleExtend}
                style={{ ...styles.primaryBtn, opacity: daysValid && !extending ? 1 : 0.5 }}
                disabled={!daysValid || extending}
              >
                {extending ? 'Saving...' : (daysValid ? 'Add ' + daysValue + ' day(s)' : 'Add days')}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div style={styles.modalOverlay}>
          <div style={styles.modal}>
            <h3 style={{ margin: '0 0 12px', fontSize: '18px', color: '#2c3e50' }}>Delete Institution</h3>
            <p style={{ margin: '0 0 8px', color: '#555', fontSize: '14px' }}>
              Delete <strong>{deleteTarget.name}</strong>
              {deleteTarget.institution_code && <> (<span style={styles.code}>{deleteTarget.institution_code}</span>)</>}?
            </p>
            <p style={{ margin: '0 0 16px', color: '#e74c3c', fontSize: '13px' }}>
              This permanently removes its {deleteTarget.staff_count} member account(s), attendance records,
              leave requests and subscription. It cannot be undone.
            </p>
            <label style={{ fontSize: '13px', color: '#555' }}>
              Type <strong style={{ fontFamily: 'monospace' }}>{confirmValue(deleteTarget)}</strong> to confirm
            </label>
            <input
              style={styles.confirmInput}
              value={confirmText}
              onChange={e => setConfirmText(e.target.value)}
              autoFocus
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
              <button onClick={() => setDeleteTarget(null)} style={styles.cancelBtn} disabled={deleting}>Cancel</button>
              <button
                onClick={handleDelete}
                style={{ ...styles.deleteBtn, opacity: confirmText.trim() === confirmValue(deleteTarget) && !deleting ? 1 : 0.5 }}
                disabled={confirmText.trim() !== confirmValue(deleteTarget) || deleting}
              >
                {deleting ? 'Deleting...' : 'Delete Institution'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
