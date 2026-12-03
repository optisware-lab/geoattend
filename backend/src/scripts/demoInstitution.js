// Sets up (or refreshes) "GeoAttend Demo", a ready-made institution for
// showing GeoAttend to prospects in about 30 seconds.
//
// Usage (from backend/):
//   npm run demo                      create it, or refresh its data
//   npm run demo -- --dry-run         show what would happen, change nothing
//   npm run demo -- --type school     make it a school (no leave) instead of a business
//   npm run demo -- --new-passwords   issue new admin and presenter passwords
//   npm run demo -- --lat 5.66 --lng -0.01 --radius 50000   move the geofence
//
// Needs DATABASE_URL (or DB_*) and ADMIN_CREDENTIALS_KEY in backend/.env,
// pointing at the database the live app uses.
//
// Safe to run again and again:
// - The institution has a fixed id, so it is never duplicated.
// - Staff are created once; passwords change only with --new-passwords.
// - Generated attendance (device_id 'demo-seed') and leave requests are
//   rebuilt for the last 14 working days, so the dashboard always looks current.
// - Real sign-ins made during demos are kept, except that the presenter's
//   open sign-in today is closed so the next live sign-in works.
// - It never touches any other institution.

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const pool = require('../config/database');
const { encrypt } = require('../utils/credentialsCrypto');
const { freeInstitutionCode, freeAdminId } = require('../utils/institutionCodes');
const { normalizeInstitutionType, leaveEnabledFor } = require('../utils/institutionType');

const DEMO_ID = 'de300000-0000-4000-8000-00000000de30';
const DEMO_NAME = 'GeoAttend Demo';
const PREFIX = 'DEMO';
const SEED_DEVICE = 'demo-seed';
const HISTORY_DAYS = 14;
const TRIAL_DAYS = 365;
// Accra Central; with a 50 km radius the whole of Accra and Tema is inside.
const DEFAULTS = { lat: 5.6037, lng: -0.187, radius: 50000 };

// [first, last, gender, business dept, business position, school dept, school position, GHS per hour]
const ROSTER = [
  ['Ama', 'Owusu', 'female', 'Operations', 'Operations Lead', 'Administration', 'Headteacher', 45],
  ['Kwame', 'Mensah', 'male', 'Finance', 'Accountant', 'Administration', 'Bursar', 38],
  ['Akosua', 'Boateng', 'female', 'Sales', 'Sales Executive', 'Teaching', 'Class Teacher (P4)', 30],
  ['Kofi', 'Asante', 'male', 'IT', 'IT Support', 'Teaching', 'ICT Teacher', 32],
  ['Efua', 'Darko', 'female', 'Human Resources', 'HR Officer', 'Teaching', 'Class Teacher (KG2)', 30],
  ['Yaw', 'Ofori', 'male', 'Operations', 'Driver', 'Support', 'Driver', 20],
  ['Abena', 'Agyeman', 'female', 'Sales', 'Customer Service', 'Teaching', 'English Teacher', 30],
  ['Kojo', 'Antwi', 'male', 'Operations', 'Warehouse Supervisor', 'Teaching', 'Maths Teacher', 30],
  ['Adwoa', 'Sarpong', 'female', 'Finance', 'Cashier', 'Administration', 'Secretary', 24],
  ['Nana', 'Yeboah', 'male', 'Security', 'Security Officer', 'Support', 'Security Officer', 18],
];
const PRESENTER = 0; // DEMO001 is the account on your phone: no generated sign-in today
const OFTEN_LATE = new Set([5, 9]);

function parseArgs(argv) {
  const opts = { dryRun: false, newPasswords: false, type: null, lat: null, lng: null, radius: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--new-passwords') opts.newPasswords = true;
    else if (a === '--type') opts.type = argv[++i];
    else if (a === '--lat') opts.lat = Number(argv[++i]);
    else if (a === '--lng') opts.lng = Number(argv[++i]);
    else if (a === '--radius') opts.radius = Number(argv[++i]);
    else {
      console.error(`Unknown option: ${a}`);
      process.exit(1);
    }
  }
  if (opts.type !== null && !normalizeInstitutionType(opts.type)) {
    console.error('--type must be "school" or "business"');
    process.exit(1);
  }
  for (const k of ['lat', 'lng', 'radius']) {
    if (opts[k] !== null && !Number.isFinite(opts[k])) {
      console.error(`--${k} needs a number`);
      process.exit(1);
    }
  }
  return opts;
}

// Same input, same numbers: re-runs rebuild identical history.
function rng(seedText) {
  let h = crypto.createHash('sha256').update(seedText).digest().readUInt32LE(0);
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const newPassword = () => crypto.randomBytes(4).toString('hex');
const ymd = (d) => d.toISOString().slice(0, 10);
const addDays = (d, n) => new Date(d.getTime() + n * 86400000);
const at = (day, minutes) =>
  `${day} ${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}:00`;
const toMinutes = (time) => {
  const [h, m] = String(time).split(':').map(Number);
  return h * 60 + m;
};

async function waitForDatabase(client) {
  // Neon sleeps when idle; the first query can time out
  for (let attempt = 1; ; attempt += 1) {
    try {
      await client.query('SELECT 1');
      return;
    } catch (e) {
      if (attempt >= 4) throw e;
      console.log(`Database not reachable yet (${e.code || e.message}), retrying (${attempt}/3)...`);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

async function upsertInstitution(client, opts) {
  const found = await client.query('SELECT * FROM institutions WHERE id = $1', [DEMO_ID]);
  if (found.rows.length === 0) {
    const code = await freeInstitutionCode(client, DEMO_NAME, { staffIdPrefix: PREFIX });
    const created = await client.query(
      `INSERT INTO institutions (id, name, institution_code, staff_id_prefix, address, city, region,
                                 latitude, longitude, geofence_radius, institution_type)
       VALUES ($1, $2, $3, $4, 'Demo office', 'Accra', 'Greater Accra', $5, $6, $7, $8)
       RETURNING *`,
      [DEMO_ID, DEMO_NAME, code, PREFIX, opts.lat ?? DEFAULTS.lat, opts.lng ?? DEFAULTS.lng,
        opts.radius ?? DEFAULTS.radius, opts.type || 'business']
    );
    await client.query(
      `INSERT INTO attendance_rules (institution_id, member_type) VALUES ($1, 'staff')
       ON CONFLICT DO NOTHING`,
      [DEMO_ID]
    );
    return { inst: created.rows[0], created: true };
  }

  // Existing: change only what was asked for, so edits made in Settings stay
  const updated = await client.query(
    `UPDATE institutions SET
       latitude = COALESCE($2, latitude),
       longitude = COALESCE($3, longitude),
       geofence_radius = COALESCE($4, geofence_radius),
       institution_type = COALESCE($5, institution_type),
       updated_at = NOW()
     WHERE id = $1 RETURNING *`,
    [DEMO_ID, opts.lat, opts.lng, opts.radius, opts.type]
  );
  return { inst: updated.rows[0], created: false };
}

async function ensureLongTrial(client) {
  const sub = await client.query(
    `SELECT id, status, trial_end, current_period_end FROM subscriptions
     WHERE institution_id = $1 ORDER BY created_at DESC LIMIT 1`,
    [DEMO_ID]
  );
  const s = sub.rows[0];
  const soon = addDays(new Date(), 60);
  const ends = s && new Date(s.status === 'active' ? s.current_period_end : s.trial_end);
  if (s && ['trialing', 'active'].includes(s.status) && ends > soon) return ends;

  if (s) {
    await client.query(
      `UPDATE subscriptions SET status = 'trialing', trial_end = NOW() + ($2 || ' days')::INTERVAL, updated_at = NOW()
       WHERE id = $1`,
      [s.id, String(TRIAL_DAYS)]
    );
  } else {
    await client.query(
      `INSERT INTO subscriptions (institution_id, plan_name, status, trial_start, trial_end)
       VALUES ($1, 'trial', 'trialing', NOW(), NOW() + ($2 || ' days')::INTERVAL)`,
      [DEMO_ID, String(TRIAL_DAYS)]
    );
  }
  return addDays(new Date(), TRIAL_DAYS);
}

async function ensureAdmin(client, inst, opts) {
  const found = await client.query(
    `SELECT id, staff_id FROM staff WHERE institution_id = $1 AND role = 'admin' ORDER BY created_at LIMIT 1`,
    [DEMO_ID]
  );
  let row = found.rows[0];
  let password = null;
  if (!row) {
    const staffId = await freeAdminId(client, inst.institution_code);
    password = newPassword();
    const r = await client.query(
      `INSERT INTO staff (institution_id, staff_id, first_name, last_name, password_hash, qr_code_data,
                          role, member_type, counts_in_attendance, department, position)
       VALUES ($1, $2, 'Demo', 'Admin', $3, $4, 'admin', 'staff', false, 'Administration', 'Administrator')
       RETURNING id, staff_id`,
      [DEMO_ID, staffId, await bcrypt.hash(password, 12), `STAFF-${DEMO_ID}-${staffId}`]
    );
    row = r.rows[0];
  } else if (opts.newPasswords) {
    password = newPassword();
    await client.query(
      'UPDATE staff SET password_hash = $1, token_version = token_version + 1, updated_at = NOW() WHERE id = $2',
      [await bcrypt.hash(password, 12), row.id]
    );
  }
  if (password) {
    // Lets "Show Credentials" on the super admin's Institutions page show it too
    await client.query(
      `INSERT INTO institution_admin_credentials (institution_id, admin_staff_id, admin_password)
       VALUES ($1, $2, $3)
       ON CONFLICT (institution_id) DO UPDATE SET
         admin_staff_id = EXCLUDED.admin_staff_id, admin_password = EXCLUDED.admin_password, updated_at = NOW()`,
      [DEMO_ID, row.staff_id, encrypt(password)]
    );
  }
  return { ...row, password };
}

async function ensureStaff(client, type, opts) {
  const school = type === 'school';
  const staff = [];
  let presenterPassword = null;
  for (let i = 0; i < ROSTER.length; i += 1) {
    const [first, last, gender, bDept, bPos, sDept, sPos, rate] = ROSTER[i];
    const staffId = `${PREFIX}${String(i + 1).padStart(3, '0')}`;
    const dept = school ? sDept : bDept;
    const position = school ? sPos : bPos;
    const found = await client.query(
      'SELECT id FROM staff WHERE institution_id = $1 AND staff_id = $2',
      [DEMO_ID, staffId]
    );
    let id = found.rows[0]?.id;
    // Only the presenter signs in for real; the others get a random password nobody needs
    const isPresenter = i === PRESENTER;
    if (!id) {
      const password = newPassword();
      if (isPresenter) presenterPassword = password;
      const r = await client.query(
        `INSERT INTO staff (institution_id, staff_id, first_name, last_name, gender, department, position,
                            hourly_rate, password_hash, qr_code_data, role, member_type, counts_in_attendance)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'staff', 'staff', true)
         RETURNING id`,
        [DEMO_ID, staffId, first, last, gender, dept, position, rate,
          await bcrypt.hash(password, 12), `STAFF-${DEMO_ID}-${staffId}`]
      );
      id = r.rows[0].id;
    } else {
      await client.query(
        `UPDATE staff SET department = $2, position = $3, is_active = true, updated_at = NOW() WHERE id = $1`,
        [id, dept, position]
      );
      if (isPresenter && opts.newPasswords) {
        presenterPassword = newPassword();
        await client.query(
          'UPDATE staff SET password_hash = $1, token_version = token_version + 1 WHERE id = $2',
          [await bcrypt.hash(presenterPassword, 12), id]
        );
      }
    }
    staff.push({ index: i, id, staffId, name: `${first} ${last}` });
  }
  return { staff, presenterPassword };
}

function workingDays(workDays, now) {
  const days = [];
  // Today first (it may be a non-working day), then back until we have enough history
  for (let back = 0; days.length < HISTORY_DAYS + 1 && back < 40; back += 1) {
    const d = addDays(now, -back);
    if (workDays.includes(d.getUTCDay())) days.push(ymd(d));
  }
  return days.reverse();
}

async function rebuildLeave(client, staff, days, adminId, today) {
  await client.query('DELETE FROM leave_requests WHERE institution_id = $1', [DEMO_ID]);
  const byIndex = (i) => staff[i].id;
  const past = days.filter((d) => d < today);
  const future = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
    .map((n) => ymd(addDays(new Date(`${today}T00:00:00Z`), n)))
    .filter((d) => ![0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay()));
  const approved = { staff: 1, from: past[past.length - 6], to: past[past.length - 5] };
  const rows = [
    [byIndex(1), 'vacation', approved.from, approved.to, 'Family trip to Kumasi', 'approved', adminId, 'Approved. Enjoy!'],
    [byIndex(4), 'sick', future[0], future[0], 'Hospital appointment', 'pending', null, null],
    [byIndex(2), 'personal', future[4], future[5], 'Attending a wedding in Cape Coast', 'pending', null, null],
  ];
  for (const [staffUuid, leaveType, start, end, reason, status, reviewer, note] of rows) {
    await client.query(
      `INSERT INTO leave_requests (staff_uuid, institution_id, leave_type, start_date, end_date, reason,
                                   status, reviewed_by, reviewed_at, review_note)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [staffUuid, DEMO_ID, leaveType, start, end, reason, status, reviewer, reviewer ? new Date() : null, note]
    );
  }
  return { count: rows.length, onLeave: { staffIndex: approved.staff, from: approved.from, to: approved.to } };
}

async function rebuildAttendance(client, inst, staff, rules, days, leave, now) {
  await client.query(
    'DELETE FROM attendance_records WHERE institution_id = $1 AND device_id = $2',
    [DEMO_ID, SEED_DEVICE]
  );
  // Days that already have a real sign-in (made during a demo) are left alone
  const real = await client.query(
    'SELECT staff_uuid, date::text AS day FROM attendance_records WHERE institution_id = $1',
    [DEMO_ID]
  );
  const taken = new Set(real.rows.map((r) => `${r.staff_uuid}|${r.day}`));

  const today = ymd(now);
  const nowMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  const start = toMinutes(rules.work_start_time);
  const end = toMinutes(rules.work_end_time);
  const lateAfter = start + Number(rules.late_threshold_minutes ?? 15);
  const lat = Number(inst.latitude);
  const lng = Number(inst.longitude);

  let inserted = 0;
  for (const day of days) {
    for (const s of staff) {
      if (day === today && s.index === PRESENTER) continue;
      if (taken.has(`${s.id}|${day}`)) continue;
      if (s.index === leave.staffIndex && day >= leave.from && day <= leave.to) continue;
      const r = rng(`${s.staffId}|${day}`);
      if (r() < 0.07) continue; // absent
      const lateBias = OFTEN_LATE.has(s.index) ? 20 : 0;
      const inAt = start - 25 + Math.floor(r() * 50) + lateBias;
      const outAt = end - 5 + Math.floor(r() * 75);
      if (day === today && inAt > nowMinutes) continue; // hasn't arrived yet
      const signedOut = day < today || outAt <= nowMinutes;
      const jitter = () => (r() - 0.5) * 0.0014; // about ±75 m around the geofence centre
      await client.query(
        `INSERT INTO attendance_records
           (staff_uuid, institution_id, date, check_in_time, check_in_latitude, check_in_longitude,
            check_in_method, check_out_time, check_out_latitude, check_out_longitude, check_out_method,
            device_id, is_late, is_within_geofence)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, true)`,
        [s.id, DEMO_ID, day, at(day, inAt), lat + jitter(), lng + jitter(), r() < 0.8 ? 'gps' : 'qr_code',
          signedOut ? at(day, outAt) : null, signedOut ? lat + jitter() : null, signedOut ? lng + jitter() : null,
          signedOut ? 'gps' : null, SEED_DEVICE, inAt > lateAfter]
      );
      inserted += 1;
    }
  }

  // A sign-in left open at an earlier demo would block the next one ("already have an active sign-in")
  const closed = await client.query(
    `UPDATE attendance_records SET check_out_time = NOW(), check_out_method = 'manual'
     WHERE staff_uuid = $1 AND date = $2 AND check_out_time IS NULL`,
    [staff[PRESENTER].id, today]
  );
  return { inserted, closedPresenterSignIns: closed.rowCount };
}

async function run(client, opts) {
  await waitForDatabase(client);
  await client.query('BEGIN');
  try {
    const { inst, created } = await upsertInstitution(client, opts);
    const trialEnds = await ensureLongTrial(client);
    const admin = await ensureAdmin(client, inst, opts);
    const { staff, presenterPassword } = await ensureStaff(client, inst.institution_type, opts);
    const rulesRow = await client.query(
      `SELECT work_start_time, work_end_time, late_threshold_minutes, working_days
       FROM attendance_rules WHERE institution_id = $1 AND member_type = 'staff'`,
      [DEMO_ID]
    );
    const rules = rulesRow.rows[0] || { work_start_time: '08:00', work_end_time: '17:00', late_threshold_minutes: 15 };
    const workDays = (rules.working_days || [1, 2, 3, 4, 5]).map(Number);
    const now = new Date();
    const days = workingDays(workDays, now);

    let leave = { count: 0, onLeave: { staffIndex: -1 } };
    if (leaveEnabledFor(inst.institution_type)) {
      leave = await rebuildLeave(client, staff, days, admin.id, ymd(now));
    } else {
      await client.query('DELETE FROM leave_requests WHERE institution_id = $1', [DEMO_ID]);
    }
    const attendance = await rebuildAttendance(client, inst, staff, rules, days, leave.onLeave, now);

    await client.query(opts.dryRun ? 'ROLLBACK' : 'COMMIT');

    const line = '='.repeat(60);
    console.log(line);
    console.log(opts.dryRun ? 'DRY RUN: nothing was saved.' : created ? 'Demo institution created.' : 'Demo institution refreshed.');
    console.log(line);
    console.log(`Institution:       ${inst.name} (${inst.institution_type})`);
    console.log(`Institution code:  ${inst.institution_code}`);
    console.log(`Geofence:          ${inst.latitude}, ${inst.longitude}, radius ${inst.geofence_radius} m`);
    console.log(`Trial ends:        ${ymd(trialEnds)}`);
    console.log(`Staff:             ${staff.length} (${staff[0].staffId} to ${staff[staff.length - 1].staffId})`);
    console.log(`Attendance:        ${attendance.inserted} generated sign-ins over ${days.length} working days`);
    console.log(`Leave requests:    ${leave.count}`);
    if (attendance.closedPresenterSignIns) console.log(`Closed ${attendance.closedPresenterSignIns} open sign-in(s) for ${staff[PRESENTER].staffId}.`);
    console.log(line);
    console.log('DASHBOARD (laptop): https://geoattend-mu.vercel.app');
    console.log(`  Admin ID:        ${admin.staff_id}`);
    console.log(`  Password:        ${admin.password || '(unchanged; use --new-passwords for a new one)'}`);
    console.log('PHONE (staff app):');
    console.log(`  Institution:     ${inst.institution_code}`);
    console.log(`  Staff ID:        ${staff[PRESENTER].staffId} (${staff[PRESENTER].name})`);
    console.log(`  Password:        ${presenterPassword || '(unchanged; use --new-passwords for a new one)'}`);
    console.log(line);
    if (!opts.dryRun && (admin.password || presenterPassword)) {
      console.log('Save these passwords now: they are not shown again.');
    }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  }
}

if (require.main === module) {
  const opts = parseArgs(process.argv.slice(2));
  // Ops script with no user context: runs with the RLS system bypass
  pool
    .withSystemContext((client) => run(client, opts))
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('Demo setup failed:', err.message);
      process.exit(1);
    });
}

module.exports = { DEMO_ID, run };
