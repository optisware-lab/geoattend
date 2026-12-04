// Tracks each institution from the day it started using GeoAttend: how many
// staff sign in each day, and whether use is holding up or falling away.
// Feeds the super admin's "Download tracking (Excel)" button.
//
// The first day of sign-ins is usually the installation day: staff install
// the app together at a setup session, so it is not a normal working day.
// With excludeFirstDay it is left out, and tracking starts on the next day
// anyone signs in.

const { DEMO_ID } = require('../scripts/demoInstitution');

const DAY_MS = 86400000;
const ymd = (d) => d.toISOString().slice(0, 10);
const dayDate = (day) => new Date(`${day}T00:00:00Z`);
const addDays = (day, n) => ymd(new Date(dayDate(day).getTime() + n * DAY_MS));
const daysBetween = (from, to) => Math.round((dayDate(to) - dayDate(from)) / DAY_MS);
const round1 = (n) => Math.round(n * 10) / 10;
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

async function loadTrackingData(db) {
  const institutions = await db.query(`
    SELECT i.id, i.name, i.institution_code, i.institution_type, i.city, i.created_at::date::text AS created,
           COALESCE(r.working_days, '{1,2,3,4,5}') AS working_days,
           sub.status AS subscription_status,
           CASE WHEN sub.status = 'active' THEN sub.current_period_end ELSE sub.trial_end END AS subscription_end,
           EXISTS (SELECT 1 FROM staff s WHERE s.institution_id = i.id AND s.role = 'super_admin') AS platform_owner
    FROM institutions i
    LEFT JOIN attendance_rules r ON r.institution_id = i.id AND r.member_type = 'staff'
    LEFT JOIN LATERAL (
      SELECT status, trial_end, current_period_end FROM subscriptions s
      WHERE s.institution_id = i.id ORDER BY s.created_at DESC LIMIT 1
    ) sub ON true
    ORDER BY i.created_at`);

  // Only people who count in attendance (admin accounts don't)
  const staff = await db.query(`
    SELECT institution_id, id, created_at::date::text AS joined
    FROM staff
    WHERE is_active AND counts_in_attendance AND member_type = 'staff' AND role <> 'super_admin'`);

  const signIns = await db.query(`
    SELECT a.institution_id, a.staff_uuid, a.date::text AS day, BOOL_OR(a.is_late) AS late, COUNT(*)::int AS n
    FROM attendance_records a
    JOIN staff s ON s.id = a.staff_uuid
    WHERE s.counts_in_attendance AND s.role <> 'super_admin'
    GROUP BY a.institution_id, a.staff_uuid, a.date`);

  return { institutions: institutions.rows, staff: staff.rows, signIns: signIns.rows };
}

/**
 * Pure: turns the loaded rows into one tracking entry per institution.
 * Leaves out the sales demo and the institution that holds the super admin.
 */
function buildTracking({ institutions, staff, signIns }, { excludeFirstDay = true, today = ymd(new Date()) } = {}) {
  const staffBy = groupBy(staff, 'institution_id');
  const signInsBy = groupBy(signIns, 'institution_id');

  return institutions
    .filter((inst) => inst.id !== DEMO_ID && !inst.platform_owner)
    .map((inst) => {
      const workDays = (inst.working_days || [1, 2, 3, 4, 5]).map(Number);
      const people = staffBy.get(inst.id) || [];
      const rows = signInsBy.get(inst.id) || [];
      const activeDays = [...new Set(rows.map((r) => r.day))].sort();
      const installDay = activeDays[0] || null;
      const trackedDays = excludeFirstDay ? activeDays.slice(1) : activeDays;
      const start = trackedDays[0] || null;
      const tracked = rows.filter((r) => start && r.day >= start && r.day <= today);

      const registeredOn = (day) => people.filter((p) => p.joined <= day).length;
      const byDay = groupBy(tracked, 'day');

      // Every working day from the start to today, plus any other day someone signed in
      const daily = [];
      if (start) {
        for (let day = start; day <= today; day = addDays(day, 1)) {
          const isWorkDay = workDays.includes(dayDate(day).getUTCDay());
          const dayRows = byDay.get(day) || [];
          if (!isWorkDay && dayRows.length === 0) continue;
          const registered = registeredOn(day);
          const present = dayRows.length;
          const late = dayRows.filter((r) => r.late).length;
          daily.push({
            day,
            isWorkDay,
            registered,
            present,
            late,
            signIns: dayRows.reduce((sum, r) => sum + r.n, 0),
            // Today shows a rate only once someone has signed in: an early-morning 0% means nothing
            rate: isWorkDay && registered > 0 && (day < today || present > 0)
              ? round1(Math.min(100, (present / registered) * 100))
              : null,
          });
        }
      }

      // Today is still in progress (people are still arriving), so averages stop at yesterday
      const workRates = (list) => list.filter((d) => d.rate != null && d.day < today).map((d) => d.rate);
      const between = (fromBack, toBack) =>
        daily.filter((d) => d.day >= addDays(today, -fromBack) && d.day <= addDays(today, -toBack));
      const last7 = mean(workRates(between(7, 1)));
      const prev7 = mean(workRates(between(14, 8)));
      const lastDay = activeDays[activeDays.length - 1] || null;
      // Working days since the last sign-in, not counting today, so a weekend never looks like a drop-off
      let missed = null;
      if (lastDay) {
        missed = 0;
        for (let day = addDays(lastDay, 1); day < today; day = addDays(day, 1)) {
          if (workDays.includes(dayDate(day).getUTCDay())) missed += 1;
        }
      }
      const presentTotal = tracked.length;
      const lateTotal = tracked.filter((r) => r.late).length;
      const everSignedIn = new Set(tracked.map((r) => r.staff_uuid)).size;

      return {
        id: inst.id,
        name: inst.name,
        code: inst.institution_code,
        type: inst.institution_type,
        city: inst.city,
        created: inst.created,
        installDay,
        start,
        daysSinceStart: start ? daysBetween(start, today) + 1 : null,
        registered: people.length,
        everSignedIn,
        workDaysTracked: daily.filter((d) => d.isWorkDay).length,
        daysWithSignIns: daily.filter((d) => d.present > 0).length,
        signIns: tracked.reduce((sum, r) => sum + r.n, 0),
        avgRate: mean(workRates(daily)) == null ? null : round1(mean(workRates(daily))),
        last7: last7 == null ? null : round1(last7),
        prev7: prev7 == null ? null : round1(prev7),
        latePct: presentTotal ? round1((lateTotal / presentTotal) * 100) : null,
        lastDay,
        workDaysMissed: missed,
        status: statusFor({ start, missed, last7, prev7, installDay }),
        subscription: inst.subscription_status || 'none',
        subscriptionEnd: inst.subscription_end ? ymd(new Date(inst.subscription_end)) : null,
        daily,
      };
    });
}

function statusFor({ start, missed, last7, prev7, installDay }) {
  if (!installDay) return 'Not started';
  if (!start) return 'Installed only';
  if (missed >= 5) return 'Stopped';
  if (missed >= 2) return 'Quiet';
  if (last7 != null && prev7 != null && last7 < prev7 - 15) return 'Dropping';
  return 'Active';
}

/** Average attendance rate per week since each institution's start: Week 1, Week 2, ... */
function weeksSinceStart(entries, today = ymd(new Date())) {
  const weeks = entries.map((e) => {
    const byWeek = new Map();
    for (const d of e.daily) {
      if (d.rate == null || d.day >= today) continue;
      const w = Math.floor(daysBetween(e.start, d.day) / 7) + 1;
      if (!byWeek.has(w)) byWeek.set(w, []);
      byWeek.get(w).push(d.rate);
    }
    return byWeek;
  });
  const maxWeek = Math.max(0, ...weeks.map((m) => Math.max(0, ...m.keys())));
  const rows = [];
  for (let w = 1; w <= maxWeek; w += 1) {
    rows.push({ week: w, rates: weeks.map((m) => (m.has(w) ? round1(mean(m.get(w))) : null)) });
  }
  return rows;
}

function groupBy(rows, key) {
  const map = new Map();
  for (const row of rows) {
    if (!map.has(row[key])) map.set(row[key], []);
    map.get(row[key]).push(row);
  }
  return map;
}

module.exports = { loadTrackingData, buildTracking, weeksSinceStart, statusFor };
