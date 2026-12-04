// Super admin: Excel workbook that tracks every institution from the day it
// started using GeoAttend. GET /api/institutions/tracking-report
//   ?excludeFirstDay=false keeps each institution's installation day in.
const excel4node = require('excel4node');
const { loadTrackingData, buildTracking, weeksSinceStart } = require('../services/institutionTracking');

const STATUS_HELP = [
  ['Active', 'Signed in on the last working day (or the one before) and not falling'],
  ['Dropping', 'Last 7 days attendance is more than 15 points below the 7 days before'],
  ['Quiet', 'No sign-ins for 2 to 4 working days'],
  ['Stopped', 'No sign-ins for 5 working days or more'],
  ['Installed only', 'Only the installation day so far'],
  ['Not started', 'No sign-ins yet'],
];
const STATUS_COLOR = {
  Active: '#D5F5E3', Dropping: '#FDEBD0', Quiet: '#FCF3CF', Stopped: '#FADBD8', 'Installed only': '#EBEDEF', 'Not started': '#EBEDEF',
};

exports.getTrackingReport = async (req, res) => {
  try {
    const excludeFirstDay = String(req.query.excludeFirstDay ?? 'true') !== 'false';
    const today = new Date().toISOString().slice(0, 10);
    const entries = buildTracking(await loadTrackingData(req.tenantDb), { excludeFirstDay, today });

    const wb = new excel4node.Workbook({ defaultFont: { name: 'Calibri', size: 11 } });
    const header = wb.createStyle({
      font: { bold: true, color: '#FFFFFF' },
      fill: { type: 'pattern', patternType: 'solid', fgColor: '#1F4E79' },
      alignment: { wrapText: true, vertical: 'center' },
    });
    const title = wb.createStyle({ font: { bold: true, size: 14 } });
    const note = wb.createStyle({ font: { italics: true, color: '#566573' } });
    const pct = wb.createStyle({ numberFormat: '0.0"%"' });
    const fill = (color) => wb.createStyle({ fill: { type: 'pattern', patternType: 'solid', fgColor: color } });
    const statusStyles = Object.fromEntries(Object.entries(STATUS_COLOR).map(([k, c]) => [k, fill(c)]));
    const filterNote = excludeFirstDay
      ? "Installation day left out: each institution's first day of sign-ins is not counted. Tracking starts on the next day anyone signs in."
      : 'Installation day included: tracking starts on the first day of sign-ins.';
    const putNumber = (ws, r, c, v, style) => {
      if (v == null) return ws.cell(r, c).string('-');
      const cell = ws.cell(r, c).number(v);
      return style ? cell.style(style) : cell;
    };

    // Sheet 1: one row per institution
    const s = wb.addWorksheet('Summary', { sheetView: { pane: { state: 'frozen', ySplit: 4, xSplit: 1, topLeftCell: 'B5' } } });
    s.cell(1, 1).string(`GeoAttend institution tracking, ${today}`).style(title);
    s.cell(2, 1).string(filterNote).style(note);
    const cols = [
      ['Institution', 30], ['Code', 9], ['Type', 10], ['City', 14], ['Added', 12], ['Installation day', 14],
      ['Tracking from', 13], ['Days since start', 10], ['Staff registered', 10], ['Staff who signed in', 11],
      ['Work days tracked', 10], ['Days with sign-ins', 10], ['Sign-ins', 9], ['Avg attendance %', 11],
      ['Last 7 days %', 10], ['7 days before %', 10], ['Late %', 8], ['Last sign-in', 12],
      ['Work days missed since', 11], ['Status', 13], ['Subscription', 12], ['Ends', 12],
    ];
    cols.forEach(([h, w], i) => {
      s.cell(4, i + 1).string(h).style(header);
      s.column(i + 1).setWidth(w);
    });
    s.row(4).setHeight(32);
    entries.forEach((e, i) => {
      const r = 5 + i;
      let c = 1;
      s.cell(r, c++).string((e.name || '').trim());
      s.cell(r, c++).string(e.code || '');
      s.cell(r, c++).string(e.type || '');
      s.cell(r, c++).string(e.city || '');
      s.cell(r, c++).string(e.created || '');
      s.cell(r, c++).string(e.installDay || '-');
      s.cell(r, c++).string(e.start || '-');
      putNumber(s, r, c++, e.daysSinceStart);
      putNumber(s, r, c++, e.registered);
      putNumber(s, r, c++, e.everSignedIn);
      putNumber(s, r, c++, e.workDaysTracked);
      putNumber(s, r, c++, e.daysWithSignIns);
      putNumber(s, r, c++, e.signIns);
      putNumber(s, r, c++, e.avgRate, pct);
      putNumber(s, r, c++, e.last7, pct);
      putNumber(s, r, c++, e.prev7, pct);
      putNumber(s, r, c++, e.latePct, pct);
      s.cell(r, c++).string(e.lastDay || '-');
      putNumber(s, r, c++, e.workDaysMissed);
      s.cell(r, c++).string(e.status).style(statusStyles[e.status]);
      s.cell(r, c++).string(e.subscription);
      s.cell(r, c++).string(e.subscriptionEnd || '-');
    });
    let r = 6 + entries.length;
    s.cell(r++, 1).string('Status meaning').style({ font: { bold: true } });
    STATUS_HELP.forEach(([k, v]) => {
      s.cell(r, 1).string(k).style(statusStyles[k]);
      s.cell(r, 2, r, 8, true).string(v);
      r += 1;
    });
    s.cell(r + 1, 1, r + 1, 12, true)
      .string('Attendance % = staff who signed in that day ÷ staff registered by that day, on working days only. Averages stop at yesterday, because today is still in progress.')
      .style(note);

    // Sheet 2: every working day since each institution started
    const d = wb.addWorksheet('Daily', { sheetView: { pane: { state: 'frozen', ySplit: 1, topLeftCell: 'A2' } } });
    [['Institution', 30], ['Code', 9], ['Date', 12], ['Day', 6], ['Day no.', 8], ['Staff registered', 10],
      ['Signed in', 10], ['Late', 7], ['Attendance %', 11], ['Note', 22]].forEach(([h, w], i) => {
      d.cell(1, i + 1).string(h).style(header);
      d.column(i + 1).setWidth(w);
    });
    const weekday = (day) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(`${day}T00:00:00Z`).getUTCDay()];
    let dr = 2;
    entries.forEach((e) => {
      e.daily.forEach((day, i) => {
        d.cell(dr, 1).string((e.name || '').trim());
        d.cell(dr, 2).string(e.code || '');
        d.cell(dr, 3).string(day.day);
        d.cell(dr, 4).string(weekday(day.day));
        d.cell(dr, 5).number(i + 1);
        d.cell(dr, 6).number(day.registered);
        d.cell(dr, 7).number(day.present);
        d.cell(dr, 8).number(day.late);
        putNumber(d, dr, 9, day.rate, pct);
        const notes = [
          !day.isWorkDay && 'Not a working day',
          day.day === today && 'Today (still in progress)',
          day.isWorkDay && day.present === 0 && day.day < today && 'Nobody signed in',
        ].filter(Boolean);
        d.cell(dr, 10).string(notes.join('; '));
        dr += 1;
      });
    });

    // Sheet 3: adoption curve, week by week from each start
    const w = wb.addWorksheet('Weeks since start', { sheetView: { pane: { state: 'frozen', ySplit: 2, xSplit: 1, topLeftCell: 'B3' } } });
    w.cell(1, 1).string('Average attendance % per week, counted from each institution\'s tracking start').style(note);
    w.cell(2, 1).string('Week').style(header);
    w.column(1).setWidth(10);
    entries.forEach((e, i) => {
      w.cell(2, i + 2).string(e.code || e.name).style(header);
      w.column(i + 2).setWidth(12);
    });
    weeksSinceStart(entries, today).forEach((row, i) => {
      w.cell(3 + i, 1).string(`Week ${row.week}`);
      // Blank where an institution has no data for that week (not started yet, or only today)
      row.rates.forEach((rate, j) => { if (rate != null) w.cell(3 + i, j + 2).number(rate).style(pct); });
    });

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename=geoattend_institution_tracking_${today}.xlsx`);
    wb.write(`geoattend_institution_tracking_${today}.xlsx`, res);
  } catch (err) {
    console.error('Tracking report error:', err);
    res.status(500).json({ error: 'Could not build the tracking report' });
  }
};
