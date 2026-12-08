import React, { useState } from 'react';
import { toast } from 'react-toastify';
import { login, authSession } from '../services/api';
import { FiEye, FiEyeOff, FiHelpCircle, FiChevronDown, FiChevronUp } from 'react-icons/fi';
import './Login.css';

// The geofence: rings around a pin, with an amber pulse going out from it
function GeofenceMotif() {
  return (
    <svg className="ga-login-motif" viewBox="0 0 400 400" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <pattern id="ga-login-dots" width="16" height="16" patternUnits="userSpaceOnUse">
          <circle cx="2" cy="2" r="1" fill="rgba(255,255,255,0.07)" />
        </pattern>
      </defs>
      <rect width="400" height="400" fill="url(#ga-login-dots)" />
      {[48, 92, 136, 180].map((r) => <circle key={r} className="ga-login-ring" cx="200" cy="168" r={r} />)}
      <circle className="ga-login-pulse" cx="200" cy="168" r="180" />
      <circle className="ga-login-pulse is-late" cx="200" cy="168" r="180" />
    </svg>
  );
}

function PinMark({ size = 30 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 2.2c-4 0-7.2 3.1-7.2 7.1 0 5.3 7.2 12.5 7.2 12.5s7.2-7.2 7.2-12.5c0-4-3.2-7.1-7.2-7.1z" fill="#fff" />
      <circle cx="12" cy="9.4" r="2.9" fill="#f5b031" />
    </svg>
  );
}

export default function Login({ onLogin }) {
  const [institutionCode, setInstitutionCode] = useState(localStorage.getItem('institutionCode') || '');
  // Remembered from the last login on this computer, so it is filled in
  const [staffId, setStaffId] = useState(localStorage.getItem('adminLastId') || '');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  // On by default; untick on a shared computer
  const [remember, setRemember] = useState(() => {
    try { return localStorage.getItem('adminRemember') !== 'no'; } catch { return true; }
  });
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!staffId || !password) {
      toast.error('Enter your Admin ID and password');
      return;
    }

    setLoading(true);
    try {
      const codeTrim = institutionCode.trim().toUpperCase();
      // An Admin ID (e.g. RSSADMIN) is enough on its own; the school code is optional
      const { data } = await login(staffId.trim().toUpperCase(), password, codeTrim || undefined, remember);

      if (data.user.role !== 'admin' && data.user.role !== 'super_admin') {
        toast.error('Admin access required');
        setLoading(false);
        return;
      }

      authSession.start(data.token, data.user, remember);
      try { localStorage.setItem('adminRemember', remember ? 'yes' : 'no'); } catch { /* ignore */ }
      // Remember the school code and Admin ID the server returns (renamed ones
      // like INST-123456 -> RSS are swapped in), so next time they are filled in
      const resolvedCode = data.institution?.code || codeTrim;
      if (resolvedCode) localStorage.setItem('institutionCode', String(resolvedCode).toUpperCase());
      if (data.user.staffId) localStorage.setItem('adminLastId', data.user.staffId);

      onLogin(data.user);
      toast.success('Login successful');
    } catch (err) {
      console.error('Login error:', err);
      const msg = err.response?.data?.error || err.message || 'Network error - check console';
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="ga-login">
      <header className="ga-login-brand">
        <GeofenceMotif />
        <div className="ga-login-mark"><PinMark /></div>
        <div className="ga-login-name">GeoAttend</div>
        <div className="ga-login-tag">Geofenced staff attendance</div>
      </header>

      <main className="ga-login-sheet">
        <form className="ga-login-form" onSubmit={handleSubmit} noValidate>
          <h1 className="ga-login-title">Welcome back</h1>

          <div className="ga-login-field">
            <label className="ga-login-label" htmlFor="login-code">
              School code <span className="ga-login-optional">Optional</span>
            </label>
            <input
              id="login-code"
              className="ga-login-input is-code"
              type="text"
              name="organization"
              autoComplete="organization"
              autoCapitalize="characters"
              placeholder="RSS"
              value={institutionCode}
              onChange={(e) => setInstitutionCode(e.target.value.toUpperCase())}
            />
          </div>

          <div className="ga-login-field">
            <label className="ga-login-label" htmlFor="login-id">Admin ID</label>
            <input
              id="login-id"
              className="ga-login-input is-code"
              type="text"
              name="username"
              autoComplete="username"
              autoCapitalize="characters"
              placeholder="RSSADMIN"
              value={staffId}
              onChange={(e) => setStaffId(e.target.value.toUpperCase())}
            />
          </div>

          <div className="ga-login-field">
            <label className="ga-login-label" htmlFor="login-password">Password</label>
            <div className="ga-login-control">
              <input
                id="login-password"
                className="ga-login-input has-toggle"
                type={showPassword ? 'text' : 'password'}
                name="password"
                autoComplete="current-password"
                autoFocus={Boolean(staffId)}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <button
                type="button"
                className="ga-login-eye"
                onClick={() => setShowPassword(!showPassword)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <FiEyeOff size={19} /> : <FiEye size={19} />}
              </button>
            </div>
          </div>

          <label className="ga-login-remember">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            Keep me logged in for 30 days
          </label>

          <button className="ga-login-submit" disabled={loading} type="submit">
            {loading && <span className="ga-login-spinner" aria-hidden="true" />}
            {loading ? 'Logging in...' : 'Log in'}
          </button>

          <button
            type="button"
            className="ga-login-help-toggle"
            onClick={() => setShowHelp(!showHelp)}
            aria-expanded={showHelp}
            aria-controls="login-help"
          >
            <FiHelpCircle size={16} /> Need help? {showHelp ? <FiChevronUp size={16} /> : <FiChevronDown size={16} />}
          </button>
          {showHelp && (
            <ul className="ga-login-help" id="login-help">
              <li>Your Admin ID is your school's initials + ADMIN, e.g. <strong>RSSADMIN</strong>.</li>
              <li>On a shared computer, untick <strong>Keep me logged in</strong>.</li>
              <li>No admin account? Ask your GeoAttend super administrator.</li>
            </ul>
          )}
        </form>
      </main>
    </div>
  );
}
