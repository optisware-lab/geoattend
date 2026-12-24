import React, { useState, useEffect, useMemo } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { ToastContainer, toast } from 'react-toastify';
import 'react-toastify/dist/ReactToastify.css';

import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import SuperAdminDashboard from './pages/SuperAdminDashboard';
import StaffManagement from './pages/StaffManagement';
import StaffForm from './pages/StaffForm';
import AttendanceMonitor from './pages/AttendanceMonitor';
import Reports from './pages/Reports';
import Settings from './pages/Settings';
import Billing from './pages/Billing';
import LeaveManagement from './pages/LeaveManagement';
import RequestLeave from './pages/RequestLeave';
import CreateInstitution from './pages/CreateInstitution';
import Institutions from './pages/Institutions';
import Analytics from './pages/Analytics';
import AuditLog from './pages/AuditLog';
import Payroll from './pages/Payroll';
import Sidebar from './components/Sidebar';
import { useIsMobile } from './components/ui';
import { useTableLabels } from './components/tableLabels';
import { useInstitutionType, clearInstitutionType } from './components/useInstitution';

import { authSession, refreshSession, edupulseLogin } from './services/api';
import { edupulseTicket, redeemTicket } from './edupulse';

/** Leave pages only for businesses; at a school they go back to the dashboard. */
function LeaveOnly({ children }) {
  const { leaveEnabled, known } = useInstitutionType();
  if (!known) return null;
  return leaveEnabled ? children : <Navigate to="/" replace />;
}

function App() {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const isMobile = useIsMobile();
  // On phones each table row is shown as a card; this labels every value
  useTableLabels();

  useEffect(() => {
    if (edupulseTicket) {
      // Arriving from EduPulse: whoever used this computer before is signed out first
      authSession.clear();
      clearInstitutionType();
      redeemTicket(edupulseLogin)
        .then(({ data }) => { authSession.start(data.token, data.user, false); setUser(data.user); })
        .catch((err) => toast.error(err.response?.data?.error || 'Signing in from EduPulse failed. Go back and try again.', { autoClose: false }))
        .finally(() => setLoading(false));
      return;
    }
    const stored = authSession.user();
    if (stored) {
      setUser(stored);
      // "Keep me logged in": each visit renews the 30 days, so an admin who
      // uses the dashboard at least once a month never has to log in again
      if (authSession.remembered()) {
        refreshSession().then(({ data }) => authSession.replaceToken(data?.token)).catch(() => {});
      }
    } else {
      authSession.clear(); // closed browser without "keep me logged in"
    }
    setLoading(false);
  }, []);

  const handleLogin = (userData) => {
    setUser(userData);
  };

  const handleLogout = () => {
    clearInstitutionType();
    setUser(null);
    authSession.clear();
  };

  // Only declare mainStyle ONCE
  const mainStyle = useMemo(() => ({
    flex: 1,
    padding: isMobile ? '64px 14px 20px' : '28px 32px',
    marginLeft: isMobile ? 0 : '250px',
    minHeight: '100vh',
    width: isMobile ? '100%' : undefined,
    overflowX: 'auto',
    overflowY: 'auto',
    boxSizing: 'border-box',
  }), [isMobile]);

  if (loading) {
    return edupulseTicket ? (
      <p role="status" style={{ padding: '30vh 24px', textAlign: 'center', fontSize: 18 }}>
        Signing you in from EduPulse... This can take up to a minute the first time each day.
      </p>
    ) : null;
  }

  if (!user) {
    return (
      <>
        <Router>
          <Routes>
            <Route path="/login" element={<Login onLogin={handleLogin} />} />
            <Route path="*" element={<Navigate to="/login" />} />
          </Routes>
        </Router>
        <ToastContainer position="top-right" autoClose={3000} />
      </>
    );
  }

  // Super admin: show separate dashboard
  if (user.role && user.role.toLowerCase() === 'super_admin') {
    return (
      <Router>
        <Routes>
          <Route path="/*" element={<SuperAdminDashboard onLogout={handleLogout} />}>
            <Route path="institutions" element={<Institutions />} />
            <Route path="institutions/new" element={<CreateInstitution />} />
            <Route path="audit" element={<AuditLog />} />
            <Route path="analytics" element={<Analytics />} />
            <Route path="*" element={<Navigate to="/institutions" />} />
          </Route>
        </Routes>
        <ToastContainer position="top-right" autoClose={3000} />
      </Router>
    );
  }

  

  // Only non-super_admins see the sidebar and regular dashboard
  return (
    <Router>
      <div style={{ display: 'flex', minHeight: '100vh' }}>
        <Sidebar user={user} onLogout={handleLogout} />
        <main style={mainStyle}>
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/manage-staff" element={<StaffManagement />} />
            <Route path="/manage-staff/new" element={<StaffForm />} />
            <Route path="/manage-staff/:id/edit" element={<StaffForm />} />
            <Route path="/attendance" element={<AttendanceMonitor />} />
            <Route path="/reports" element={<Reports />} />
            <Route path="/leave" element={<LeaveOnly><LeaveManagement /></LeaveOnly>} />
            <Route path="/request-leave" element={<LeaveOnly><RequestLeave /></LeaveOnly>} />
            <Route path="/institutions/new" element={<CreateInstitution />} />
            <Route path="/analytics" element={<Analytics />} />
            <Route path="/payroll" element={<Payroll />} />
            <Route path="/audit" element={<AuditLog />} />
            <Route path="/billing" element={<Billing />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="*" element={<Navigate to="/" />} />
          </Routes>
        </main>
      </div>
      <ToastContainer position="top-right" autoClose={3000} />
    </Router>
  );
}

export default App;
