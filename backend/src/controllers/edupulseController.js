const pool = require('../config/database');
const { readTicket, readStaffList } = require('../utils/edupulse');
const { nextStaffId } = require('../utils/staffIds');
const { formatName } = require('../utils/names');
const { normalizeGender } = require('../utils/gender');
const { logAudit } = require('../middleware/audit');
const { getInstitutionByCode } = require('../services/subscriptionService');
const { sendServerError } = require('../utils/serverError');
const { buildAuthPayload, getStaffWithInstitution, logDevice, findDuplicateSignup } = require('./authController');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function refuse(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

/** The school, by its GeoAttend ID or its school code (RSS). */
async function findInstitution(value) {
  const found = UUID_RE.test(value)
    ? (await pool.query('SELECT id FROM institutions WHERE id = $1', [value])).rows[0]
    : await getInstitutionByCode(value);
  if (!found) throw refuse(404, 'This school is not connected to GeoAttend yet. Ask the EduPulse team to check its GeoAttend code.');
  return found.id;
}

/** A ticket works once, even if the link is copied. */
async function useOnce(ticketId) {
  const used = await pool.query(
    'INSERT INTO edupulse_tickets (id) VALUES ($1) ON CONFLICT (id) DO NOTHING RETURNING id',
    [ticketId]
  );
  if (used.rowCount === 0) throw refuse(401, 'This link was already used. Go back to EduPulse and press the button again.');
  pool.query("DELETE FROM edupulse_tickets WHERE used_at < NOW() - INTERVAL '1 day'").catch(() => {});
}

/** The account already joined to this EduPulse person, or one with the same email to join now. */
async function findAccount(ticket, institutionId) {
  const joined = await pool.query('SELECT * FROM staff WHERE edupulse_user_id = $1', [ticket.userId]);
  if (joined.rows[0]) {
    if (joined.rows[0].institution_id !== institutionId) {
      throw refuse(409, 'Your GeoAttend account belongs to another school. Please ask your admin.');
    }
    return joined.rows[0];
  }

  const same = await pool.query(
    `SELECT * FROM staff WHERE institution_id = $1 AND LOWER(TRIM(email)) = $2 AND member_type = 'staff'`,
    [institutionId, ticket.email]
  );
  if (same.rows.length > 1) {
    throw refuse(409, 'Two GeoAttend accounts use your email address. Ask your admin to remove one of them.');
  }
  const account = same.rows[0];
  if (!account) return null;
  // Joined to someone else who still works here
  if (account.edupulse_user_id && !account.edupulse_blocked) {
    throw refuse(409, 'Your email address is on another person\'s GeoAttend account. Please ask your admin.');
  }
  return account;
}

async function createAccount(ticket, institutionId) {
  const dup = await findDuplicateSignup(institutionId, { phone: ticket.phone });
  if (dup) {
    throw refuse(409, 'Your phone number is on a GeoAttend account with a different email address. Ask your admin to put the same email on both, then try again.');
  }
  const staffId = await nextStaffId(pool, institutionId);
  const created = await pool.query(
    `INSERT INTO staff (institution_id, staff_id, first_name, last_name, email, phone, department, position,
                        qr_code_data, role, member_type, gender, edupulse_user_id, edupulse_school_id, edupulse_admin,
                        counts_in_attendance)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'staff', $11, $12, $13, $14, $15)
     RETURNING id`,
    [institutionId, staffId, formatName(ticket.firstName), formatName(ticket.lastName), ticket.email,
     ticket.phone || null, ticket.department || null, ticket.position || null, `STAFF-${institutionId}-${staffId}`,
     ticket.admin ? 'admin' : 'staff', normalizeGender(ticket.gender) || null, ticket.userId, ticket.school, ticket.admin,
     // Someone who only opened the dashboard isn't marked absent every day
     ticket.page === 'staff']
  );
  logAudit({
    institutionId, action: 'edupulse_signup', entityType: 'staff', entityId: created.rows[0].id,
    details: { staffId, email: ticket.email, admin: ticket.admin }, performedBy: created.rows[0].id,
  });
  return created.rows[0].id;
}

/**
 * Joins an existing account to the EduPulse person and settles its role.
 * Only a school admin in EduPulse ever gets an admin account here: a teacher
 * whose email happens to match one is refused, not let in as an admin.
 */
async function joinAccount(account, ticket) {
  if (account.role === 'super_admin') throw refuse(403, 'This account can only be used from the GeoAttend login page.');
  if (!account.is_active && !account.edupulse_blocked) {
    throw refuse(403, 'Your GeoAttend account has been switched off. Please ask your admin.');
  }
  let { role } = account;
  let madeAdmin = account.edupulse_admin;
  if (ticket.admin && role !== 'admin') {
    role = 'admin';
    madeAdmin = true;
  } else if (!ticket.admin && role === 'admin') {
    if (!madeAdmin) throw refuse(403, 'This email belongs to a GeoAttend admin. Log in on the GeoAttend page with the Admin ID instead.');
    role = 'staff';
    madeAdmin = false;
  }
  await pool.query(
    `UPDATE staff SET edupulse_user_id = $2, edupulse_school_id = $3, edupulse_admin = $4, role = $5,
            is_active = true, edupulse_blocked = false, updated_at = NOW()
     WHERE id = $1`,
    [account.id, ticket.userId, ticket.school, madeAdmin, role]
  );
  if (account.edupulse_user_id !== ticket.userId || account.role !== role) {
    logAudit({
      institutionId: account.institution_id, action: 'edupulse_linked', entityType: 'staff', entityId: account.id,
      details: { staffId: account.staff_id, role, before: account.role }, performedBy: account.id,
    });
  }
  return account.id;
}

/** POST /auth/edupulse { ticket }: signs in the person EduPulse vouches for. */
exports.signIn = async (req, res) => {
  try {
    const ticket = readTicket(req.body.ticket);
    const institutionId = await findInstitution(ticket.institution);
    await useOnce(ticket.id);

    let id;
    for (let attempt = 0; !id; attempt += 1) {
      const account = await findAccount(ticket, institutionId);
      try {
        id = account ? await joinAccount(account, ticket) : await createAccount(ticket, institutionId);
      } catch (err) {
        // Two people (or two taps) at once took the same staff ID or account: look again
        if (err.code !== '23505' || attempt >= 4) throw err;
      }
    }

    const staff = await getStaffWithInstitution(id);
    const { deviceId, deviceModel, osVersion } = req.body;
    logDevice(staff.id, { deviceId, deviceModel, osVersion }, 'edupulse_login', req.ip);
    res.json(await buildAuthPayload(staff, null, { dashboard: ticket.page === 'admin' }));
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    sendServerError(res, 'edupulse-sign-in', err, req);
  }
};

/**
 * POST /auth/edupulse/staff-list { list }: from EduPulse's server whenever
 * staff change, and every hour. People who left are logged out and can't check
 * in; anyone this blocked is let back in when EduPulse lists them again.
 * Accounts that never came from EduPulse are only touched when a person who
 * left has the same email, and never if they are an admin.
 */
exports.staffList = async (req, res) => {
  try {
    const { institution, school, allowed, admins, leftEmails } = readStaffList(req.body.list);
    if (!school || !allowed.length || !admins.length) throw refuse(400, 'The staff list is empty.');
    const institutionId = await findInstitution(institution);

    const back = await pool.query(
      `UPDATE staff SET is_active = true, edupulse_blocked = false, updated_at = NOW()
       WHERE institution_id = $1 AND edupulse_school_id = $2 AND edupulse_blocked
         AND (edupulse_user_id = ANY($3) OR (edupulse_user_id IS NULL AND NOT (LOWER(TRIM(email)) = ANY($4))))
       RETURNING id`,
      [institutionId, school, allowed, leftEmails]
    );
    const blocked = await pool.query(
      `UPDATE staff SET is_active = false, edupulse_blocked = true, edupulse_school_id = $2, updated_at = NOW()
       WHERE institution_id = $1 AND is_active AND role <> 'super_admin'
         AND ((edupulse_school_id = $2 AND edupulse_user_id IS NOT NULL AND NOT (edupulse_user_id = ANY($3)))
           OR (edupulse_user_id IS NULL AND role = 'staff' AND LOWER(TRIM(email)) = ANY($4)))
       RETURNING id, staff_id`,
      [institutionId, school, allowed, leftEmails]
    );
    const demoted = await pool.query(
      `UPDATE staff SET role = 'staff', edupulse_admin = false, updated_at = NOW()
       WHERE institution_id = $1 AND edupulse_school_id = $2 AND edupulse_admin AND role = 'admin'
         AND NOT (edupulse_user_id = ANY($3))
       RETURNING id`,
      [institutionId, school, admins]
    );
    for (const row of blocked.rows) {
      logAudit({
        institutionId, action: 'edupulse_blocked', entityType: 'staff', entityId: row.id,
        details: { staffId: row.staff_id, reason: 'Left the school in EduPulse' }, performedBy: 'EduPulse', ipAddress: req.ip,
      });
    }
    res.json({ blocked: blocked.rowCount, restored: back.rowCount, demoted: demoted.rowCount });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    sendServerError(res, 'edupulse-staff-list', err, req);
  }
};
