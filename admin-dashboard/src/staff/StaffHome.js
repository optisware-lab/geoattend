import React, { useCallback, useEffect, useRef, useState } from 'react';
import { IoLocation, IoQrCode, IoCalendar, IoPerson, IoImageOutline } from 'react-icons/io5';
import {
  session, getTodayStatus, getWeeklyStats, getMyAttendance, getProfile, getRules,
  checkIn, checkOut, checkInFromImage, webDeviceId, errorMessage,
  requestLeave, getMyLeaves, cancelLeave,
} from './staffApi';
import { formatDate, formatDateLong, formatDateRange, formatDuration, relativeDay, toInputDate, daysInclusive } from '../utils/format';
import { decodeFrame, decodeImageFile, parseQrPayload } from './qr';
import SelfieCapture from './SelfieCapture';
import UpdateNotice from './UpdateNotice';
import InstitutionLogo from '../components/InstitutionLogo';
import {
  addToQueue, syncQueue, queueLength, pendingStatus, pendingRecord, isUnreachable, browserOnline,
  saveTodayStatus, readTodayStatus, saveRules, readRules, saveStats, readStats, clearCachedStatus,
} from './offlineQueue';

// Same palette as the mobile app (mobile-app/src/services/theme.js)
const C = {
  bg: '#f0f2f5', card: '#fff', text: '#2c3e50', textSecondary: '#7f8c8d', textMuted: '#95a5a6',
  primary: '#1a5276', green: '#27ae60', red: '#e74c3c', blue: '#3498db', orange: '#f39c12', border: '#e0e0e0',
};
const FONT = 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
const TAB_BAR_HEIGHT = 64;

const st = {
  page: { minHeight: '100vh', background: C.bg, fontFamily: FONT, color: C.text, paddingBottom: `calc(${TAB_BAR_HEIGHT + 16}px + env(safe-area-inset-bottom))` },
  scroll: { maxWidth: 520, margin: '0 auto', padding: '20px 20px 0' },
  header: { marginBottom: 24, paddingTop: 20 },
  greeting: { fontSize: 16, color: C.textSecondary },
  name: { fontSize: 28, fontWeight: 700, marginTop: 2 },
  date: { fontSize: 13, color: C.textMuted, marginTop: 4 },
  title: { fontSize: 24, fontWeight: 700, margin: 0 },
  subtitle: { fontSize: 14, color: C.textSecondary, marginTop: 4 },
  card: (accent) => ({
    background: C.card, borderRadius: 12, padding: 18, marginBottom: 12,
    borderLeft: accent ? `4px solid ${accent}` : 'none', boxShadow: '0 2px 8px rgba(0,0,0,0.05)',
  }),
  cardLabel: { fontSize: 11, fontWeight: 700, color: C.textMuted, letterSpacing: 0.5, marginBottom: 6 },
  cardValue: { fontSize: 18, fontWeight: 700 },
  cardDetail: { fontSize: 13, color: C.textSecondary, marginTop: 4 },
  statBox: (bg) => ({ flex: 1, borderRadius: 10, padding: '12px 4px', textAlign: 'center', background: bg }),
  statNumber: { fontSize: 22, fontWeight: 700 },
  statLabel: { fontSize: 10, fontWeight: 600, color: C.textSecondary, marginTop: 2 },
  actionBtn: (bg, disabled) => ({
    width: '100%', padding: '20px 12px', borderRadius: 16, border: 'none', background: bg, color: '#fff',
    cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.5 : 1, boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
    fontFamily: FONT,
  }),
  actionText: { fontSize: 20, fontWeight: 700, display: 'block' },
  actionSub: { fontSize: 13, color: 'rgba(255,255,255,0.85)', marginTop: 4, display: 'block' },
  outlineBtn: {
    width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
    padding: '13px 20px', borderRadius: 10, border: `2px solid ${C.primary}`, background: '#fff',
    color: C.primary, fontSize: 15, fontWeight: 700, cursor: 'pointer', fontFamily: FONT,
  },
  textLink: { background: 'none', border: 'none', color: C.primary, fontSize: 13, fontWeight: 600, cursor: 'pointer', padding: '8px 0 0', fontFamily: FONT },
  banner: (type) => ({
    marginBottom: 12, padding: '12px 14px', borderRadius: 10, fontSize: 14, lineHeight: 1.45,
    background: type === 'error' ? '#fdedec' : type === 'success' ? '#eafaf1' : '#ebf5fb',
    color: type === 'error' ? '#c0392b' : type === 'success' ? '#1e8449' : C.primary,
  }),
  tabBar: {
    position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 20, background: '#fff', borderTop: `1px solid ${C.border}`,
    display: 'flex', paddingTop: 8, paddingBottom: 'calc(8px + env(safe-area-inset-bottom))', boxShadow: '0 -2px 10px rgba(0,0,0,0.06)',
  },
  tab: (active) => ({
    flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3, background: 'none', border: 'none',
    cursor: 'pointer', color: active ? C.primary : C.textMuted, fontSize: 11, fontWeight: 600, fontFamily: FONT, padding: 0,
  }),
};

function formatTime(value) {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function distanceMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

const UA = typeof navigator !== 'undefined' ? navigator.userAgent : '';
const IS_IOS_UA = /iphone|ipad|ipod/i.test(UA) || (/Macintosh/.test(UA) && navigator.maxTouchPoints > 1);
const IS_ANDROID = /Android/i.test(UA);
// Links opened from Facebook, Instagram, TikTok etc. run inside that app's own
// browser ("wv" = Android WebView), which usually can't share location at all.
const IN_APP_BROWSER = /FBAN|FBAV|FB_IAB|Instagram|Line\/|Twitter|Snapchat|TikTok|musical_ly|WhatsApp|; wv\)/i.test(UA);

/** The Android browser this page is open in, for naming the right settings. */
function androidBrowser() {
  if (/SamsungBrowser/i.test(UA)) return 'Samsung Internet';
  if (/OPR\/|Opera|OPX\//i.test(UA)) return 'Opera';
  if (/PHX\/|Phoenix/i.test(UA)) return 'Phoenix';
  if (/UCBrowser/i.test(UA)) return 'UC Browser';
  if (/MiuiBrowser|XiaoMi/i.test(UA)) return 'Mi Browser';
  if (/HeyTapBrowser|OppoBrowser/i.test(UA)) return 'the phone\'s browser';
  if (/EdgA\//i.test(UA)) return 'Edge';
  if (/Firefox/i.test(UA)) return 'Firefox';
  if (/Chrome\//i.test(UA)) return 'Chrome';
  return 'your browser';
}

/**
 * The iPhone browser this page is open in. On iPhone every browser needs its
 * own location permission (Location Services lists Safari Websites, Chrome,
 * Firefox... separately), so Safari's steps do nothing in Chrome.
 */
function iosBrowser() {
  if (/CriOS\//.test(UA)) return 'Chrome';
  if (/FxiOS\//.test(UA)) return 'Firefox';
  if (/EdgiOS\//.test(UA)) return 'Edge';
  if (/OPiOS\/|OPT\//.test(UA)) return 'Opera';
  if (/GSA\//.test(UA)) return 'Google';
  if (/DuckDuckGo/i.test(UA)) return 'DuckDuckGo';
  return 'Safari';
}

/**
 * Opens this page in Safari from another iPhone browser or an in-app browser
 * (x-safari-https: works on iOS 17+). The link is copied first, so on older
 * iPhones it can be pasted into Safari instead.
 */
function openInSafari() {
  const { host, pathname, search, href } = window.location;
  try { navigator.clipboard?.writeText(href); } catch { /* ignore */ }
  window.location.href = `x-safari-https://${host}${pathname}${search}`;
}

/** iPhone: what is blocking location, by browser, most likely cause first. */
function iosBlockedHelp() {
  if (IN_APP_BROWSER) {
    return {
      text: 'This page is open inside another app (like Facebook or Instagram), which can\'t share your location. '
        + 'Tap "Open in Safari" below and sign in there.',
      offer: 'safari',
    };
  }
  const browser = iosBrowser();
  if (browser !== 'Safari') {
    return {
      text: `Your iPhone's location is on, but it is not shared with ${browser}. To fix it:\n`
        + `1. Settings > Privacy & Security > Location Services > ${browser} > "While Using the App".\n`
        + '2. Come back here, tap "Reload and try again", and tap Allow when asked.\n\n'
        + 'Or tap "Open in Safari" below and sign in there.',
      offer: 'safari',
    };
  }
  const homeScreenApp = window.navigator.standalone === true;
  return {
    text: 'Your iPhone\'s location is on, but it is not shared with this site. Check these in order:\n'
      + '1. Settings > Privacy & Security > Location Services > Safari Websites > "While Using the App" (not "Never").\n'
      + '2. Settings > Apps > Safari > Location (under "Settings for Websites") > "Ask" or "Allow" (not "Deny"). On older iPhones: Settings > Safari > Location.\n'
      + (homeScreenApp
        ? '3. Close this app fully (swipe it up in the app switcher), open it again and tap Allow.'
        : '3. In Safari tap "aA" (left of the web address) > Website Settings > Location > Allow.\n'
          + '4. Come back here, tap "Reload and try again", and tap Allow when asked.')
      + '\n\nStill blocked? Settings > Screen Time > Content & Privacy Restrictions > Location Services must be set to "Allow Changes".',
    offer: null,
  };
}

/** Opens this same page in Chrome from any Android browser or in-app browser. */
function openInChrome() {
  const { host, pathname, search, href } = window.location;
  window.location.href = `intent://${host}${pathname}${search}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(href)};end`;
}

async function sitePermissionState() {
  try {
    return (await navigator.permissions.query({ name: 'geolocation' })).state;
  } catch {
    return null;
  }
}

/**
 * Says exactly what is blocking location on this phone, since "location is
 * on" in the phone's quick settings does not mean the browser may use it.
 */
async function blockedHelp() {
  if (IS_IOS_UA) return iosBlockedHelp();
  if (!IS_ANDROID) {
    return {
      text: 'Location is blocked for this site. Click the icon left of the web address, allow Location, then tap "Reload and try again".',
      offer: null,
    };
  }

  const browser = androidBrowser();
  if (IN_APP_BROWSER) {
    return {
      text: 'This page is open inside another app (like Facebook or WhatsApp), and that app does not share your location. '
        + 'Tap "Open in Chrome" below and sign in there.',
      offer: 'chrome',
    };
  }
  if (!['Chrome', 'Samsung Internet', 'Edge', 'Firefox'].includes(browser)) {
    return {
      text: `${browser === 'your browser' ? 'This browser' : browser} is not sharing your location with this site. `
        + 'Tap "Open in Chrome" below and sign in there.\n'
        + `If you want to stay in ${browser}: phone Settings > Apps > ${browser} > Permissions > Location > "Allow only while using the app", then tap "Reload and try again".`,
      offer: 'chrome',
    };
  }

  const appSteps = `Phone Settings > Apps > ${browser} > Permissions > Location > "Allow only while using the app", and turn on "Use precise location".`;
  const siteSteps = browser === 'Samsung Internet'
    ? 'In Samsung Internet tap ☰ (menu) > Settings > Sites and downloads > Site permissions > Location, and remove this site from the blocked list.'
    : `In ${browser} tap the icon left of the web address > Permissions (or "Site settings") > Location > Allow. Choose Allow even if it already says "Ask": ${browser} stops asking a site by itself after its question has been closed a few times.`;
  const state = await sitePermissionState();
  if (state === 'prompt') {
    // The question was closed without an answer: asking again (on a tap) works
    return {
      text: `Location was not allowed. Tap "Refresh location" below and choose Allow.\n\nNo question appears? ${appSteps}`,
      offer: null,
      ask: true,
    };
  }
  const siteBlocked = state === 'denied';
  return {
    text: siteBlocked
      ? `Your phone's location is on, but ${browser} has blocked it for this site. To fix it:\n1. ${siteSteps}\n2. Tap "Reload and try again" and choose Allow.\n\nStill blocked? ${appSteps}`
      : `Your phone's location is on, but Android is not letting ${browser} use it. To fix it:\n1. ${appSteps}\n2. Come back here and tap "Reload and try again".\n\nStill blocked? ${siteSteps}`,
    offer: browser !== 'Chrome' ? 'chrome' : null,
  };
}

function requestPosition(options) {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ latitude: pos.coords.latitude, longitude: pos.coords.longitude, accuracy: pos.coords.accuracy }),
      reject,
      options
    );
  });
}

async function getLocation() {
  if (!navigator.geolocation) throw new Error('This browser cannot share your location.');
  try {
    return await requestPosition({ enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
  } catch (first) {
    let err = first;
    // GPS can time out indoors or be unavailable while normal (network)
    // location works, so try that once. Never ask again after a refusal:
    // each extra question the person closes counts towards the browser
    // blocking this site for days.
    if (first.code !== 1) {
      try {
        return await requestPosition({ enableHighAccuracy: false, timeout: 15000, maximumAge: 120000 });
      } catch (second) {
        err = second;
      }
    }
    const denied = err.code === 1;
    const help = denied ? await blockedHelp() : null;
    const e = new Error(help ? help.text : 'Could not get your location. Make sure Location is on, move near a window or outside, then tap "Refresh location".');
    e.denied = denied && !help?.ask; // "ask" keeps the Refresh button, which asks again
    e.offer = help?.offer || null; // 'chrome' | 'safari': show an "Open in ..." button
    throw e;
  }
}

/** Today's record from the server/last save, updated with times saved offline. */
function withQueued(base, queued) {
  if (!queued) return base || null;
  return {
    ...(base || {}),
    check_in_time: base?.check_in_time || queued.check_in_time,
    check_out_time: queued.check_out_time || base?.check_out_time || null,
    is_late: base?.is_late ?? null,
  };
}

const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
const isStandalone = window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone;

function greetingFor(date) {
  const h = date.getHours();
  if (h < 12) return 'Good Morning';
  if (h < 17) return 'Good Afternoon';
  return 'Good Evening';
}

// ---------- Sign-In tab ----------

function clockToday(hhmmss, base) {
  if (!hhmmss) return null;
  const [h, m] = String(hhmmss).split(':').map(Number);
  if (Number.isNaN(h)) return null;
  const d = new Date(base);
  d.setHours(h, m || 0, 0, 0);
  return d;
}

function CheckInTab({ user, institution, status, statusError, onRetryStatus, record, stats, rules, now, location, locationError, locationDenied, locationAsk, onRefreshLocation, onCheckIn, onCheckOut, busy, message, offline, pending, onSyncNow }) {
  const [confirmOut, setConfirmOut] = useState(false);
  const radius = institution?.geofenceRadius || 200;
  const distance = location && institution?.latitude != null
    ? distanceMeters(location.latitude, location.longitude, Number(institution.latitude), Number(institution.longitude))
    : null;
  const isWithin = distance != null && distance <= radius;
  const outside = distance != null && !isWithin;

  const workStart = clockToday(rules?.work_start_time, now);
  const workEnd = clockToday(rules?.work_end_time, now);
  const checkedInAt = record?.check_in_time ? new Date(record.check_in_time) : null;
  const checkedOutAt = record?.check_out_time ? new Date(record.check_out_time) : null;
  const workedMs = checkedInAt ? (checkedOutAt || now) - checkedInAt : 0;
  const earlyOut = status === 'checked_in' && workEnd && now < workEnd;

  // The sign-out button asks once more, so a stray tap never ends the day
  useEffect(() => {
    if (!confirmOut) return undefined;
    const id = setTimeout(() => setConfirmOut(false), 5000);
    return () => clearTimeout(id);
  }, [confirmOut]);

  const handleCheckOut = () => {
    if (!confirmOut) { setConfirmOut(true); return; }
    setConfirmOut(false);
    onCheckOut();
  };

  let checkInHint = 'Tap to sign in with GPS';
  // The phone's location is usually on: it is the browser that needs allowing
  if (locationDenied) checkInHint = 'Allow location for this site to sign in (see below)';
  else if (locationError) checkInHint = 'Can\'t find your location yet. Tap to try again';
  else if (locationAsk) checkInHint = 'Tap to share your location and sign in';
  else if (distance == null) checkInHint = 'Finding your location...';
  else if (outside) checkInHint = `You are ${distance - radius}m too far. It unlocks when you arrive.`;

  return (
    <div style={st.scroll}>
      <div style={{ ...st.header, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <div style={{ minWidth: 0 }}>
          <div style={st.greeting}>{greetingFor(now)},</div>
          <div style={st.name}>{user?.firstName || 'Staff'}</div>
          <div style={st.date}>{formatDateLong(now)}</div>
        </div>
        <InstitutionLogo institutionId={user?.institutionId} size={64} alt={institution?.name ? `${institution.name} logo` : 'School logo'} style={{ borderRadius: 12 }} />
      </div>

      {message && <div style={st.banner(message.type)}>{message.text}</div>}

      {(offline || pending > 0) && (
        <button type="button" onClick={onSyncNow} style={{ ...st.banner('info'), display: 'block', width: '100%', textAlign: 'left', border: 'none', cursor: 'pointer', fontFamily: FONT, background: '#fef5e7', color: '#9a6400' }}>
          <strong>{offline ? 'No internet connection' : 'Waiting to send'}</strong>
          <span style={{ display: 'block', marginTop: 2 }}>
            {pending > 0
              ? `${pending} sign-in/out saved on this phone. It is sent automatically when you're back online.`
              : 'You can still sign in and out. It is saved on this phone and sent when you are back online.'}
          </span>
          {pending > 0 && <span style={{ display: 'block', marginTop: 4, fontSize: 12, textDecoration: 'underline' }}>Tap to send now</span>}
        </button>
      )}

      <div style={{ marginBottom: 16 }}>
        {!status ? (
          // Not known yet: never guess Sign In, tapping it when already signed in fails
          <button type="button" style={st.actionBtn(C.textMuted, !statusError)} disabled={!statusError} onClick={onRetryStatus}>
            <span style={st.actionText}>{statusError ? 'Couldn\'t load your status' : 'Checking your status...'}</span>
            <span style={st.actionSub}>{statusError ? 'Tap to try again' : 'One moment'}</span>
          </button>
        ) : status === 'checked_in' ? (
          <button type="button" style={st.actionBtn(confirmOut ? '#922b21' : C.red, !!busy)} disabled={!!busy} onClick={handleCheckOut}>
            <span style={st.actionText}>{busy === 'checkout' ? 'Signing out...' : confirmOut ? 'Tap again to sign out' : 'Sign Out'}</span>
            <span style={st.actionSub}>
              {confirmOut
                ? (earlyOut ? `Work ends at ${formatTime(workEnd)}. Leaving early?` : 'This ends your day')
                : `At work for ${formatDuration(workedMs)}`}
            </span>
          </button>
        ) : status === 'checked_out' ? (
          <button type="button" style={st.actionBtn(C.textMuted, true)} disabled>
            <span style={st.actionText}>Done for Today</span>
            <span style={st.actionSub}>You worked {formatDuration(workedMs)}. See you tomorrow!</span>
          </button>
        ) : (
          <button type="button" style={st.actionBtn(C.green, !!busy || outside)} disabled={!!busy || outside} onClick={onCheckIn}>
            <span style={st.actionText}>{busy === 'checkin' ? 'Signing in...' : 'Sign In'}</span>
            <span style={st.actionSub}>{checkInHint}</span>
          </button>
        )}
      </div>

      <div style={st.card(distance == null ? C.textMuted : isWithin ? C.green : C.red)}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={st.cardLabel}>LOCATION</div>
          {!locationError && distance != null && (
            <span style={{ fontSize: 11, color: C.textMuted, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span style={{ width: 7, height: 7, borderRadius: 4, background: C.green, display: 'inline-block' }} /> Live
            </span>
          )}
        </div>
        {locationError ? (
          <div style={{ ...st.cardDetail, color: '#c0392b', whiteSpace: 'pre-line' }}>{locationError}</div>
        ) : locationAsk && distance == null ? (
          // Ask only when the person taps: a question that pops up by itself
          // tends to get closed, and browsers block a site after a few of those
          <>
            <div style={st.cardDetail}>To sign in, this page needs your location. Tap below, then choose <strong>Allow</strong>.</div>
            <button type="button" style={{ ...st.outlineBtn, marginTop: 10 }} onClick={onRefreshLocation}>
              <IoLocation size={18} /> Allow location
            </button>
          </>
        ) : distance == null ? (
          <div style={st.cardDetail}>Getting your location...</div>
        ) : (
          <>
            <div style={{ ...st.cardValue, color: isWithin ? C.green : C.red }}>{isWithin ? 'You are at work' : 'Not at work yet'}</div>
            <div style={st.cardDetail}>
              {distance}m from {institution?.name || 'institution'} (allowed: {radius}m)
              {location?.accuracy ? ` · GPS ±${Math.round(location.accuracy)}m` : ''}
            </div>
            {outside && (
              <div className="ga-progress" style={{ marginTop: 10 }}>
                <div style={{ width: `${Math.max(4, Math.min(100, (radius / distance) * 100))}%`, background: C.orange }} />
              </div>
            )}
          </>
        )}
        {locationDenied ? (
          // Browsers remember a refusal until the page reloads, so a plain retry can't succeed
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 10 }}>
            {locationDenied === 'chrome' && (
              <button type="button" style={{ ...st.outlineBtn, width: 'auto', flex: 1, padding: '10px 14px', fontSize: 14 }} onClick={openInChrome}>Open in Chrome</button>
            )}
            {locationDenied === 'safari' && (
              <button type="button" style={{ ...st.outlineBtn, width: 'auto', flex: 1, padding: '10px 14px', fontSize: 14 }} onClick={openInSafari}>Open in Safari</button>
            )}
            <button type="button" style={{ ...st.outlineBtn, width: 'auto', flex: 1, padding: '10px 14px', fontSize: 14 }} onClick={() => window.location.reload()}>Reload and try again</button>
            {locationDenied === 'safari' && (
              <div style={{ flexBasis: '100%', fontSize: 12, color: C.textMuted }}>
                Safari didn't open? The link is copied: open Safari, paste it in the address bar and go.
              </div>
            )}
          </div>
        ) : !(locationAsk && distance == null) && (
          <button type="button" style={st.textLink} onClick={onRefreshLocation}>Refresh location</button>
        )}
      </div>

      <div style={st.card(C.blue)}>
        <div style={st.cardLabel}>TODAY</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={st.cardValue}>
            {status === 'checked_in' ? 'Signed In' : status === 'checked_out' ? 'Signed Out' : status ? 'Not Signed In' : statusError ? 'Not loaded' : 'Loading...'}
          </span>
          {checkedInAt && (
            <span style={{ fontSize: 11, fontWeight: 700, padding: '3px 9px', borderRadius: 999, background: record?.is_late ? '#fef5e7' : '#e8f6ee', color: record?.is_late ? '#b9770e' : '#1e8449' }}>
              {record?.is_late ? 'LATE' : 'ON TIME'}
            </span>
          )}
        </div>
        {checkedInAt && (
          <div style={st.cardDetail}>
            In {formatTime(checkedInAt)}{checkedOutAt ? ` · Out ${formatTime(checkedOutAt)}` : ''} · {formatDuration(workedMs)}
          </div>
        )}
        {workStart && workEnd && (
          <div style={{ ...st.cardDetail, color: C.textMuted }}>
            Work hours {formatTime(workStart)} – {formatTime(workEnd)}
            {status === 'not_checked_in' && now > workStart ? ' · already started' : ''}
          </div>
        )}
      </div>

      {institution?.name && (
        <div style={st.card(C.primary)}>
          <div style={st.cardLabel}>INSTITUTION</div>
          <div style={st.cardValue}>{institution.name}</div>
          {(institution.address || institution.city) && (
            <div style={st.cardDetail}>{[institution.address, institution.city, institution.region].filter(Boolean).join(', ')}</div>
          )}
        </div>
      )}

      {stats && (
        <div style={st.card()}>
          <div style={{ ...st.cardLabel, marginBottom: 12 }}>THIS MONTH</div>
          <div style={{ display: 'flex', gap: 8 }}>
            <div style={st.statBox('#eafaf1')}><div style={{ ...st.statNumber, color: C.green }}>{stats.present}</div><div style={st.statLabel}>Present</div></div>
            <div style={st.statBox('#fef9e7')}><div style={{ ...st.statNumber, color: C.orange }}>{stats.late}</div><div style={st.statLabel}>Late</div></div>
            <div style={st.statBox('#fdedec')}><div style={{ ...st.statNumber, color: C.red }}>{stats.absent}</div><div style={st.statLabel}>Absent</div></div>
            <div style={st.statBox('#ebf5fb')}><div style={{ ...st.statNumber, color: C.blue }}>{stats.avgHours || 0}h</div><div style={st.statLabel}>Avg Hours</div></div>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------- QR Scan tab ----------

function CameraScanner({ active, onResult }) {
  const videoRef = useRef(null);
  const resultRef = useRef(onResult);
  const [error, setError] = useState('');
  resultRef.current = onResult;

  useEffect(() => {
    if (!active) return undefined;
    let stream = null;
    let frame = 0;
    let lastScan = 0;
    let done = false;
    setError('');

    const scan = (time) => {
      if (done) return;
      const video = videoRef.current;
      if (video && video.readyState >= 2 && time - lastScan > 150) {
        lastScan = time;
        const text = decodeFrame(video);
        if (text) {
          done = true;
          resultRef.current(text);
          return;
        }
      }
      frame = requestAnimationFrame(scan);
    };

    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
        if (done) { stream.getTracks().forEach((t) => t.stop()); return; }
        const video = videoRef.current;
        video.srcObject = stream;
        await video.play();
        frame = requestAnimationFrame(scan);
      } catch (err) {
        setError(err?.name === 'NotAllowedError'
          ? 'Camera access is blocked. Allow the camera for this site, or upload a photo of the QR code below.'
          : 'Could not open the camera. Upload a photo of the QR code below instead.');
      }
    })();

    return () => {
      done = true;
      cancelAnimationFrame(frame);
      if (stream) stream.getTracks().forEach((t) => t.stop());
    };
  }, [active]);

  return (
    <div style={{ position: 'relative', borderRadius: 16, overflow: 'hidden', background: '#000', aspectRatio: '3 / 4', maxHeight: '52vh', width: '100%' }}>
      <video ref={videoRef} playsInline muted style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
      <div style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.3)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ width: '62%', aspectRatio: '1 / 1', border: '3px solid #fff', borderRadius: 16 }} />
      </div>
      {error && (
        <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20, background: 'rgba(0,0,0,0.75)', color: '#fff', textAlign: 'center', fontSize: 14, lineHeight: 1.5 }}>
          {error}
        </div>
      )}
    </div>
  );
}

function QrTab({ active, onQrText, onPhoto, busy, message }) {
  const fileRef = useRef(null);
  const [paused, setPaused] = useState(false);

  const handleResult = useCallback(async (text) => {
    setPaused(true);
    await onQrText(text);
    // Give time to read the result before scanning again
    setTimeout(() => setPaused(false), 3000);
  }, [onQrText]);

  const handleFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) await onPhoto(file);
  };

  return (
    <div style={st.scroll}>
      <div style={{ padding: '10px 0 16px' }}>
        <h1 style={st.title}>QR Code Sign-In</h1>
        <div style={st.subtitle}>Scan the institution QR code or your staff ID card</div>
      </div>

      {message && <div style={st.banner(message.type)}>{message.text}</div>}

      <div style={{ position: 'relative' }}>
        <CameraScanner active={active && !paused && !busy} onResult={handleResult} />
        {busy === 'qr' && (
          <div style={{ position: 'absolute', inset: 0, borderRadius: 16, background: 'rgba(0,0,0,0.6)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 16, fontWeight: 600 }}>
            Signing in...
          </div>
        )}
      </div>

      <div style={{ marginTop: 12 }}>
        <button type="button" style={{ ...st.outlineBtn, opacity: busy ? 0.6 : 1 }} disabled={!!busy} onClick={() => fileRef.current?.click()}>
          <IoImageOutline size={20} /> Upload QR Code Image
        </button>
        <input ref={fileRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={handleFile} />
      </div>
      <p style={{ fontSize: 13, color: C.textSecondary, textAlign: 'center', lineHeight: 1.5, marginTop: 12 }}>
        Point your camera at the QR code posted at the entrance or on your staff ID card, or upload a photo of it.
        GPS must be enabled — sign-in is rejected outside your institution's geofence.
      </p>
    </div>
  );
}

// ---------- History tab ----------

function HistoryTab({ active }) {
  const [records, setRecords] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async (pageNum) => {
    setLoading(true);
    setError('');
    try {
      const { data } = await getMyAttendance({ page: pageNum, limit: 20 });
      setRecords((prev) => (pageNum === 1 ? data.records || [] : [...prev, ...(data.records || [])]));
      setTotal(data.total || 0);
      setPage(pageNum);
    } catch (err) {
      setError(errorMessage(err, 'Could not load your history.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { if (active) load(1); }, [active, load]);

  return (
    <div style={st.scroll}>
      <div style={{ padding: '10px 0 16px' }}>
        <h1 style={st.title}>Attendance History</h1>
        <div style={st.subtitle}>{total} days recorded</div>
      </div>
      {error && <div style={st.banner('error')}>{error}</div>}
      {records.map((r) => {
        const date = new Date(r.date);
        const worked = r.check_in_time && r.check_out_time
          ? formatDuration(new Date(r.check_out_time) - new Date(r.check_in_time))
          : null;
        const rel = relativeDay(r.date);
        return (
          <div key={r.id} style={{ ...st.card(), display: 'flex', gap: 14, alignItems: 'center', padding: 14 }}>
            <div style={{ width: 56, flexShrink: 0, textAlign: 'center', background: C.primary, color: '#fff', borderRadius: 10, padding: '8px 0' }}>
              <div style={{ fontSize: 11, fontWeight: 600, opacity: 0.85 }}>{date.toLocaleDateString('en-GH', { weekday: 'short' })}</div>
              <div style={{ fontSize: 22, fontWeight: 700, lineHeight: 1.1 }}>{date.getDate()}</div>
              <div style={{ fontSize: 11, opacity: 0.85 }}>{date.toLocaleDateString('en-GH', { month: 'short' })}</div>
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <span style={{ fontWeight: 700 }}>In {formatTime(r.check_in_time) || '-'}</span>
                <span style={{ color: C.textMuted }}>→</span>
                <span style={{ fontWeight: 700 }}>Out {formatTime(r.check_out_time) || '-'}</span>
                {r.is_late && <span style={{ background: '#fdedec', color: C.red, fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 8 }}>LATE</span>}
              </div>
              <div style={{ ...st.cardDetail, marginTop: 4 }}>
                {rel ? `${rel} · ` : ''}{formatDate(r.date)}{worked ? ` · ${worked}` : ''}
              </div>
              <div style={{ fontSize: 11, color: C.textMuted, marginTop: 2 }}>
                {(r.check_in_method || 'gps').replace('_', ' ').toUpperCase()}
              </div>
            </div>
          </div>
        );
      })}
      {!loading && records.length === 0 && !error && (
        <p style={{ textAlign: 'center', color: C.textMuted, marginTop: 40 }}>No attendance records found</p>
      )}
      {records.length < total && (
        <button type="button" style={{ ...st.outlineBtn, marginBottom: 12 }} disabled={loading} onClick={() => load(page + 1)}>
          {loading ? 'Loading...' : 'Load more'}
        </button>
      )}
      {loading && records.length === 0 && <p style={{ textAlign: 'center', color: C.textMuted }}>Loading...</p>}
    </div>
  );
}

// ---------- Profile tab ----------

const LEAVE_TYPES = ['personal', 'sick', 'vacation', 'maternity', 'paternity', 'bereavement'];
const LEAVE_STATUS_COLOR = { pending: C.orange, approved: C.green, rejected: C.red, cancelled: C.textMuted };
const capitalize = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '');
const fieldStyle = {
  width: '100%', boxSizing: 'border-box', padding: '11px 12px', borderRadius: 10, border: `1px solid ${C.border}`,
  fontSize: 15, fontFamily: FONT, color: C.text, background: '#fff',
};

/** Request leave and see past requests (same as the mobile app's Request Leave screen). */
function LeaveCard({ active }) {
  const today = toInputDate(new Date());
  const [leaveType, setLeaveType] = useState('sick');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [reason, setReason] = useState('');
  const [leaves, setLeaves] = useState([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  const load = useCallback(() => {
    getMyLeaves().then(({ data }) => setLeaves(Array.isArray(data) ? data : [])).catch(() => {});
  }, []);
  useEffect(() => { if (active) load(); }, [active, load]);

  const submit = async (e) => {
    e.preventDefault();
    setMessage(null);
    if (!startDate || !endDate) { setMessage({ type: 'error', text: 'Please pick a start and end date.' }); return; }
    if (startDate > endDate) { setMessage({ type: 'error', text: 'The start date must be before the end date.' }); return; }
    setBusy(true);
    try {
      await requestLeave({ leaveType, startDate, endDate, reason: reason.trim() || undefined });
      setMessage({ type: 'success', text: 'Leave request sent. Your admin has been notified.' });
      setStartDate(''); setEndDate(''); setReason('');
      load();
    } catch (err) {
      setMessage({ type: 'error', text: errorMessage(err, 'Could not send your leave request. Please try again.') });
    } finally {
      setBusy(false);
    }
  };

  const cancel = async (id) => {
    if (!window.confirm('Cancel this leave request?')) return;
    try {
      await cancelLeave(id);
      load();
    } catch (err) {
      setMessage({ type: 'error', text: errorMessage(err, 'Could not cancel the request.') });
    }
  };

  const days = startDate && endDate && startDate <= endDate ? daysInclusive(startDate, endDate) : 0;

  return (
    <div style={st.card(C.green)}>
      <div style={st.cardLabel}>REQUEST LEAVE</div>
      {message && <div style={st.banner(message.type)}>{message.text}</div>}
      <form onSubmit={submit}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, margin: '6px 0 14px' }}>
          {LEAVE_TYPES.map((t) => (
            <button
              key={t} type="button" onClick={() => setLeaveType(t)} aria-pressed={leaveType === t}
              style={{
                padding: '8px 14px', borderRadius: 999, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: FONT,
                border: `1px solid ${leaveType === t ? C.primary : C.border}`,
                background: leaveType === t ? C.primary : '#fff', color: leaveType === t ? '#fff' : C.text,
              }}
            >
              {capitalize(t)}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 10, marginBottom: 10 }}>
          <label style={{ flex: 1, fontSize: 13, color: C.textSecondary }}>
            Start date
            <input type="date" style={{ ...fieldStyle, marginTop: 4 }} min={today} value={startDate}
              onChange={(e) => { setStartDate(e.target.value); if (endDate && e.target.value > endDate) setEndDate(e.target.value); }} />
          </label>
          <label style={{ flex: 1, fontSize: 13, color: C.textSecondary }}>
            End date
            <input type="date" style={{ ...fieldStyle, marginTop: 4 }} min={startDate || today} value={endDate}
              onChange={(e) => setEndDate(e.target.value)} />
          </label>
        </div>
        {days > 0 && <div style={{ ...st.cardDetail, marginBottom: 10 }}>{days} day{days === 1 ? '' : 's'}</div>}
        <textarea
          style={{ ...fieldStyle, minHeight: 80, resize: 'vertical' }} maxLength={1000}
          placeholder="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)}
        />
        <button type="submit" style={{ ...st.actionBtn(C.primary, busy), padding: '13px 12px', marginTop: 12, fontSize: 15, fontWeight: 700 }} disabled={busy}>
          {busy ? 'Sending...' : 'Submit Request'}
        </button>
      </form>

      <div style={{ ...st.cardLabel, marginTop: 20 }}>MY REQUESTS</div>
      {leaves.length === 0 ? (
        <div style={st.cardDetail}>No leave requests yet</div>
      ) : leaves.map((l) => (
        <div key={l.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '10px 0', borderTop: '1px solid #f5f5f5' }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 14, fontWeight: 600 }}>{capitalize(l.leave_type)} · {formatDateRange(l.start_date, l.end_date)}</div>
            {l.review_note && <div style={st.cardDetail}>Note: {l.review_note}</div>}
          </div>
          <div style={{ textAlign: 'right', flexShrink: 0 }}>
            <span style={{ fontSize: 11, fontWeight: 700, padding: '3px 9px', borderRadius: 999, color: '#fff', background: LEAVE_STATUS_COLOR[l.status] || C.textMuted }}>
              {(l.status || '').toUpperCase()}
            </span>
            {l.status === 'pending' && (
              <div><button type="button" style={st.textLink} onClick={() => cancel(l.id)}>Cancel</button></div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function ProfileTab({ active, onSignOut, leaveEnabled }) {
  const { user, institution } = session.get();
  const [profile, setProfile] = useState(null);

  useEffect(() => {
    if (!active) return;
    getProfile().then(({ data }) => { if (data && typeof data === 'object') setProfile(data); }).catch(() => {});
  }, [active]);

  const p = profile || {
    first_name: user?.firstName, last_name: user?.lastName, staff_id: user?.staffId, email: user?.email,
    phone: user?.phone, department: user?.department, position: user?.position,
    institution_name: user?.institutionName || institution?.name, role: user?.role, profile_photo_url: user?.profilePhoto,
  };
  const initials = `${p.first_name?.[0] || ''}${p.last_name?.[0] || ''}`.toUpperCase();
  const rows = [
    ['Email', p.email], ['Phone', p.phone], ['Department', p.department], ['Position', p.position],
    ['Institution', p.institution_name], ['Role', p.role],
  ];

  return (
    <div style={st.scroll}>
      <div style={{ padding: '10px 0 16px' }}><h1 style={st.title}>Profile</h1></div>
      <div style={{ textAlign: 'center', marginBottom: 24 }}>
        {p.profile_photo_url ? (
          <img src={p.profile_photo_url} alt="" style={{ width: 80, height: 80, borderRadius: 40, objectFit: 'cover' }} />
        ) : (
          <div style={{ width: 80, height: 80, borderRadius: 40, background: C.primary, color: '#fff', fontSize: 28, fontWeight: 700, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
            {initials || '?'}
          </div>
        )}
        <div style={{ fontSize: 20, fontWeight: 700, marginTop: 12 }}>{[p.first_name, p.last_name].filter(Boolean).join(' ')}</div>
        <div style={{ fontSize: 14, color: C.textSecondary, marginTop: 2 }}>{p.staff_id}</div>
      </div>

      <div style={{ ...st.card(), padding: '4px 18px' }}>
        {rows.map(([label, value], i) => (
          <div key={label} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '13px 0', borderBottom: i < rows.length - 1 ? '1px solid #f5f5f5' : 'none' }}>
            <span style={{ fontSize: 14, color: C.textSecondary }}>{label}</span>
            <span style={{ fontSize: 14, fontWeight: 600, textAlign: 'right', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '65%' }}>{value || '-'}</span>
          </div>
        ))}
      </div>

      {leaveEnabled && <LeaveCard active={active} />}

      {isIos && !isStandalone && (
        <div style={{ ...st.card(C.blue), fontSize: 14, lineHeight: 1.5 }}>
          <strong>Use it like an app:</strong> tap the Share button in Safari, then <strong>Add to Home Screen</strong>.
        </div>
      )}

      <button type="button" style={{ width: '100%', padding: 16, borderRadius: 12, border: '1px solid #f5c6cb', background: '#fff', color: C.red, fontSize: 15, fontWeight: 600, cursor: 'pointer', marginTop: 8, fontFamily: FONT }} onClick={onSignOut}>
        Log Out
      </button>
      <p style={{ textAlign: 'center', fontSize: 12, color: C.textMuted, marginTop: 16 }}>GeoAttend · Powered by Optisware</p>
    </div>
  );
}

// ---------- Shell with bottom tabs (like the mobile app) ----------

const TABS = [
  { key: 'home', label: 'Staff Sign-In', Icon: IoLocation },
  { key: 'qr', label: 'QR Scan', Icon: IoQrCode },
  { key: 'history', label: 'History', Icon: IoCalendar },
  { key: 'profile', label: 'Profile', Icon: IoPerson },
];

export default function StaffHome({ onSignOut }) {
  const { user, institution } = session.get();
  const userId = user?.id || user?.staffId || null;
  const [tab, setTab] = useState('home');
  // Start from what this phone already knows, so the right button shows at
  // once, even with no internet: saved sign-ins first, then today's last status
  const [status, setStatus] = useState(() => pendingStatus(userId) || readTodayStatus()?.status || null);
  const [statusError, setStatusError] = useState(false);
  const statusDay = useRef(new Date().toDateString());
  const [record, setRecord] = useState(() => withQueued(readTodayStatus()?.record, pendingRecord(userId)));
  const [stats, setStats] = useState(() => readStats());
  const [offline, setOffline] = useState(() => !browserOnline());
  const [pending, setPending] = useState(() => queueLength(userId));
  const [location, setLocation] = useState(null);
  const [locationError, setLocationError] = useState('');
  const [locationDenied, setLocationDenied] = useState(false); // false | true | 'chrome' | 'safari' (also offer "Open in ...")
  const [locationAsk, setLocationAsk] = useState(false); // site may ask: wait for a tap
  const locationDeniedRef = useRef(false);
  locationDeniedRef.current = locationDenied;
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState(null);
  // What a sign-in must include (from today's status); photo on unless the admin turned it off
  const [requirements, setRequirements] = useState({ selfie: true });
  // Request Leave is only for businesses; schools don't use it
  const [leaveEnabled, setLeaveEnabled] = useState(() => {
    try {
      const saved = localStorage.getItem('staffLeaveEnabled');
      if (saved != null) return saved === '1';
    } catch { /* storage blocked */ }
    return institution?.leaveEnabled === true;
  });
  const [selfieRequest, setSelfieRequest] = useState(null);
  const [rules, setRules] = useState(() => readRules());
  const [now, setNow] = useState(() => new Date());

  // Keeps the "at work for" clock and greeting current
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    getRules().then(({ data }) => { if (data && typeof data === 'object') { setRules(data); saveRules(data); } }).catch(() => {});
  }, []);

  const handleAuthError = useCallback((err) => {
    if (err?.response?.status === 401) {
      session.clear();
      onSignOut('Your session has expired. Please log in again.');
      return true;
    }
    return false;
  }, [onSignOut]);

  // quiet: don't replace a message already on screen (e.g. a failed sign-in)
  const loadToday = useCallback(async ({ quiet = false } = {}) => {
    setStatusError(false);
    // Show what this phone knows straight away
    const queued = pendingStatus(userId);
    const saved = readTodayStatus();
    const known = queued || saved?.status || null;
    if (known) {
      statusDay.current = new Date().toDateString();
      setStatus((cur) => cur || known);
      setRecord((cur) => cur || withQueued(saved?.record, pendingRecord(userId)));
    }
    try {
      const { data } = await getTodayStatus();
      if (data.requirements) setRequirements(data.requirements);
      if (typeof data.requirements?.leave === 'boolean') {
        setLeaveEnabled(data.requirements.leave);
        try { localStorage.setItem('staffLeaveEnabled', data.requirements.leave ? '1' : '0'); } catch { /* ignore */ }
      }
      saveTodayStatus(data.status, data.record);
      statusDay.current = new Date().toDateString();
      setOffline(false);
      // Saved sign-ins not sent yet are newer than what the server knows
      const stillQueued = pendingStatus(userId);
      setStatus(stillQueued || data.status);
      setRecord(withQueued(data.record, stillQueued ? pendingRecord(userId) : null));
    } catch (err) {
      if (handleAuthError(err)) return;
      if (isUnreachable(err)) {
        // No internet or no answer: work offline. With nothing saved, allow a
        // sign-in; it is saved here and checked by the server when it's sent.
        setOffline(true);
        if (!known) {
          statusDay.current = new Date().toDateString();
          setStatus((cur) => cur || 'not_checked_in');
        }
        return;
      }
      setStatusError(!known);
      if (!quiet) setMessage({ type: 'error', text: errorMessage(err, 'Could not load today\'s status.') });
    }
    getWeeklyStats().then(({ data }) => { setStats(data.month); saveStats(data.month); }).catch(() => {});
  }, [handleAuthError, userId]);

  // ---- Saved (offline) sign-ins: send them when there is a connection ----
  const sendSaved = useCallback((action, data) => (action === 'check-out' ? checkOut(data) : checkIn(data)), []);
  const syncSaved = useCallback(async ({ announce = false } = {}) => {
    if (queueLength(userId) === 0) { setPending(0); return; }
    const result = await syncQueue(userId, sendSaved);
    setPending(queueLength(userId));
    if (result.synced > 0) {
      setOffline(false);
      setMessage({ type: 'success', text: `${result.synced} saved sign-in/out sent to the server.` });
      loadToday({ quiet: true });
    } else if (announce && result.left > 0) {
      setMessage({ type: 'info', text: 'Still no connection. Your saved sign-in will be sent automatically.' });
    }
    if (result.rejected.length) {
      setMessage({ type: 'error', text: `Not accepted by the server: ${result.rejected.map((r) => r.error).join(' ')}` });
      loadToday({ quiet: true });
    }
  }, [userId, sendSaved, loadToday]);

  useEffect(() => {
    syncSaved();
    const id = setInterval(() => syncSaved(), 60000);
    const goOnline = () => { setOffline(false); syncSaved(); loadToday({ quiet: true }); };
    const goOffline = () => setOffline(true);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      clearInterval(id);
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, [syncSaved, loadToday]);

  /** Saves a sign-in or sign-out on this phone to send later. */
  const saveForLater = (action, payload) => {
    try {
      addToQueue(action, payload, userId);
    } catch {
      setMessage({ type: 'error', text: 'No internet, and this phone has no room left to save the sign-in. Please free some space or try again with internet.' });
      return false;
    }
    setOffline(true);
    setPending(queueLength(userId));
    statusDay.current = new Date().toDateString();
    setStatus(action === 'check-in' ? 'checked_in' : 'checked_out');
    setRecord((cur) => withQueued(cur || readTodayStatus()?.record, pendingRecord(userId)));
    setTab('home');
    const what = action === 'check-in' ? 'sign-in' : 'sign-out';
    setMessage({
      type: 'info',
      text: browserOnline() && queueLength(userId) > 1
        ? `Your ${what} is saved with the time and place, and is being sent after your earlier saved ones.`
        : `No connection to the server: your ${what} is saved on this phone with the time and place. It will be sent automatically when you are back online.`,
    });
    return true;
  };

  const refreshLocation = useCallback(async () => {
    setLocationError('');
    setLocationDenied(false);
    setLocationAsk(false);
    try {
      const loc = await getLocation();
      setLocation(loc);
      return loc;
    } catch (err) {
      setLocationError(err.message);
      setLocationDenied(err.denied ? (err.offer || true) : false);
      return null;
    }
  }, []);

  /**
   * Gets the location by itself only when this site may already use it (or
   * the browser can't say). Otherwise waits for a tap on "Allow location" or
   * Sign In: Chrome blocks a site for days, without telling anyone, after its
   * location question has been closed or ignored a few times, which is how
   * staff end up "blocked" with their phone's location switched on.
   */
  const startLocation = useCallback(async () => {
    const state = await sitePermissionState();
    if (state === 'prompt') {
      setLocationError('');
      setLocationDenied(false);
      setLocationAsk(true);
      return;
    }
    refreshLocation();
  }, [refreshLocation]);

  // When the person allows (or resets) location in settings, pick it up
  // without a reload where the browser reports it (Chrome/Android).
  useEffect(() => {
    let status;
    const onChange = () => {
      if (status?.state === 'granted') refreshLocation();
      else if (status?.state === 'prompt') startLocation();
    };
    navigator.permissions?.query?.({ name: 'geolocation' })
      .then((s) => { status = s; s.addEventListener?.('change', onChange); })
      .catch(() => {});
    return () => status?.removeEventListener?.('change', onChange);
  }, [refreshLocation, startLocation]);

  useEffect(() => {
    loadToday();
    startLocation();
  }, [loadToday, startLocation]);

  // Follow the phone's location while the sign-in tab is open, so the
  // Sign In button unlocks by itself the moment you reach work. Starts only
  // once location works, so it never pops up a question of its own.
  const haveLocation = !!location;
  useEffect(() => {
    if (tab !== 'home' || !haveLocation || !navigator.geolocation?.watchPosition) return undefined;
    const id = navigator.geolocation.watchPosition(
      (pos) => {
        setLocationError('');
        setLocationDenied(false);
        setLocation({ latitude: pos.coords.latitude, longitude: pos.coords.longitude, accuracy: pos.coords.accuracy });
      },
      () => { /* the one-off refresh above already explains location errors */ },
      { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 }
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [tab, haveLocation]);

  // Coming back to the page (or the phone waking up) refreshes today's status,
  // e.g. after the automatic evening sign-out.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      // A new day: drop yesterday's button until today's status arrives
      if (statusDay.current && statusDay.current !== new Date().toDateString()) {
        setStatus(null);
        setRecord(null);
      }
      setNow(new Date());
      loadToday({ quiet: true });
      // Back from phone Settings: Android browsers pick up a newly allowed
      // location straight away, so try again without making them reload.
      // (A site that is merely "ask" gets the Allow button, not a pop-up.)
      if (locationDeniedRef.current) startLocation();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [loadToday, startLocation]);

  const afterCheckIn = (data, how) => {
    setMessage({ type: 'success', text: data.isLate ? `Signed in ${how}. You are marked as LATE.` : `Signed in ${how}. Have a good day!` });
    setOffline(false);
    setStatus('checked_in');
    setRecord(data.record || null);
    saveTodayStatus('checked_in', data.record);
    setTab('home'); // show the result on the main screen, whichever way they signed in
    getWeeklyStats().then(({ data: s }) => setStats(s.month)).catch(() => {});
  };

  const fail = (err, fallback) => {
    if (handleAuthError(err)) return;
    setMessage({ type: 'error', text: errorMessage(err, fallback) });
    // The server said no (e.g. already signed in on another device): show the right button
    if (err?.response) loadToday({ quiet: true });
  };

  // The sign-in photo proves it is the account owner, not a colleague with
  // their phone. Null when the person cancelled.
  const presenceFields = async () => {
    const fields = { selfieCapable: true };
    if (!requirements.selfie) return fields;
    const selfie = await new Promise((resolve) => setSelfieRequest({ resolve }));
    return selfie ? { ...fields, selfie } : null;
  };

  const doGpsCheckIn = async () => {
    setBusy('checkin');
    setMessage(null);
    try {
      const loc = await refreshLocation();
      if (!loc) return;
      const presence = await presenceFields();
      if (!presence) { setMessage({ type: 'error', text: 'A sign-in photo is needed to sign in.' }); return; }
      const payload = { latitude: loc.latitude, longitude: loc.longitude, method: 'gps', deviceId: webDeviceId(), ...presence };
      // Earlier saved records go first, so the server sees them in order
      if (!browserOnline() || queueLength(userId) > 0) { saveForLater('check-in', payload); syncSaved(); return; }
      try {
        const { data } = await checkIn(payload);
        afterCheckIn(data, 'with GPS');
      } catch (err) {
        if (isUnreachable(err)) saveForLater('check-in', payload);
        else throw err;
      }
    } catch (err) {
      fail(err, 'Sign-in failed. Please try again.');
    } finally {
      setBusy('');
    }
  };

  const doCheckOut = async () => {
    setBusy('checkout');
    setMessage(null);
    try {
      const loc = await refreshLocation();
      if (!loc) return;
      const payload = { latitude: loc.latitude, longitude: loc.longitude, method: 'gps', deviceId: webDeviceId() };
      if (!browserOnline() || queueLength(userId) > 0) { saveForLater('check-out', payload); syncSaved(); return; }
      let data;
      try {
        ({ data } = await checkOut(payload));
      } catch (err) {
        if (isUnreachable(err)) { saveForLater('check-out', payload); return; }
        throw err;
      }
      setMessage({ type: 'success', text: 'Signed out. See you tomorrow!' });
      setOffline(false);
      setStatus('checked_out');
      setRecord(data.record || record);
      saveTodayStatus('checked_out', data.record || record);
    } catch (err) {
      fail(err, 'Sign-out failed. Please try again.');
    } finally {
      setBusy('');
    }
  };

  const checkInWithQrText = async (text) => {
    const parsed = parseQrPayload(text, user);
    if (parsed.error) {
      setMessage({ type: 'error', text: parsed.error });
      return;
    }
    const loc = await refreshLocation();
    if (!loc) {
      setMessage({ type: 'error', text: 'GPS location is required for QR sign-in. Turn on location and try again.' });
      return;
    }
    const presence = await presenceFields();
    if (!presence) { setMessage({ type: 'error', text: 'A sign-in photo is needed to sign in.' }); return; }
    const payload = {
      latitude: loc.latitude, longitude: loc.longitude, method: 'qr_code',
      qrCode: parsed.qrCode, qrToken: parsed.qrToken, deviceId: webDeviceId(), ...presence,
    };
    if (!browserOnline() || queueLength(userId) > 0) { saveForLater('check-in', payload); syncSaved(); return; }
    try {
      const { data } = await checkIn(payload);
      afterCheckIn(data, 'with QR code');
    } catch (err) {
      if (isUnreachable(err)) saveForLater('check-in', payload);
      else throw err;
    }
  };

  const onQrText = async (text) => {
    setBusy('qr');
    setMessage(null);
    try {
      await checkInWithQrText(text);
    } catch (err) {
      fail(err, 'Sign-in failed. Please try again.');
    } finally {
      setBusy('');
    }
  };

  const onPhoto = async (file) => {
    setBusy('qr');
    setMessage(null);
    try {
      const text = await decodeImageFile(file);
      if (text) {
        await checkInWithQrText(text);
        return;
      }
      // The browser couldn't read it: let the server try before giving up
      if (!browserOnline()) {
        setMessage({ type: 'error', text: 'No internet, and this photo could not be read on the phone. Scan the QR code with the camera instead, or use Sign In with GPS.' });
        return;
      }
      const loc = await refreshLocation();
      if (!loc) return;
      const presence = await presenceFields();
      if (!presence) { setMessage({ type: 'error', text: 'A sign-in photo is needed to sign in.' }); return; }
      const form = new FormData();
      form.append('image', file);
      form.append('latitude', String(loc.latitude));
      form.append('longitude', String(loc.longitude));
      form.append('deviceId', webDeviceId());
      form.append('selfieCapable', 'true');
      if (presence.selfie) form.append('selfie', presence.selfie);
      const { data } = await checkInFromImage(form);
      afterCheckIn(data, 'with QR code');
    } catch (err) {
      fail(err, 'We could not read a QR code in that photo. Try a clearer, straight-on photo.');
    } finally {
      setBusy('');
    }
  };

  const switchTab = (key) => {
    setTab(key);
    setMessage(null);
    if (key === 'home') loadToday();
    window.scrollTo(0, 0);
  };

  const signOut = () => {
    clearCachedStatus();
    try { localStorage.removeItem('staffLeaveEnabled'); } catch { /* ignore */ }
    session.clear();
    onSignOut();
  };

  return (
    <div style={st.page}>
      {tab === 'home' && (
        <CheckInTab
          user={user} institution={institution} status={status} statusError={statusError} onRetryStatus={() => loadToday()} record={record} stats={stats} rules={rules} now={now}
          location={location} locationError={locationError} locationDenied={locationDenied} locationAsk={locationAsk} onRefreshLocation={refreshLocation}
          onCheckIn={doGpsCheckIn} onCheckOut={doCheckOut} busy={busy} message={message}
          offline={offline} pending={pending} onSyncNow={() => syncSaved({ announce: true })}
        />
      )}
      {tab === 'qr' && <QrTab active onQrText={onQrText} onPhoto={onPhoto} busy={busy} message={message} />}
      {tab === 'history' && <HistoryTab active />}
      {tab === 'profile' && <ProfileTab active onSignOut={signOut} leaveEnabled={leaveEnabled} />}

      <UpdateNotice />

      {selfieRequest && (
        <SelfieCapture onDone={(photo) => { selfieRequest.resolve(photo); setSelfieRequest(null); }} />
      )}

      <nav style={st.tabBar}>
        {TABS.map(({ key, label, Icon }) => (
          <button key={key} type="button" style={st.tab(tab === key)} onClick={() => switchTab(key)}>
            <Icon size={24} />
            {label}
          </button>
        ))}
      </nav>
    </div>
  );
}
