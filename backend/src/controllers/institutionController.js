const pool = require('../config/database');
const { normalizeInstitutionType, guessInstitutionType, leaveEnabledFor } = require('../utils/institutionType');
const { v4: uuidv4 } = require('uuid');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { generateInstitutionQR } = require('../utils/qrcode');
const { logAudit } = require('../middleware/audit');
const { dayKey } = require('../utils/dateFormat');
const { encrypt, decrypt, decryptSafe, isEncrypted } = require('../utils/credentialsCrypto');
const {
  ensureTrialSubscription,
  getCurrentSubscription,
  buildSubscriptionSnapshot,
} = require('../services/subscriptionService');
const { CURRENCY, getPlansForStaffCount, getPlan } = require('../config/pricing');

const { freeInstitutionCode, freeAdminId } = require('../utils/institutionCodes');

/** School code from the school's initials, e.g. "RSS" (or "RSS2" if taken). */
function generateInstitutionCode(db, name) {
  return freeInstitutionCode(db, name);
}

/** Upsert the AES-encrypted admin credentials so the super admin can decrypt them later. */
async function storeAdminCredentials(institutionId, staffId, rawPassword, client = pool) {
  await client.query(
    `INSERT INTO institution_admin_credentials (institution_id, admin_staff_id, admin_password)
     VALUES ($1, $2, $3)
     ON CONFLICT (institution_id) DO UPDATE SET
       admin_staff_id = EXCLUDED.admin_staff_id,
       admin_password = EXCLUDED.admin_password,
       updated_at = NOW()`,
    [institutionId, staffId, encrypt(rawPassword)]
  );
}

/** Create the initial admin account for an institution and store its credentials. */
async function createInitialAdminCredentials(institutionId, providedPassword, client = pool, institutionCode) {
  let code = institutionCode;
  if (!code) {
    const r = await client.query('SELECT institution_code FROM institutions WHERE id = $1', [institutionId]);
    code = r.rows[0]?.institution_code;
  }
  const staffId = await freeAdminId(client, code);
  const rawPassword = providedPassword || crypto.randomBytes(4).toString('hex');
  const passwordHash = await bcrypt.hash(rawPassword, 12);
  const qrData = `STAFF-${institutionId}-${staffId}`;

  await client.query(
    `INSERT INTO staff (institution_id, staff_id, first_name, last_name, password_hash, qr_code_data, role, member_type, counts_in_attendance)
     VALUES ($1, $2, 'Admin', 'User', $3, $4, 'admin', 'staff', false)`,
    [institutionId, staffId, passwordHash, qrData]
  );

  await storeAdminCredentials(institutionId, staffId, rawPassword, client);
  return { staffId, password: rawPassword };
}

exports.getInstitution = async (req, res) => {
  try {
    const result = await req.tenantDb.query(
      'SELECT * FROM institutions WHERE id = $1',
      [req.user.institution_id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Institution not found' });
    }

    res.json(publicInstitution(result.rows[0]));
  } catch (err) {
    console.error('Get institution error:', err);
    res.status(500).json({ error: 'Server error' });
  }
};

exports.updateInstitution = async (req, res) => {
  try {
    const { name, address, city, region, latitude, longitude, geofenceRadius, paymentMode, currency,
      requireCheckinSelfie } = req.body;
    const institutionId = req.user.institution_id;

    // Only 'hourly' or 'monthly' are accepted payment modes
    const paymentModeValue = ['hourly', 'monthly'].includes(paymentMode) ? paymentMode : null;
    const currencyValue = typeof currency === 'string' && currency.trim().length >= 1 && currency.trim().length <= 10
      ? currency.trim().toUpperCase()
      : null;

    const result = await req.tenantDb.query(
      `UPDATE institutions SET
        name = COALESCE($1, name),
        address = COALESCE($2, address),
        city = COALESCE($3, city),
        region = COALESCE($4, region),
        latitude = COALESCE($5, latitude),
        longitude = COALESCE($6, longitude),
        geofence_radius = COALESCE($7, geofence_radius),
        payment_mode = COALESCE($8, payment_mode),
        currency = COALESCE($9, currency),
        require_checkin_selfie = COALESCE($11, require_checkin_selfie),
        updated_at = NOW()
       WHERE id = $10
       RETURNING *`,
      [name, address, city, region, latitude, longitude, geofenceRadius, paymentModeValue, currencyValue, institutionId,
       typeof requireCheckinSelfie === 'boolean' ? requireCheckinSelfie : null]
    );

    res.json(result.rows[0]);
  } catch (err) {
    console.error('Update institution error:', err);
    res.status(500).json({ error: 'Server error' });
  }
};

exports.getAllInstitutions = async (req, res) => {
  try {
    const result = await req.tenantDb.query(`
      SELECT
        i.*,
        COALESCE(sc.staff_count, 0) AS staff_count,
        COALESCE(sc.active_staff_count, 0) AS active_staff_count,
        COALESCE(sc.admin_count, 0) AS admin_count,
        COALESCE(sc.super_admin_count, 0) AS super_admin_count,
        sub.plan_name AS subscription_plan,
        sub.status AS subscription_status,
        sub.trial_end AS subscription_trial_end,
        sub.current_period_end AS subscription_period_end
      FROM institutions i
      LEFT JOIN (
        SELECT
          institution_id,
          COUNT(*) AS staff_count,
          COUNT(*) FILTER (WHERE is_active) AS active_staff_count,
          COUNT(*) FILTER (WHERE role IN ('admin', 'super_admin')) AS admin_count,
          COUNT(*) FILTER (WHERE role = 'super_admin') AS super_admin_count
        FROM staff
        GROUP BY institution_id
      ) sc ON sc.institution_id = i.id
      LEFT JOIN LATERAL (
        SELECT plan_name, status, trial_end, current_period_end
        FROM subscriptions s
        WHERE s.institution_id = i.id
        ORDER BY s.created_at DESC
        LIMIT 1
      ) sub ON true
      ORDER BY i.created_at DESC
    `);
    res.json(result.rows.map(publicInstitution));
  } catch (err) {
    console.error('Get all institutions error:', err);
    res.status(500).json({ error: 'Server error' });
  }
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Institution row for JSON: the logo image is left out (fetch it from /institutions/:id/logo). */
function publicInstitution(row) {
  if (!row) return row;
  const { logo, ...rest } = row;
  return {
    ...rest,
    // Term dates as plain "YYYY-MM-DD" so they never shift by a time zone
    ...('term_start' in row ? { term_start: dayKey(row.term_start) || null, term_end: dayKey(row.term_end) || null } : {}),
    has_logo: Boolean(logo),
    logo_version: row.logo_updated_at ? new Date(row.logo_updated_at).getTime() : null,
  };
}

// The current school term, used by the "This term" report period.
// Send { name, startDate, endDate }, or { clear: true } to remove it.
exports.updateTerm = async (req, res) => {
  try {
    const { name, startDate, endDate, clear } = req.body || {};
    const day = /^\d{4}-\d{2}-\d{2}$/;
    let values = [null, null, null];
    if (!clear) {
      const termName = typeof name === 'string' ? name.trim().slice(0, 60) : '';
      if (!day.test(startDate || '') || !day.test(endDate || '') || Number.isNaN(Date.parse(startDate)) || Number.isNaN(Date.parse(endDate))) {
        return res.status(400).json({ error: 'Enter the first and last day of the term.' });
      }
      if (endDate < startDate) return res.status(400).json({ error: 'The term ends before it starts.' });
      if ((Date.parse(endDate) - Date.parse(startDate)) / 86400000 + 1 > 366) {
        return res.status(400).json({ error: 'A term can be at most one year long.' });
      }
      values = [termName || 'This term', startDate, endDate];
    }
    const result = await req.tenantDb.query(
      `UPDATE institutions SET term_name = $1, term_start = $2, term_end = $3, updated_at = NOW()
       WHERE id = $4 RETURNING term_name, term_start, term_end`,
      [...values, req.user.institution_id]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Institution not found' });
    const row = result.rows[0];
    res.json({ term_name: row.term_name, term_start: dayKey(row.term_start) || null, term_end: dayKey(row.term_end) || null });
  } catch (err) {
    console.error('Update term error:', err);
    res.status(500).json({ error: 'Server error' });
  }
};

// Institution + its stored admin credentials, as returned by createInstitution
async function getCreatedInstitution(id, db) {
  const inst = await db.query('SELECT * FROM institutions WHERE id = $1', [id]);
  if (inst.rows[0]) inst.rows[0] = publicInstitution(inst.rows[0]);
  if (inst.rows.length === 0) return null;
  const creds = await db.query(
    'SELECT admin_staff_id, admin_password FROM institution_admin_credentials WHERE institution_id = $1',
    [id]
  );
  const adminCredentials = creds.rows[0]
    ? { staffId: creds.rows[0].admin_staff_id, password: decryptSafe(creds.rows[0].admin_password) }
    : undefined;
  return { ...inst.rows[0], adminCredentials, alreadyCreated: true };
}

exports.createInstitution = async (req, res) => {
  const client = await pool.connect();
  // Super-admin route: this transaction client needs the RLS bypass flag
  await pool.applyTenantContext(client, { bypass: true }).catch(() => {});
  try {
    const { name, address, city, region, latitude, longitude, geofenceRadius, requestId } = req.body;
    const institutionType = normalizeInstitutionType(req.body.institutionType) || guessInstitutionType(name);

    if (!name || !latitude || !longitude) {
      return res.status(400).json({ error: 'Name, latitude, and longitude are required' });
    }

    // The dashboard sends one requestId per form submission and reuses it on
    // retries (e.g. after a timeout while Render wakes up). Using it as the id
    // makes a repeated request return the first institution instead of a duplicate.
    const id = UUID_PATTERN.test(String(requestId || '')) ? String(requestId).toLowerCase() : uuidv4();
    const existing = await getCreatedInstitution(id, req.tenantDb);
    if (existing) return res.json(existing);

    await client.query('BEGIN');

    // Insert with a freshly generated code; retry on unique violation (up to 5 attempts)
    let created = null;
    let institutionCode = null;
    for (let attempt = 0; attempt < 5 && !created; attempt++) {
      institutionCode = await generateInstitutionCode(req.tenantDb, name);
      try {
        const result = await client.query(
          `INSERT INTO institutions (id, name, institution_code, address, city, region, latitude, longitude, geofence_radius, institution_type)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           RETURNING *`,
          [id, name, institutionCode, address || null, city || null, region || null, latitude, longitude, geofenceRadius || 200, institutionType]
        );
        created = result.rows[0];
      } catch (insertErr) {
        // Unique violation on institution_code → retry with a new code
        if (insertErr.code === '23505' && insertErr.constraint === 'ux_institutions_code') {
          console.warn(`Institution code collision on attempt ${attempt + 1}, retrying...`);
          continue;
        }
        throw insertErr;
      }
    }

    if (!created) {
      await client.query('ROLLBACK');
      return res.status(500).json({ error: 'Failed to generate a unique institution code after multiple attempts' });
    }

    // Ensure code is present (defensive against triggers/DB quirks)
    if (!created.institution_code) {
      const repairCode = await generateInstitutionCode(req.tenantDb, name);
      const upd = await client.query(
        `UPDATE institutions SET institution_code = $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
        [repairCode, id]
      );
      if (upd.rows.length > 0) {
        created = upd.rows[0];
        console.log(`Institution ${id}: code repaired to ${repairCode}`);
      }
    }

    // Create default attendance rules (handle missing member_type column gracefully)
    try {
      await client.query(
        `INSERT INTO attendance_rules (institution_id, member_type)
         VALUES ($1, 'staff')
         ON CONFLICT (institution_id, member_type) DO NOTHING`,
        [id]
      );
    } catch (rulesErr) {
      // Fallback for older schemas without member_type
      if (rulesErr.message.includes('member_type')) {
        await client.query(
          `INSERT INTO attendance_rules (institution_id)
           VALUES ($1)
           ON CONFLICT (institution_id) DO NOTHING`,
          [id]
        ).catch(() => {}); // Ignore if still fails
      }
    }

    // Ensure trial subscription exists
    await ensureTrialSubscription(id, client);

    // Always create initial admin account + store credentials
    const adminCredentials = await createInitialAdminCredentials(id, null, client, created.institution_code);

    await client.query('COMMIT');

    // Return the fully persisted record
    res.status(201).json({ ...created, adminCredentials });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    // A concurrent retry of the same request committed first — return that one
    if (err.code === '23505' && err.constraint === 'institutions_pkey') {
      const existing = await getCreatedInstitution(req.body.requestId, req.tenantDb).catch(() => null);
      if (existing) return res.json(existing);
    }
    console.error('Create institution error:', err);
    const debug = process.env.NODE_ENV !== 'production' ? err.message : undefined;
    res.status(500).json({ error: 'Server error', ...(debug && { debug }) });
  } finally {
    client.release();
  }
};

exports.repairInstitutionCode = async (req, res) => {
  try {
    const { id } = req.params;
    if (!id) return res.status(400).json({ error: 'Institution id is required' });

    const existing = await req.tenantDb.query('SELECT id, name, institution_code FROM institutions WHERE id = $1', [id]);
    if (existing.rows.length === 0) {
      return res.status(404).json({ error: 'Institution not found' });
    }
    if (existing.rows[0].institution_code) {
      return res.json({ message: 'Institution already has a code', institution: existing.rows[0] });
    }

    const code = await generateInstitutionCode(req.tenantDb, existing.rows[0].name);
    const updated = await req.tenantDb.query(
      'UPDATE institutions SET institution_code = $1, updated_at = NOW() WHERE id = $2 RETURNING *',
      [code, id]
    );

    res.json({ message: 'Institution code repaired', institution: updated.rows[0] });
  } catch (err) {
    console.error('Repair institution code error:', err);
    res.status(500).json({ error: 'Server error' });
  }
};

// Super admin: permanently delete an institution and everything that belongs to it
// (staff, attendance, leave, subscriptions, ... all cascade from institutions).
exports.deleteInstitution = async (req, res) => {
  const { id } = req.params;
  const client = await pool.connect();
  // Super-admin route: this transaction client needs the RLS bypass flag
  await pool.applyTenantContext(client, { bypass: true }).catch(() => {});
  try {
    const existing = await client.query(
      `SELECT i.id, i.name, i.institution_code,
              (SELECT COUNT(*) FROM staff s WHERE s.institution_id = i.id) AS staff_count,
              (SELECT COUNT(*) FROM staff s WHERE s.institution_id = i.id AND s.role = 'super_admin') AS super_admin_count
       FROM institutions i WHERE i.id = $1`,
      [id]
    );
    if (existing.rows.length === 0) {
      return res.status(404).json({ error: 'Institution not found' });
    }
    const institution = existing.rows[0];

    // Deleting this would cascade-delete the super admin account(s) themselves
    if (id === req.user.institution_id || parseInt(institution.super_admin_count, 10) > 0) {
      return res.status(400).json({ error: 'This institution holds a super admin account and cannot be deleted' });
    }

    await client.query('BEGIN');
    // leave_requests.reviewed_by has no ON DELETE action; detach reviews this
    // institution's staff made in other institutions so the cascade can't fail.
    await client.query(
      `UPDATE leave_requests SET reviewed_by = NULL
       WHERE institution_id <> $1 AND reviewed_by IN (SELECT id FROM staff WHERE institution_id = $1)`,
      [id]
    );
    await client.query('DELETE FROM institutions WHERE id = $1', [id]);
    await client.query('COMMIT');

    // Log against the super admin's own institution so the entry survives the cascade
    logAudit({
      institutionId: req.user.institution_id,
      action: 'delete_institution',
      entityType: 'institution',
      entityId: id,
      details: { name: institution.name, code: institution.institution_code, staffCount: parseInt(institution.staff_count, 10) },
      performedBy: req.user.id,
      ipAddress: req.ip,
    });

    res.json({ message: `${institution.name} deleted`, id });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Delete institution error:', err);
    if (err.code === '23503') {
      return res.status(409).json({ error: 'Institution still has linked records that block deletion' });
    }
    res.status(500).json({ error: 'Server error' });
  } finally {
    client.release();
  }
};

exports.getSubscriptionStatus = async (req, res) => {
  try {
    await ensureTrialSubscription(req.user.institution_id);
    const subscription = await getCurrentSubscription(req.user.institution_id);
    res.json({ subscription: buildSubscriptionSnapshot(subscription) });
  } catch (err) {
    console.error('Get subscription status error:', err);
    res.status(500).json({ error: 'Server error' });
  }
};

const axios = require('axios');

async function countActiveStaff(db, institutionId) {
  const result = await db.query(
    "SELECT COUNT(*) FROM staff WHERE institution_id = $1 AND is_active = true AND member_type = 'staff'",
    [institutionId]
  );
  return parseInt(result.rows[0].count, 10);
}

// Prices this institution can pay, based on its active staff count
exports.getSubscriptionPlans = async (req, res) => {
  try {
    const staffCount = await countActiveStaff(req.tenantDb, req.user.institution_id);
    res.json({ staffCount, ...getPlansForStaffCount(staffCount) });
  } catch (err) {
    console.error('Get subscription plans error:', err);
    res.status(500).json({ error: 'Server error' });
  }
};

exports.activateSubscription = async (req, res) => {
  try {
    const { planId, paymentReference } = req.body;
    let { planName, durationDays } = req.body;
    let expectedPayment = null;

    if (paymentReference) {
      // Each Paystack payment can activate a subscription only once
      const used = await req.tenantDb.query('SELECT id FROM subscriptions WHERE payment_reference = $1 LIMIT 1', [paymentReference]);
      if (used.rows.length > 0) {
        return res.status(409).json({ error: 'This payment has already been used to activate a subscription' });
      }

      // Paid activation: the plan, duration and price come from the server's price list
      const staffCount = await countActiveStaff(req.tenantDb, req.user.institution_id);
      const plan = getPlan(staffCount, planId);
      if (!plan) {
        return res.status(400).json({ error: 'Unknown plan — choose Monthly, Per Term or Yearly' });
      }
      planName = `${getPlansForStaffCount(staffCount).tier.name} — ${plan.name}`;
      durationDays = plan.days;
      expectedPayment = { amountPesewas: plan.amount * 100, currency: CURRENCY };
    } else if (req.user.role !== 'super_admin') {
      // Without a payment, only the super admin may activate (e.g. a mobile money payment received manually)
      return res.status(400).json({ error: 'A payment reference is required to activate a subscription' });
    }

    const days = parseInt(durationDays || '30', 10);

    if (!Number.isFinite(days) || days < 1 || days > 366) {
      return res.status(400).json({ error: 'durationDays must be between 1 and 366' });
    }

    // If a paymentReference is provided, verify it with Paystack using secret key
    if (paymentReference) {
      const secret = process.env.PAYSTACK_SECRET_KEY;
      if (!secret) {
        return res.status(500).json({ error: 'Payment verification not configured on server' });
      }

      try {
        const verifyRes = await axios.get(`https://api.paystack.co/transaction/verify/${encodeURIComponent(paymentReference)}`, {
          headers: { Authorization: `Bearer ${secret}` },
          timeout: 15000,
        });
        const tx = verifyRes.data && verifyRes.data.data;
        if (!tx || tx.status !== 'success') {
          return res.status(400).json({ error: 'Payment not verified or failed' });
        }
        // A successful payment is not enough: it must be in cedis and cover the plan's price
        const { amountPesewas, currency } = expectedPayment;
        if (String(tx.currency).toUpperCase() !== currency || Number(tx.amount) < amountPesewas) {
          console.error('Paystack amount mismatch:', { reference: paymentReference, paid: tx.amount, currency: tx.currency, expected: amountPesewas });
          return res.status(400).json({ error: `Payment amount does not match the plan price (GHS ${amountPesewas / 100})` });
        }
      } catch (verErr) {
        console.error('Paystack verify error:', verErr?.response?.data || verErr.message || verErr);
        return res.status(400).json({ error: 'Failed to verify payment reference' });
      }
    }

    const result = await req.tenantDb.query(
      `INSERT INTO subscriptions (institution_id, plan_name, status, trial_start, trial_end, current_period_end, payment_reference)
       VALUES ($1, $2, 'active', NULL, NULL, NOW() + ($3 || ' days')::INTERVAL, $4)
       RETURNING id, plan_name, status, trial_start, trial_end, current_period_end, payment_reference`,
      [req.user.institution_id, planName || 'paid_plan', String(days), paymentReference || null]
    );

    res.json({
      message: 'Subscription activated',
      subscription: buildSubscriptionSnapshot(result.rows[0]),
    });
  } catch (err) {
    console.error('Activate subscription error:', err);
    res.status(500).json({ error: 'Server error' });
  }
};

// Super admin: add days to an institution's trial (or to its paid plan if it is paying).
// Days are added on top of whatever time is left, so an expired trial restarts from today.
exports.extendTrial = async (req, res) => {
  const { id } = req.params;
  if (!UUID_PATTERN.test(String(id || ''))) {
    return res.status(400).json({ error: 'Invalid institution id' });
  }
  const days = Number(req.body.days);
  if (!Number.isInteger(days) || days < 1 || days > 365) {
    return res.status(400).json({ error: 'Days must be a whole number between 1 and 365' });
  }

  try {
    const db = req.tenantDb;
    const inst = await db.query('SELECT id, name, institution_code FROM institutions WHERE id = $1', [id]);
    if (inst.rows.length === 0) {
      return res.status(404).json({ error: 'Institution not found' });
    }

    await ensureTrialSubscription(id, db);
    const before = await getCurrentSubscription(id, db);
    const isPaying = before.status === 'active';

    const updated = await db.query(
      isPaying
        ? `UPDATE subscriptions
           SET current_period_end = GREATEST(COALESCE(current_period_end, NOW()), NOW()) + ($1 || ' days')::INTERVAL,
               updated_at = NOW()
           WHERE id = $2
           RETURNING id, plan_name, status, trial_start, trial_end, current_period_end, payment_reference`
        : `UPDATE subscriptions
           SET status = 'trialing',
               trial_end = GREATEST(COALESCE(trial_end, NOW()), NOW()) + ($1 || ' days')::INTERVAL,
               updated_at = NOW()
           WHERE id = $2
           RETURNING id, plan_name, status, trial_start, trial_end, current_period_end, payment_reference`,
      [String(days), before.id]
    );
    const sub = updated.rows[0];

    logAudit({
      institutionId: req.user.institution_id,
      action: isPaying ? 'extend_subscription' : 'extend_trial',
      entityType: 'institution',
      entityId: id,
      details: {
        name: inst.rows[0].name,
        code: inst.rows[0].institution_code,
        days,
        previousStatus: before.status,
        previousEnd: isPaying ? before.current_period_end : before.trial_end,
        newEnd: isPaying ? sub.current_period_end : sub.trial_end,
      },
      performedBy: req.user.id,
      ipAddress: req.ip,
    });

    res.json({
      message: `${inst.rows[0].name}: ${isPaying ? 'plan' : 'trial'} extended by ${days} day(s)`,
      subscription: buildSubscriptionSnapshot(sub),
    });
  } catch (err) {
    console.error('Extend trial error:', err);
    res.status(500).json({ error: 'Server error' });
  }
};

exports.getAttendanceRules = async (req, res) => {
  try {
    const result = await req.tenantDb.query(
      "SELECT * FROM attendance_rules WHERE institution_id = $1 AND member_type = 'staff'",
      [req.user.institution_id]
    );
    res.json(result.rows[0] || {});
  } catch (err) {
    console.error('Get attendance rules error:', err);
    res.status(500).json({ error: 'Server error' });
  }
};

exports.updateAttendanceRules = async (req, res) => {
  try {
    const { workStartTime, workEndTime, lateThresholdMinutes, earlyDepartureMinutes, workingDays, overtimeMultiplier } = req.body;
    const institutionId = req.user.institution_id;

    const multiplierValue = overtimeMultiplier === undefined || overtimeMultiplier === null
      ? null
      : Math.max(1, Math.min(3, parseFloat(overtimeMultiplier)));

    const result = await req.tenantDb.query(
      `UPDATE attendance_rules SET
        work_start_time = COALESCE($1, work_start_time),
        work_end_time = COALESCE($2, work_end_time),
        late_threshold_minutes = COALESCE($3, late_threshold_minutes),
        early_departure_minutes = COALESCE($4, early_departure_minutes),
        working_days = COALESCE($5, working_days),
        overtime_multiplier = COALESCE($6, overtime_multiplier),
        updated_at = NOW()
       WHERE institution_id = $7 AND member_type = 'staff'
       RETURNING *`,
      [workStartTime, workEndTime, lateThresholdMinutes, earlyDepartureMinutes, workingDays, multiplierValue, institutionId]
    );

    // A new start time or late threshold applies at once to everyone who has
    // already signed in today (same rule as sign-in: late once past start +
    // threshold). Earlier days are left alone so past reports don't change.
    const relabelled = await req.tenantDb.query(
      `UPDATE attendance_records ar
          SET is_late = ar.check_in_time > ar.date + r.work_start_time
                        + make_interval(mins => COALESCE(r.late_threshold_minutes, 0))
         FROM attendance_rules r, staff s
        WHERE r.institution_id = $1 AND r.member_type = 'staff'
          AND ar.institution_id = $1 AND ar.date = CURRENT_DATE
          AND s.id = ar.staff_uuid AND s.member_type = 'staff'
          AND r.work_start_time IS NOT NULL
          AND ar.is_late IS DISTINCT FROM (ar.check_in_time > ar.date + r.work_start_time
                        + make_interval(mins => COALESCE(r.late_threshold_minutes, 0)))
        RETURNING ar.is_late`,
      [institutionId]
    );
    const nowLate = relabelled.rows.filter((row) => row.is_late).length;

    res.json({
      ...result.rows[0],
      todayRelabelled: { nowLate, nowOnTime: relabelled.rows.length - nowLate },
    });
  } catch (err) {
    console.error('Update attendance rules error:', err);
    res.status(500).json({ error: 'Server error' });
  }
};

exports.getInstitutionQR = async (req, res) => {
  try {
    const result = await req.tenantDb.query(
      'SELECT * FROM institutions WHERE id = $1',
      [req.user.institution_id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Institution not found' });
    }

    const institution = result.rows[0];
    const qrCode = await generateInstitutionQR(institution);

    res.json({
      qrCode,
      institutionName: institution.name,
      institutionId: institution.id,
      hasRotationToken: Boolean(institution.qr_rotation_token),
      rotatedAt: institution.qr_rotated_at || null,
    });
  } catch (err) {
    console.error('Get institution QR error:', err);
    res.status(500).json({ error: 'Server error' });
  }
};

// Admin: rotate the entrance QR. A new rotation token is issued, so any
// previously printed/sign-posted QR (or a photo of it) stops being accepted.
// The endpoint returns the fresh QR plus the print-ready message.
exports.rotateInstitutionQR = async (req, res) => {
  try {
    const token = crypto.randomBytes(24).toString('hex');
    const result = await req.tenantDb.query(
      `UPDATE institutions
       SET qr_rotation_token = $1, qr_rotated_at = NOW(), updated_at = NOW()
       WHERE id = $2
       RETURNING id, name, qr_rotated_at`,
      [token, req.user.institution_id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Institution not found' });
    }

    const institution = { ...result.rows[0], qr_rotation_token: token };
    const qrCode = await generateInstitutionQR(institution);

    await logAudit({
      institutionId: req.user.institution_id,
      action: 'rotate_institution_qr',
      entityType: 'institution',
      entityId: institution.id,
      details: { rotatedAt: institution.qr_rotated_at },
      performedBy: req.user.id,
      ipAddress: req.ip,
    });

    res.json({
      qrCode,
      institutionName: institution.name,
      institutionId: institution.id,
      rotatedAt: institution.qr_rotated_at,
      message: 'Entrance QR rotated — old prints are no longer valid. Reprint and replace the sign.',
    });
  } catch (err) {
    console.error('Rotate institution QR error:', err);
    res.status(500).json({ error: 'Server error' });
  }
};

// Super admin: decrypt and return the stored admin credentials for an
// institution (password, admin staff ID and institution code). Every
// retrieval is audit-logged.
exports.getAdminCredentials = async (req, res) => {
  try {
    const { id } = req.params;
    const inst = await req.tenantDb.query(
      'SELECT id, name, institution_code FROM institutions WHERE id = $1',
      [id]
    );
    if (inst.rows.length === 0) {
      return res.status(404).json({ error: 'Institution not found' });
    }

    const creds = await req.tenantDb.query(
      'SELECT admin_staff_id, admin_password, updated_at FROM institution_admin_credentials WHERE institution_id = $1',
      [id]
    );
    if (creds.rows.length === 0) {
      return res.status(404).json({ error: 'No stored admin credentials for this institution' });
    }

    await logAudit({
      institutionId: req.user.institution_id,
      action: 'view_admin_credentials',
      entityType: 'institution',
      entityId: id,
      details: { adminStaffId: creds.rows[0].admin_staff_id },
      performedBy: req.user.id,
      ipAddress: req.ip,
    });

    const storedPassword = decryptSafe(creds.rows[0].admin_password);

    res.json({
      institution: inst.rows[0],
      credentials: {
        staffId: creds.rows[0].admin_staff_id,
        password: storedPassword,
        passwordUnavailable: storedPassword === null,
        passwordUnavailableHint: storedPassword === null
          ? 'This password was stored under a previous server key. Generate new credentials to replace it.'
          : null,
      },
      updatedAt: creds.rows[0].updated_at,
    });
  } catch (err) {
    console.error('Get admin credentials error:', err);
    res.status(500).json({ error: 'Server error' });
  }
};

// Super admin: decrypted admin credentials (password, admin ID, institution
// code) for EVERY institution in one call. Each row retrieval is audit-logged.
exports.getAllAdminCredentials = async (req, res) => {
  try {
    const rows = await req.tenantDb.query(
      `SELECT i.id AS institution_id, i.name AS institution_name, i.institution_code,
              c.admin_staff_id, c.admin_password, c.updated_at
       FROM institutions i
       LEFT JOIN institution_admin_credentials c ON c.institution_id = i.id
       ORDER BY i.created_at DESC`
    );

    await logAudit({
      institutionId: req.user.institution_id,
      action: 'view_all_admin_credentials',
      entityType: 'institution',
      entityId: null,
      details: { count: rows.rows.length },
      performedBy: req.user.id,
      ipAddress: req.ip,
    });

    res.json(rows.rows.map((row) => {
      const password = row.admin_password ? decryptSafe(row.admin_password) : null;
      return {
        institutionId: row.institution_id,
        name: row.institution_name,
        code: row.institution_code,
        adminStaffId: row.admin_staff_id || null,
        adminPassword: password,
        passwordUnavailable: Boolean(row.admin_password) && password === null,
        updatedAt: row.updated_at || null,
      };
    }));
  } catch (err) {
    console.error('Get all admin credentials error:', err);
    res.status(500).json({ error: 'Server error' });
  }
};

// Super admin: create (if missing) or reset the admin credentials for an institution
exports.createOrResetAdminCredentials = async (req, res) => {
  try {
    const { id } = req.params;
    const inst = await req.tenantDb.query(
      'SELECT id, name, institution_code FROM institutions WHERE id = $1',
      [id]
    );
    if (inst.rows.length === 0) {
      return res.status(404).json({ error: 'Institution not found' });
    }

    const existing = await req.tenantDb.query(
      "SELECT id, staff_id FROM staff WHERE institution_id = $1 AND role IN ('admin','super_admin') ORDER BY created_at LIMIT 1",
      [id]
    );

    const rawPassword = crypto.randomBytes(4).toString('hex');
    const passwordHash = await bcrypt.hash(rawPassword, 12);
    let staffId;

    if (existing.rows.length > 0) {
      staffId = existing.rows[0].staff_id;
      // A reset also logs the admin out on every computer
      await req.tenantDb.query(
        'UPDATE staff SET password_hash = $1, token_version = token_version + 1, updated_at = NOW() WHERE id = $2',
        [passwordHash, existing.rows[0].id]
      );
      await storeAdminCredentials(id, staffId, rawPassword, req.tenantDb);
    } else {
      const created = await createInitialAdminCredentials(id, rawPassword, req.tenantDb);
      staffId = created.staffId;
    }

    res.json({
      message: existing.rows.length > 0 ? 'Admin password reset' : 'Admin account created',
      credentials: { staffId, password: rawPassword },
    });
  } catch (err) {
    console.error('Create/reset admin credentials error:', err);
    if (err.code === '23505') return res.status(409).json({ error: 'Staff ID already exists — try again' });
    res.status(500).json({ error: 'Server error' });
  }
};

// ---- Staff IDs: school initials + number (RSS001) ----
const { initialsFor, normalizePrefix, prefixFor, nextStaffId, renumberStaff, hasPrefix } = require('../utils/staffIds');

async function staffIdSummary(db, institutionId) {
  const inst = await db.query('SELECT name, staff_id_prefix FROM institutions WHERE id = $1', [institutionId]);
  const row = inst.rows[0] || {};
  const prefix = await prefixFor(db, institutionId);
  const staff = await db.query(
    `SELECT staff_id FROM staff WHERE institution_id = $1 AND member_type = 'staff' AND role = 'staff'`,
    [institutionId]
  );
  return {
    prefix,
    suggested: initialsFor(row.name),
    custom: Boolean(normalizePrefix(row.staff_id_prefix)),
    nextId: await nextStaffId(db, institutionId),
    staffCount: staff.rows.length,
    notFollowing: staff.rows.filter((s) => !hasPrefix(s.staff_id, prefix)).length,
  };
}

/** Admin: the school's staff ID pattern and how many staff follow it. */
exports.getStaffIdSettings = async (req, res) => {
  try {
    res.json(await staffIdSummary(req.tenantDb, req.user.institution_id));
  } catch (err) {
    console.error('Get staff ID settings error:', err);
    res.status(500).json({ error: 'Server error' });
  }
};

/**
 * Admin: set the initials and give staff new IDs.
 * body: { prefix: 'RSS', renumber: 'all' | 'missing' | 'none' }
 * Old IDs keep working for login and printed QR cards.
 */
exports.updateStaffIdSettings = async (req, res) => {
  const db = req.tenantDb;
  const institutionId = req.user.institution_id;
  const prefix = normalizePrefix(req.body?.prefix);
  const mode = ['all', 'missing', 'none'].includes(req.body?.renumber) ? req.body.renumber : 'missing';
  if (!prefix) return res.status(400).json({ error: 'Initials must be 2 to 5 letters, e.g. RSS' });

  try {
    await db.query('BEGIN');
    await db.query('UPDATE institutions SET staff_id_prefix = $2, updated_at = NOW() WHERE id = $1', [institutionId, prefix]);
    const changes = mode === 'none' ? [] : await renumberStaff(db, institutionId, { mode, prefix });
    await db.query('COMMIT');
    res.json({ ...(await staffIdSummary(db, institutionId)), changed: changes.length, changes: changes.slice(0, 500) });
  } catch (err) {
    await db.query('ROLLBACK').catch(() => {});
    console.error('Update staff ID settings error:', err);
    res.status(500).json({ error: 'Server error' });
  }
};

// ---- Institution logo ----
const { normalizeLogo } = require('../utils/logo');

/** Admin: upload a new logo. body: { image: <data URL or base64> } */
exports.uploadLogo = async (req, res) => {
  try {
    const png = await normalizeLogo(req.body?.image);
    const r = await req.tenantDb.query(
      'UPDATE institutions SET logo = $2, logo_updated_at = NOW(), updated_at = NOW() WHERE id = $1 RETURNING logo_updated_at',
      [req.user.institution_id, png]
    );
    res.json({ message: 'Logo updated', hasLogo: true, logoVersion: new Date(r.rows[0].logo_updated_at).getTime() });
  } catch (err) {
    if (err.status === 400) return res.status(400).json({ error: err.message });
    console.error('Upload logo error:', err);
    res.status(500).json({ error: 'Server error' });
  }
};

/** Admin: remove the logo. */
exports.deleteLogo = async (req, res) => {
  try {
    await req.tenantDb.query(
      'UPDATE institutions SET logo = NULL, logo_updated_at = NOW(), updated_at = NOW() WHERE id = $1',
      [req.user.institution_id]
    );
    res.json({ message: 'Logo removed', hasLogo: false });
  } catch (err) {
    console.error('Delete logo error:', err);
    res.status(500).json({ error: 'Server error' });
  }
};

/**
 * Public: the logo image, so <img> tags, the phone app and printouts can show
 * it without a login. Logos aren't secret; the institution id is a UUID.
 * Browsers re-check it each time (cheap 304), so a new logo shows at once.
 */
exports.getLogo = async (req, res) => {
  const { id } = req.params;
  if (!UUID_PATTERN.test(String(id))) return res.status(404).end();
  try {
    const row = await pool.withSystemContext(async (client) => (
      await client.query('SELECT logo, logo_updated_at FROM institutions WHERE id = $1', [id])
    ).rows[0]);
    if (!row?.logo) return res.status(404).end();
    const etag = `"logo-${new Date(row.logo_updated_at || 0).getTime()}"`;
    res.set('Cache-Control', 'public, no-cache');
    res.set('ETag', etag);
    res.set('Cross-Origin-Resource-Policy', 'cross-origin');
    if (req.headers['if-none-match'] === etag) return res.status(304).end();
    res.type('png').send(row.logo);
  } catch (err) {
    console.error('Get logo error:', err);
    res.status(500).end();
  }
};

/** Super admin: mark an institution as a school or a business (schools don't use leave). */
exports.setInstitutionType = async (req, res) => {
  const { id } = req.params;
  const type = normalizeInstitutionType(req.body?.type);
  if (!UUID_PATTERN.test(String(id))) return res.status(404).json({ error: 'Institution not found' });
  if (!type) return res.status(400).json({ error: 'Type must be "school" or "business"' });
  try {
    const r = await req.tenantDb.query(
      'UPDATE institutions SET institution_type = $2, updated_at = NOW() WHERE id = $1 RETURNING id, name, institution_type',
      [id, type]
    );
    if (!r.rows.length) return res.status(404).json({ error: 'Institution not found' });
    res.json({ id, type, leaveEnabled: leaveEnabledFor(type), message: `${r.rows[0].name} is now a ${type}` });
  } catch (err) {
    console.error('Set institution type error:', err);
    res.status(500).json({ error: 'Server error' });
  }
};
