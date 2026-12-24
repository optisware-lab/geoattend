require('dotenv').config();

const migration = `
-- Enable UUID extension
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Institutions table
CREATE TABLE IF NOT EXISTS institutions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name VARCHAR(255) NOT NULL,
  institution_code VARCHAR(30) UNIQUE,
  address TEXT,
  city VARCHAR(100),
  region VARCHAR(100),
  latitude DECIMAL(10, 8) NOT NULL,
  longitude DECIMAL(11, 8) NOT NULL,
  geofence_radius INTEGER NOT NULL DEFAULT 200,
  timezone VARCHAR(50) DEFAULT 'Africa/Accra',
  logo_url TEXT,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);

-- Backfill institution codes for existing rows
UPDATE institutions
SET institution_code = UPPER('INST-' || SUBSTRING(REPLACE(id::text, '-', '') FROM 1 FOR 6))
WHERE institution_code IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS ux_institutions_code ON institutions(institution_code);

-- Staff table
CREATE TABLE IF NOT EXISTS staff (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  staff_id VARCHAR(50) NOT NULL,
  first_name VARCHAR(100) NOT NULL,
  last_name VARCHAR(100) NOT NULL,
  email VARCHAR(255),
  phone VARCHAR(20),
  department VARCHAR(100),
  position VARCHAR(100),
  password_hash VARCHAR(255) NOT NULL,
  qr_code_data VARCHAR(255) UNIQUE,
  profile_photo_url TEXT,
  role VARCHAR(20) DEFAULT 'staff' CHECK (role IN ('staff', 'admin', 'super_admin')),
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW(),
  UNIQUE(institution_id, staff_id)
);

-- Attendance records table
CREATE TABLE IF NOT EXISTS attendance_records (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  staff_uuid UUID NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  check_in_time TIMESTAMP NOT NULL,
  check_out_time TIMESTAMP,
  check_in_latitude DECIMAL(10, 8),
  check_in_longitude DECIMAL(11, 8),
  check_out_latitude DECIMAL(10, 8),
  check_out_longitude DECIMAL(11, 8),
  check_in_method VARCHAR(20) NOT NULL CHECK (check_in_method IN ('gps', 'qr_code', 'nfc', 'manual')),
  check_out_method VARCHAR(20) CHECK (check_out_method IN ('gps', 'qr_code', 'nfc', 'manual')),
  device_id VARCHAR(255),
  is_late BOOLEAN DEFAULT false,
  is_within_geofence BOOLEAN DEFAULT true,
  notes TEXT,
  date DATE NOT NULL,
  created_at TIMESTAMP DEFAULT NOW()
);

-- Subscriptions table (trial and paid access control)
CREATE TABLE IF NOT EXISTS subscriptions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  plan_name VARCHAR(100) NOT NULL DEFAULT 'trial',
  status VARCHAR(20) NOT NULL DEFAULT 'trialing' CHECK (status IN ('trialing', 'active', 'past_due', 'cancelled')),
  trial_start TIMESTAMP,
  trial_end TIMESTAMP,
  current_period_end TIMESTAMP,
  payment_reference VARCHAR(255),
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_subscriptions_institution ON subscriptions(institution_id);
CREATE INDEX IF NOT EXISTS idx_subscriptions_status ON subscriptions(status);

-- Ensure every institution has at least one subscription row (default trial)
INSERT INTO subscriptions (institution_id, plan_name, status, trial_start, trial_end)
SELECT i.id, 'trial', 'trialing', NOW(), NOW() + INTERVAL '30 days'
FROM institutions i
WHERE NOT EXISTS (
  SELECT 1 FROM subscriptions s WHERE s.institution_id = i.id
);

-- Attendance rules table
CREATE TABLE IF NOT EXISTS attendance_rules (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  member_type VARCHAR(20) NOT NULL DEFAULT 'staff',
  work_start_time TIME NOT NULL DEFAULT '08:00:00',
  work_end_time TIME NOT NULL DEFAULT '17:00:00',
  late_threshold_minutes INTEGER DEFAULT 15,
  early_departure_minutes INTEGER DEFAULT 30,
  working_days INTEGER[] DEFAULT '{1,2,3,4,5}',
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);

-- Ensure one rules row per institution + member_type
CREATE UNIQUE INDEX IF NOT EXISTS ux_attendance_rules_institution_member_type
  ON attendance_rules(institution_id, member_type);

-- Device log table
CREATE TABLE IF NOT EXISTS device_logs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  staff_uuid UUID NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  device_id VARCHAR(255) NOT NULL,
  device_model VARCHAR(255),
  os_version VARCHAR(255),
  app_version VARCHAR(20),
  action VARCHAR(50) NOT NULL,
  ip_address VARCHAR(45),
  timestamp TIMESTAMP DEFAULT NOW()
);

-- Google sign-in: accounts created with Google have no password
ALTER TABLE staff ADD COLUMN IF NOT EXISTS google_id VARCHAR(255) UNIQUE;

-- Staff gender: 'male' | 'female' | NULL (not set yet)
ALTER TABLE staff ADD COLUMN IF NOT EXISTS gender VARCHAR(10);

-- Staff IDs start with the school's initials (RSS001); old IDs still log in
ALTER TABLE institutions ADD COLUMN IF NOT EXISTS staff_id_prefix VARCHAR(10);

-- Institution logo (PNG, max 512 px), shown in the apps and on reports
ALTER TABLE institutions ADD COLUMN IF NOT EXISTS logo BYTEA;
ALTER TABLE institutions ADD COLUMN IF NOT EXISTS logo_updated_at TIMESTAMP;
ALTER TABLE staff ADD COLUMN IF NOT EXISTS legacy_staff_ids TEXT[] NOT NULL DEFAULT '{}';

-- Accounts that aren't real staff (built-in admin login, vendor account) are left out of attendance
ALTER TABLE staff ADD COLUMN IF NOT EXISTS counts_in_attendance BOOLEAN NOT NULL DEFAULT true;

-- School or business: schools don't use leave requests
ALTER TABLE institutions ADD COLUMN IF NOT EXISTS institution_type VARCHAR(20) NOT NULL DEFAULT 'school';
ALTER TABLE staff ALTER COLUMN password_hash DROP NOT NULL;

-- Ensure column sizes are correct (in case table was created with smaller sizes)
ALTER TABLE staff ALTER COLUMN profile_photo_url TYPE TEXT;
ALTER TABLE staff ALTER COLUMN staff_id TYPE VARCHAR(50);
ALTER TABLE staff ALTER COLUMN first_name TYPE VARCHAR(100);
ALTER TABLE staff ALTER COLUMN last_name TYPE VARCHAR(100);
ALTER TABLE staff ALTER COLUMN email TYPE VARCHAR(255);

-- Stored admin credentials per institution so super admin can retrieve/reset them
CREATE TABLE IF NOT EXISTS institution_admin_credentials (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  admin_staff_id VARCHAR(50) NOT NULL,
  admin_password TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_institution_admin_credentials_institution
  ON institution_admin_credentials(institution_id);

-- Widen device_logs columns for long values
ALTER TABLE device_logs ALTER COLUMN device_id TYPE VARCHAR(255);
ALTER TABLE device_logs ALTER COLUMN device_model TYPE VARCHAR(255);
ALTER TABLE device_logs ALTER COLUMN os_version TYPE VARCHAR(255);

-- Staff-only system: every account is 'staff'. The column is kept so legacy
-- rows from older builds can be told apart and excluded.
ALTER TABLE staff ADD COLUMN IF NOT EXISTS member_type VARCHAR(20) DEFAULT 'staff';

-- Backfill missing staff rules rows for existing institutions (safe if already present)
INSERT INTO attendance_rules (institution_id, member_type)
SELECT i.id, 'staff'
FROM institutions i
WHERE NOT EXISTS (
  SELECT 1 FROM attendance_rules ar WHERE ar.institution_id = i.id AND ar.member_type = 'staff'
);

-- Leave requests table
CREATE TABLE IF NOT EXISTS leave_requests (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  staff_uuid UUID NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  leave_type VARCHAR(30) NOT NULL DEFAULT 'personal' CHECK (leave_type IN ('sick', 'personal', 'vacation', 'maternity', 'paternity', 'bereavement', 'other')),
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  reason TEXT,
  status VARCHAR(20) DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  reviewed_by UUID REFERENCES staff(id),
  reviewed_at TIMESTAMP,
  review_note TEXT,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);

-- Overtime records table
CREATE TABLE IF NOT EXISTS overtime_records (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  staff_uuid UUID NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  date DATE NOT NULL,
  overtime_minutes INTEGER NOT NULL DEFAULT 0,
  reason VARCHAR(50) DEFAULT 'auto_checkout',
  created_at TIMESTAMP DEFAULT NOW()
);

-- Audit logs table
CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  institution_id UUID REFERENCES institutions(id) ON DELETE CASCADE,
  action VARCHAR(100) NOT NULL,
  entity_type VARCHAR(50) NOT NULL,
  entity_id VARCHAR(255),
  details JSONB,
  performed_by VARCHAR(255) NOT NULL,
  ip_address VARCHAR(45),
  created_at TIMESTAMP DEFAULT NOW()
);

-- Fraud / suspicious activity events
CREATE TABLE IF NOT EXISTS fraud_events (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  staff_uuid UUID REFERENCES staff(id) ON DELETE SET NULL,
  event_type VARCHAR(50) NOT NULL,
  details JSONB,
  ip_address VARCHAR(45),
  created_at TIMESTAMP DEFAULT NOW()
);

-- QR code rotation support
ALTER TABLE institutions ADD COLUMN IF NOT EXISTS qr_rotation_token VARCHAR(255);
ALTER TABLE institutions ADD COLUMN IF NOT EXISTS qr_rotated_at TIMESTAMP;

-- ========== HOURLY-RATE PAYROLL SUPPORT ==========

ALTER TABLE institutions ADD COLUMN IF NOT EXISTS payment_mode VARCHAR(20) NOT NULL DEFAULT 'monthly';
ALTER TABLE institutions ADD COLUMN IF NOT EXISTS currency VARCHAR(10) NOT NULL DEFAULT 'GHS';
ALTER TABLE staff ADD COLUMN IF NOT EXISTS hourly_rate NUMERIC(10, 2);
ALTER TABLE attendance_rules ADD COLUMN IF NOT EXISTS overtime_multiplier NUMERIC(5, 2) NOT NULL DEFAULT 1.5;

-- ========== PREMISES TRACKING (checked in at gate, left without working) ==========

ALTER TABLE attendance_records ADD COLUMN IF NOT EXISTS premises_left_at TIMESTAMP;
ALTER TABLE attendance_records ADD COLUMN IF NOT EXISTS premises_returned_at TIMESTAMP;

-- Create indexes for performance
CREATE INDEX IF NOT EXISTS idx_attendance_staff ON attendance_records(staff_uuid);
CREATE INDEX IF NOT EXISTS idx_attendance_date ON attendance_records(date);
CREATE INDEX IF NOT EXISTS idx_attendance_institution ON attendance_records(institution_id);
CREATE INDEX IF NOT EXISTS idx_attendance_staff_date ON attendance_records(staff_uuid, date);
CREATE INDEX IF NOT EXISTS idx_staff_institution ON staff(institution_id);
CREATE INDEX IF NOT EXISTS idx_staff_qr ON staff(qr_code_data);
CREATE INDEX IF NOT EXISTS idx_device_logs_staff ON device_logs(staff_uuid);
CREATE INDEX IF NOT EXISTS idx_leave_staff ON leave_requests(staff_uuid);
CREATE INDEX IF NOT EXISTS idx_leave_institution ON leave_requests(institution_id);
CREATE INDEX IF NOT EXISTS idx_leave_dates ON leave_requests(start_date, end_date);
CREATE INDEX IF NOT EXISTS idx_overtime_staff ON overtime_records(staff_uuid);
CREATE INDEX IF NOT EXISTS idx_overtime_date ON overtime_records(date);
CREATE INDEX IF NOT EXISTS idx_audit_institution ON audit_logs(institution_id);
CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_logs(action);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_fraud_institution ON fraud_events(institution_id);
CREATE INDEX IF NOT EXISTS idx_fraud_type ON fraud_events(event_type);
CREATE INDEX IF NOT EXISTS idx_fraud_created ON fraud_events(created_at);

-- ========== GEOFENCE EVENTS ==========

CREATE TABLE IF NOT EXISTS geofence_events (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  staff_uuid UUID NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  event VARCHAR(10) NOT NULL CHECK (event IN ('enter','exit')),
  latitude DECIMAL(10, 8),
  longitude DECIMAL(11, 8),
  distance_m INTEGER,
  radius_m INTEGER,
  created_at TIMESTAMP DEFAULT NOW(),
  resolved_at TIMESTAMP,
  notes TEXT
);

CREATE INDEX IF NOT EXISTS idx_geofence_staff_date ON geofence_events(staff_uuid, created_at);
CREATE INDEX IF NOT EXISTS idx_geofence_institution_date ON geofence_events(institution_id, created_at);

-- ========== SIGN-IN IDENTITY CHECKS (photo + fingerprint/Face ID) ==========

ALTER TABLE institutions ADD COLUMN IF NOT EXISTS require_checkin_selfie BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE institutions ADD COLUMN IF NOT EXISTS require_checkin_biometric BOOLEAN NOT NULL DEFAULT true;
-- 'taken' | 'missing' | 'not_required'; NULL for sign-ins before this feature
ALTER TABLE attendance_records ADD COLUMN IF NOT EXISTS check_in_selfie VARCHAR(12);
-- 'passed' | 'unavailable' | 'unsupported' | 'not_required'; NULL when the app sent nothing
ALTER TABLE attendance_records ADD COLUMN IF NOT EXISTS check_in_biometric VARCHAR(12);

-- Admin corrections of a sign-in time: the phone's time is kept, with who changed it and why
ALTER TABLE attendance_records ADD COLUMN IF NOT EXISTS original_check_in_time TIMESTAMP;
ALTER TABLE attendance_records ADD COLUMN IF NOT EXISTS corrected_by UUID;
ALTER TABLE attendance_records ADD COLUMN IF NOT EXISTS corrected_at TIMESTAMP;
ALTER TABLE attendance_records ADD COLUMN IF NOT EXISTS correction_reason TEXT;

CREATE TABLE IF NOT EXISTS attendance_selfies (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  institution_id UUID NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  attendance_record_id UUID NOT NULL REFERENCES attendance_records(id) ON DELETE CASCADE,
  staff_uuid UUID NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  image BYTEA NOT NULL,
  mime_type VARCHAR(30) NOT NULL DEFAULT 'image/jpeg',
  taken_at TIMESTAMPTZ,
  created_at TIMESTAMP DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_attendance_selfies_record ON attendance_selfies(attendance_record_id);
CREATE INDEX IF NOT EXISTS idx_attendance_selfies_created ON attendance_selfies(created_at);

-- One sign-in with EduPulse: who the account belongs to there, whether EduPulse made it an admin or blocked it (left the school), and the sign-in links already used
ALTER TABLE staff ADD COLUMN IF NOT EXISTS edupulse_user_id VARCHAR(64);
ALTER TABLE staff ADD COLUMN IF NOT EXISTS edupulse_school_id VARCHAR(64);
ALTER TABLE staff ADD COLUMN IF NOT EXISTS edupulse_admin BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE staff ADD COLUMN IF NOT EXISTS edupulse_blocked BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS ux_staff_edupulse_user ON staff(edupulse_user_id);
CREATE TABLE IF NOT EXISTS edupulse_tickets (id VARCHAR(64) PRIMARY KEY, used_at TIMESTAMP NOT NULL DEFAULT NOW());

-- ========== RESTRICTED APP ROLE (makes RLS binding) ==========
-- Hosted providers (Neon) give the project owner rolbypassrls=true, which
-- silently disables every policy for DATABASE_URL connections. The app
-- masquerades as this NOLOGIN role (SET ROLE on connect) which only holds
-- plain DML grants, so the isolation policies below are enforced for real.

DO $app_role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'geoattend_app') THEN
    CREATE ROLE geoattend_app NOLOGIN;
  END IF;
END
$app_role$;

DO $app_role$
DECLARE
  connecting_role TEXT := current_user;
BEGIN
  IF connecting_role <> 'geoattend_app' THEN
    EXECUTE format('GRANT geoattend_app TO %I', connecting_role);
  END IF;
END
$app_role$;

GRANT USAGE ON SCHEMA public TO geoattend_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO geoattend_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO geoattend_app;

DO $app_priv$
DECLARE
  connecting_role TEXT := current_user;
BEGIN
  EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO geoattend_app', connecting_role);
  EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT USAGE ON SEQUENCES TO geoattend_app', connecting_role);
END
$app_priv$;

-- ========== ROW-LEVEL SECURITY: TENANT ISOLATION ==========
-- Must stay LAST: once FORCE ROW LEVEL SECURITY is on, the table owner obeys
-- the policies too; everything above (backfills) needs to run untouched.
-- NULLIF guards the uuid cast: the system channel clears institution_id to ''.

ALTER TABLE institutions ENABLE ROW LEVEL SECURITY;
ALTER TABLE institutions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON institutions;
CREATE POLICY tenant_isolation_policy ON institutions
  USING ((NULLIF(current_setting('app.institution_id', true), '') IS NOT NULL AND id = NULLIF(current_setting('app.institution_id', true), '')::uuid) OR current_setting('app.bypass_rls', true) = 'on')
  WITH CHECK ((NULLIF(current_setting('app.institution_id', true), '') IS NOT NULL AND id = NULLIF(current_setting('app.institution_id', true), '')::uuid) OR current_setting('app.bypass_rls', true) = 'on');

ALTER TABLE staff ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON staff;
CREATE POLICY tenant_isolation_policy ON staff
  USING ((NULLIF(current_setting('app.institution_id', true), '') IS NOT NULL AND institution_id = NULLIF(current_setting('app.institution_id', true), '')::uuid) OR current_setting('app.bypass_rls', true) = 'on')
  WITH CHECK ((NULLIF(current_setting('app.institution_id', true), '') IS NOT NULL AND institution_id = NULLIF(current_setting('app.institution_id', true), '')::uuid) OR current_setting('app.bypass_rls', true) = 'on');

ALTER TABLE attendance_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_records FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON attendance_records;
CREATE POLICY tenant_isolation_policy ON attendance_records
  USING ((NULLIF(current_setting('app.institution_id', true), '') IS NOT NULL AND institution_id = NULLIF(current_setting('app.institution_id', true), '')::uuid) OR current_setting('app.bypass_rls', true) = 'on')
  WITH CHECK ((NULLIF(current_setting('app.institution_id', true), '') IS NOT NULL AND institution_id = NULLIF(current_setting('app.institution_id', true), '')::uuid) OR current_setting('app.bypass_rls', true) = 'on');

ALTER TABLE attendance_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_rules FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON attendance_rules;
CREATE POLICY tenant_isolation_policy ON attendance_rules
  USING ((NULLIF(current_setting('app.institution_id', true), '') IS NOT NULL AND institution_id = NULLIF(current_setting('app.institution_id', true), '')::uuid) OR current_setting('app.bypass_rls', true) = 'on')
  WITH CHECK ((NULLIF(current_setting('app.institution_id', true), '') IS NOT NULL AND institution_id = NULLIF(current_setting('app.institution_id', true), '')::uuid) OR current_setting('app.bypass_rls', true) = 'on');

ALTER TABLE overtime_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE overtime_records FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON overtime_records;
CREATE POLICY tenant_isolation_policy ON overtime_records
  USING ((NULLIF(current_setting('app.institution_id', true), '') IS NOT NULL AND institution_id = NULLIF(current_setting('app.institution_id', true), '')::uuid) OR current_setting('app.bypass_rls', true) = 'on')
  WITH CHECK ((NULLIF(current_setting('app.institution_id', true), '') IS NOT NULL AND institution_id = NULLIF(current_setting('app.institution_id', true), '')::uuid) OR current_setting('app.bypass_rls', true) = 'on');

ALTER TABLE geofence_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE geofence_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON geofence_events;
CREATE POLICY tenant_isolation_policy ON geofence_events
  USING ((NULLIF(current_setting('app.institution_id', true), '') IS NOT NULL AND institution_id = NULLIF(current_setting('app.institution_id', true), '')::uuid) OR current_setting('app.bypass_rls', true) = 'on')
  WITH CHECK ((NULLIF(current_setting('app.institution_id', true), '') IS NOT NULL AND institution_id = NULLIF(current_setting('app.institution_id', true), '')::uuid) OR current_setting('app.bypass_rls', true) = 'on');

ALTER TABLE fraud_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE fraud_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON fraud_events;
CREATE POLICY tenant_isolation_policy ON fraud_events
  USING ((NULLIF(current_setting('app.institution_id', true), '') IS NOT NULL AND institution_id = NULLIF(current_setting('app.institution_id', true), '')::uuid) OR current_setting('app.bypass_rls', true) = 'on')
  WITH CHECK ((NULLIF(current_setting('app.institution_id', true), '') IS NOT NULL AND institution_id = NULLIF(current_setting('app.institution_id', true), '')::uuid) OR current_setting('app.bypass_rls', true) = 'on');

ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscriptions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON subscriptions;
CREATE POLICY tenant_isolation_policy ON subscriptions
  USING ((NULLIF(current_setting('app.institution_id', true), '') IS NOT NULL AND institution_id = NULLIF(current_setting('app.institution_id', true), '')::uuid) OR current_setting('app.bypass_rls', true) = 'on')
  WITH CHECK ((NULLIF(current_setting('app.institution_id', true), '') IS NOT NULL AND institution_id = NULLIF(current_setting('app.institution_id', true), '')::uuid) OR current_setting('app.bypass_rls', true) = 'on');

ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON audit_logs;
CREATE POLICY tenant_isolation_policy ON audit_logs
  USING ((NULLIF(current_setting('app.institution_id', true), '') IS NOT NULL AND institution_id = NULLIF(current_setting('app.institution_id', true), '')::uuid) OR current_setting('app.bypass_rls', true) = 'on')
  WITH CHECK ((NULLIF(current_setting('app.institution_id', true), '') IS NOT NULL AND institution_id = NULLIF(current_setting('app.institution_id', true), '')::uuid) OR current_setting('app.bypass_rls', true) = 'on');

ALTER TABLE leave_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE leave_requests FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON leave_requests;
CREATE POLICY tenant_isolation_policy ON leave_requests
  USING ((NULLIF(current_setting('app.institution_id', true), '') IS NOT NULL AND institution_id = NULLIF(current_setting('app.institution_id', true), '')::uuid) OR current_setting('app.bypass_rls', true) = 'on')
  WITH CHECK ((NULLIF(current_setting('app.institution_id', true), '') IS NOT NULL AND institution_id = NULLIF(current_setting('app.institution_id', true), '')::uuid) OR current_setting('app.bypass_rls', true) = 'on');

ALTER TABLE institution_admin_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_admin_credentials FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON institution_admin_credentials;
CREATE POLICY tenant_isolation_policy ON institution_admin_credentials
  USING ((NULLIF(current_setting('app.institution_id', true), '') IS NOT NULL AND institution_id = NULLIF(current_setting('app.institution_id', true), '')::uuid) OR current_setting('app.bypass_rls', true) = 'on')
  WITH CHECK ((NULLIF(current_setting('app.institution_id', true), '') IS NOT NULL AND institution_id = NULLIF(current_setting('app.institution_id', true), '')::uuid) OR current_setting('app.bypass_rls', true) = 'on');

ALTER TABLE attendance_selfies ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_selfies FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON attendance_selfies;
CREATE POLICY tenant_isolation_policy ON attendance_selfies
  USING ((NULLIF(current_setting('app.institution_id', true), '') IS NOT NULL AND institution_id = NULLIF(current_setting('app.institution_id', true), '')::uuid) OR current_setting('app.bypass_rls', true) = 'on')
  WITH CHECK ((NULLIF(current_setting('app.institution_id', true), '') IS NOT NULL AND institution_id = NULLIF(current_setting('app.institution_id', true), '')::uuid) OR current_setting('app.bypass_rls', true) = 'on');

ALTER TABLE device_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE device_logs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON device_logs;
CREATE POLICY tenant_isolation_policy ON device_logs
  USING ((NULLIF(current_setting('app.institution_id', true), '') IS NOT NULL AND EXISTS (SELECT 1 FROM staff s WHERE s.id = staff_uuid)) OR current_setting('app.bypass_rls', true) = 'on')
  WITH CHECK ((NULLIF(current_setting('app.institution_id', true), '') IS NOT NULL AND EXISTS (SELECT 1 FROM staff s WHERE s.id = staff_uuid)) OR current_setting('app.bypass_rls', true) = 'on');
`;

async function runMigration() {
  // Allow extra time for Neon cold-start wake-up
  const migrationPool = new (require('pg').Pool)({
    ...(() => {
      require('dotenv').config();
      const ssl = process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false;
      return process.env.DATABASE_URL
        ? { connectionString: process.env.DATABASE_URL, ssl }
        : {
            host: process.env.DB_HOST || 'localhost',
            port: parseInt(process.env.DB_PORT, 10) || 5432,
            database: process.env.DB_NAME || 'geofence_attendance',
            user: process.env.DB_USER || 'postgres',
            password: process.env.DB_PASSWORD || '',
            ssl,
          };
    })(),
    max: 1,
    connectionTimeoutMillis: 30000,
  });

  const client = await migrationPool.connect();
  try {
    console.log('Running migrations...');
    await client.query(migration);
    console.log('Migrations completed successfully.');
  } catch (err) {
    console.error('Migration failed:', err.message);
    process.exit(1);
  } finally {
    client.release();
    await migrationPool.end();
  }
}

runMigration();
