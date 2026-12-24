// Sign-in from EduPulse (the school's management system).
//
// EduPulse signs a short message with a secret both servers share
// (EDUPULSE_SSO_SECRET here, GEOATTEND_SSO_SECRET there). Two kinds exist and
// one can never be used as the other:
//  - a ticket: "this person is signed in at EduPulse", used once, valid 3 minutes
//  - a staff list: who may use GeoAttend and who has left the school
const jwt = require('jsonwebtoken');

const TICKET = 'geoattend:sign-in';
const STAFF_LIST = 'geoattend:staff-list';
const MIN_SECRET = 32;

function secret() {
  const value = String(process.env.EDUPULSE_SSO_SECRET || '').trim();
  return value.length >= MIN_SECRET ? value : null;
}

function verify(token, audience) {
  const key = secret();
  if (!key) {
    const err = new Error('Sign-in from EduPulse is not set up on this server yet.');
    err.status = 503;
    throw err;
  }
  try {
    return jwt.verify(String(token || ''), key, {
      algorithms: ['HS256'], issuer: 'edupulse', audience, maxAge: '3m', clockTolerance: 30,
    });
  } catch {
    const err = new Error('This link has expired. Go back to EduPulse and press the button again.');
    err.status = 401;
    throw err;
  }
}

const text = (value, max) => String(value ?? '').trim().slice(0, max);
const email = (value) => text(value, 255).toLowerCase();
const list = (value) => (Array.isArray(value) ? value : []);

function readTicket(token) {
  const c = verify(token, TICKET);
  const ticket = {
    id: text(c.jti, 64),
    institution: text(c.institution, 100),
    school: text(c.school, 64),
    userId: text(c.sub, 64),
    admin: c.admin === true,
    page: c.page === 'admin' ? 'admin' : 'staff',
    email: email(c.email),
    firstName: text(c.firstName, 100),
    lastName: text(c.lastName, 100),
    phone: text(c.phone, 20),
    gender: text(c.gender, 10),
    department: text(c.department, 100),
    position: text(c.position, 100),
  };
  if (!ticket.id || !ticket.institution || !ticket.school || !ticket.userId || !ticket.email || !ticket.firstName) {
    const err = new Error('EduPulse did not send enough details to sign you in.');
    err.status = 400;
    throw err;
  }
  return ticket;
}

function readStaffList(token) {
  const c = verify(token, STAFF_LIST);
  return {
    institution: text(c.institution, 100),
    school: text(c.school, 64),
    allowed: list(c.allowed).map((v) => text(v, 64)).filter(Boolean),
    admins: list(c.admins).map((v) => text(v, 64)).filter(Boolean),
    leftEmails: list(c.leftEmails).map(email).filter(Boolean),
  };
}

module.exports = { readTicket, readStaffList, TICKET, STAFF_LIST };
