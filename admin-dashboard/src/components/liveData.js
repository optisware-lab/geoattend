import React, { useEffect, useRef, useState } from 'react';
import { FiWifiOff, FiRefreshCw } from 'react-icons/fi';
import { authSession } from '../services/api';
import { formatTime, timeAgo } from '../utils/format';

// Live pages (Dashboard, Live Attendance) fetch from the server every
// 30-60 s. Without internet that fails, so these helpers:
// - keep the last list that did load today on this device, to show at once
//   and while offline (only today's: yesterday's would read as today's)
// - say plainly when the page is offline and how old what it shows is.
// Saved where the login is kept: "Keep me logged in" -> localStorage,
// otherwise sessionStorage (gone when the browser closes). Log out clears it
// (authSession.clear removes every "live:" key).

export const LIVE_PREFIX = 'live:';

function storeKey(name) {
  let inst = 'x';
  try { inst = JSON.parse(localStorage.getItem('user'))?.institutionId || 'x'; } catch { /* ignore */ }
  return `${LIVE_PREFIX}${name}:${inst}`;
}

const store = () => (authSession.remembered() ? window.localStorage : window.sessionStorage);

/** Today's saved copy of a live page's data: { savedAt, data } or null. */
export function readToday(name) {
  try {
    const saved = JSON.parse(store().getItem(storeKey(name)));
    return saved && saved.day === new Date().toDateString() ? saved : null;
  } catch {
    return null;
  }
}

export function saveToday(name, data) {
  try {
    store().setItem(storeKey(name), JSON.stringify({ day: new Date().toDateString(), savedAt: Date.now(), data }));
  } catch {
    // Storage full or blocked: the page still works, just not offline
  }
}

/** Why a request failed: 'offline' (no internet) or 'server' (it answered with an error / is down). */
export function failureKind(reason) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'offline';
  return reason?.response ? 'server' : 'offline';
}

/** Runs `fn` the moment the browser gets its connection back. */
export function useOnReconnect(fn) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    const onOnline = () => ref.current();
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, []);
}

/** Re-renders every 30 s so "x min ago" stays true while nothing new arrives. */
function useTick(ms = 30000) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), ms);
    return () => clearInterval(id);
  }, [ms]);
}

/** The header line: green "Live" dot when current, grey "Offline" when not. */
export function LiveStatus({ updatedAt, problem, label }) {
  useTick();
  if (problem) {
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: '#b9770e', fontWeight: 600 }}>
        <span style={{ width: 8, height: 8, borderRadius: 4, background: '#b2bec3', display: 'inline-block' }} />
        {problem === 'offline' ? 'Offline' : 'Not updating'} · {updatedAt ? `last updated ${timeAgo(updatedAt)}` : 'nothing loaded yet'}
      </span>
    );
  }
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      <span className="ga-live-dot" /> {label} · {updatedAt ? `updated ${timeAgo(updatedAt)}` : '...'}
    </span>
  );
}

/** Banner above a live page while it cannot reach the server. */
export function OfflineBanner({ problem, updatedAt, onRetry, retrying }) {
  if (!problem) return null;
  const what = problem === 'offline' ? 'No internet connection.' : 'Can\'t reach the GeoAttend server right now.';
  const shown = updatedAt
    ? ` Showing what was loaded at ${formatTime(updatedAt)}: sign-ins since then are not shown yet.`
    : ' Nothing has loaded yet today.';
  return (
    <div
      role="status"
      style={{
        display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 14,
        padding: '12px 14px', borderRadius: 10, background: '#fef5e7', color: '#7e5109', fontSize: 14, lineHeight: 1.45,
      }}
    >
      <FiWifiOff size={18} style={{ flexShrink: 0 }} />
      <span style={{ flex: '1 1 240px' }}>
        <strong>{what}</strong>{shown} It updates by itself when the connection is back.
      </span>
      <button type="button" className="ga-btn ga-btn-sm" onClick={onRetry} disabled={retrying}>
        <FiRefreshCw size={12} className={retrying ? 'spin' : ''} /> Try again
      </button>
    </div>
  );
}
