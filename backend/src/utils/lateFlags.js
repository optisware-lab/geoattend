/**
 * Brings today's late / on-time marks in line with the institution's current
 * attendance rules (same rule as sign-in: late once past start time + late
 * threshold). Runs when the rules are saved and when today's attendance is
 * loaded, so a changed threshold shows at once for people already signed in.
 * Only rows whose mark actually changes are written. Earlier days are left
 * alone so past reports don't change.
 *
 * Returns { nowLate, nowOnTime }: how many marks changed each way.
 */
async function relabelTodayLate(db, institutionId) {
  const { rows } = await db.query(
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
  const nowLate = rows.filter((row) => row.is_late).length;
  return { nowLate, nowOnTime: rows.length - nowLate };
}

module.exports = { relabelTodayLate };
