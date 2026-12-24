import axios from 'axios';

// Staff web sign-in keeps its own session (separate from the admin dashboard's
// `token`/`user`), so logging in here never affects an admin session and vice versa.
const KEYS = { token: 'staffToken', user: 'staffUser', institution: 'staffInstitution', code: 'staffInstitutionCode', staffId: 'staffLastStaffId' };

// Public OAuth Web client ID (same one the mobile app uses); not a secret
export const GOOGLE_CLIENT_ID = process.env.REACT_APP_GOOGLE_CLIENT_ID
  || '183291183606-uv46j7v5qbdq1eaav9m50bu0t85b1e1l.apps.googleusercontent.com';

const API_BASE_URL = process.env.REACT_APP_API_URL
  || (window.location.hostname === 'localhost' ? 'http://localhost:5000/api' : 'https://geoattend-api-pc49.onrender.com/api');

const api = axios.create({
  baseURL: API_BASE_URL,
  // Generous: the free Render server can take ~50s to wake up
  timeout: 90000,
});

api.interceptors.request.use((config) => {
  const token = localStorage.getItem(KEYS.token);
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

// ---- Staying logged in ----
// When the server says the token ran out, swap it for a fresh one and repeat
// the request. Requests failing together share one renewal; a network problem
// never signs anyone out, only the server refusing the account does.
const PUBLIC_AUTH = ['/auth/login', '/auth/register', '/auth/google', '/auth/edupulse', '/auth/forgot-password', '/auth/forgot-staff-id'];
let refreshPromise = null;

/** Resolves to a fresh token, or null if the server ended the session. Rejects when offline. */
export function renewSession() {
  if (!refreshPromise) {
    refreshPromise = (async () => {
      if (!localStorage.getItem(KEYS.token)) return null;
      try {
        const { data } = await api.post('/auth/refresh-token', {}, { _isRefresh: true });
        localStorage.setItem(KEYS.token, data.token);
        return data.token;
      } catch (err) {
        if (err?.response?.status === 401) {
          [KEYS.token, KEYS.user, KEYS.institution].forEach((k) => localStorage.removeItem(k));
          return null;
        }
        throw err;
      }
    })().finally(() => { refreshPromise = null; });
  }
  return refreshPromise;
}

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const config = error.config;
    const url = config?.url || '';
    if (
      error.response?.status !== 401 || !config || config._retry || config._isRefresh ||
      url.includes('/refresh-token') || PUBLIC_AUTH.some((p) => url.includes(p))
    ) {
      return Promise.reject(error);
    }
    config._retry = true;
    let fresh;
    try {
      fresh = await renewSession();
    } catch (renewError) {
      // Offline or server waking up: keep the saved login and report the
      // connection problem, not "Token expired" (which would log staff out)
      return Promise.reject(renewError);
    }
    if (!fresh) return Promise.reject(error);
    config.headers = { ...(config.headers || {}), Authorization: `Bearer ${fresh}` };
    return api(config);
  }
);

function read(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}

export const session = {
  get: () => ({
    token: localStorage.getItem(KEYS.token),
    user: read(KEYS.user),
    institution: read(KEYS.institution),
  }),
  save: ({ token, user, institution }, institutionCode) => {
    localStorage.setItem(KEYS.token, token);
    localStorage.setItem(KEYS.user, JSON.stringify(user));
    localStorage.setItem(KEYS.institution, JSON.stringify(institution));
    // The server's code wins, so a renamed school code (INST-123456 -> RSS)
    // replaces the old one that was typed or saved
    const code = institution?.code || institutionCode;
    if (code) localStorage.setItem(KEYS.code, code);
    if (user?.staffId) localStorage.setItem(KEYS.staffId, user.staffId);
  },
  clear: () => {
    [KEYS.token, KEYS.user, KEYS.institution].forEach((k) => localStorage.removeItem(k));
  },
  lastInstitutionCode: () => localStorage.getItem(KEYS.code) || '',
  lastStaffId: () => localStorage.getItem(KEYS.staffId) || '',
};

export const staffLogin = (institutionCode, staffId, password) =>
  api.post('/auth/login', { institutionCode, staffId, password, deviceId: webDeviceId(), deviceModel: 'Web browser', osVersion: navigator.userAgent.slice(0, 100) });
const deviceFields = () => ({ deviceId: webDeviceId(), deviceModel: 'Web browser', osVersion: navigator.userAgent.slice(0, 100) });
/** Step 1 of Google login: signs in, or returns { needsProfile, existingAccount, profile }. */
export const googleAuth = (idToken, institutionCode) =>
  api.post('/auth/google', { idToken, institutionCode: institutionCode || undefined, ...deviceFields() });
/** Step 2 for first-time Google users: phone + institution (creates or completes the account). */
export const completeGoogleSignup = (data) => api.post('/auth/google/complete', { ...data, ...deviceFields() });
/** Sign-in from EduPulse with its one-time ticket. */
export const edupulseLogin = (ticket) => api.post('/auth/edupulse', { ticket, ...deviceFields() });
export const registerStaff = (data) => api.post('/auth/register', data);
export const sendResetCode = (institutionCode, staffId, email) =>
  api.post('/auth/forgot-password/send-code', { institutionCode, staffId, email });
export const forgotPassword = (institutionCode, staffId, email, code, newPassword) =>
  api.post('/auth/forgot-password', { institutionCode, staffId, email, code, newPassword });
export const forgotStaffId = (institutionCode, email) => api.post('/auth/forgot-staff-id', { institutionCode, email });
// Short time limits on the sign-in screen: on Wi-Fi with no internet the
// browser still thinks it's online, so give up quickly and save offline instead.
export const getTodayStatus = () => api.get('/attendance/today', { timeout: 20000 });
export const getWeeklyStats = () => api.get('/attendance/weekly-stats');
export const getMyAttendance = (params) => api.get('/attendance/my-attendance', { params });
export const getProfile = () => api.get('/auth/profile');
/** Work hours and working days set by the admin. */
export const getRules = () => api.get('/institutions/rules');
export const checkIn = (data) => api.post('/attendance/check-in', data, { timeout: 45000 });
export const checkOut = (data) => api.post('/attendance/check-out', data, { timeout: 30000 });
export const checkInFromImage = (formData) => api.post('/attendance/check-in-from-image', formData);
export const requestLeave = (data) => api.post('/leave', data);
export const getMyLeaves = () => api.get('/leave/my');
export const cancelLeave = (id) => api.put(`/leave/${encodeURIComponent(id)}/cancel`);

/** A stable per-browser id, so admins can tell devices apart in device logs. */
export function webDeviceId() {
  let id = localStorage.getItem('staffDeviceId');
  if (!id) {
    id = `web-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
    localStorage.setItem('staffDeviceId', id);
  }
  return id;
}

export function errorMessage(err, fallback) {
  if (err?.response?.status === 402 || err?.response?.data?.code === 'SUBSCRIPTION_REQUIRED') {
    return "Sign-in is paused for your school: the GeoAttend plan has ended. Please ask your admin to renew it.";
  }
  if ([502, 503, 504].includes(err?.response?.status)) return 'The server is restarting. Please try again in a minute.';
  if (err?.response?.data?.error) return err.response.data.error;
  if (err?.code === 'ECONNABORTED') return 'The server is taking too long (it may be waking up). Please try again.';
  if (!err?.response) return 'No connection to the server. Check your internet and try again.';
  return fallback;
}
