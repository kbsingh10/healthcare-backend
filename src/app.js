'use strict';

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');

const STATUSES = ['Pending', 'Confirmed', 'Cancelled', 'Completed'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^[+()\-\d\s]{7,20}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function todayStr() {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

function isRealDate(s) {
  if (!DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function dayName(s) {
  const [y, m, d] = s.split('-').map(Number);
  return DAY_NAMES[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

function formatDoctor(row) {
  return {
    id: row.id,
    name: row.name,
    specialization: row.specialization,
    experience: row.experience,
    consultation_fee: row.consultation_fee,
    availability: row.availability,
    available_days: row.available_days.split(','),
    time_slots: row.time_slots.split(','),
  };
}

function createApp(db) {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors());
  app.use(express.json({ limit: '50kb' }));
  if (process.env.NODE_ENV !== 'test') app.use(morgan('combined'));

  // ---------- Prepared statements ----------
  const q = {
    doctors: db.prepare('SELECT * FROM doctors ORDER BY name'),
    doctorsBySpec: db.prepare('SELECT * FROM doctors WHERE specialization = ? COLLATE NOCASE ORDER BY name'),
    doctorById: db.prepare('SELECT * FROM doctors WHERE id = ?'),
    departments: db.prepare(`
      SELECT specialization AS name,
             COUNT(*) AS doctor_count,
             SUM(CASE WHEN availability = 'Available' THEN 1 ELSE 0 END) AS available_doctors
      FROM doctors GROUP BY specialization ORDER BY specialization
    `),
    takenSlots: db.prepare(`
      SELECT appointment_time FROM appointments
      WHERE doctor_id = ? AND appointment_date = ? AND status <> 'Cancelled'
    `),
    findPatient: db.prepare('SELECT * FROM patients WHERE email = ? COLLATE NOCASE'),
    insertPatient: db.prepare('INSERT INTO patients (name, email, phone) VALUES (?, ?, ?)'),
    updatePatient: db.prepare('UPDATE patients SET name = ?, phone = ? WHERE id = ?'),
    insertAppt: db.prepare(`
      INSERT INTO appointments (patient_id, doctor_id, appointment_date, appointment_time, reason)
      VALUES (?, ?, ?, ?, ?)
    `),
    apptById: db.prepare(`${apptSelect()} WHERE a.id = ?`),
    updateStatus: db.prepare('UPDATE appointments SET status = ? WHERE id = ?'),
    counts: db.prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(status = 'Pending')   AS pending,
        SUM(status = 'Confirmed') AS confirmed,
        SUM(status = 'Cancelled') AS cancelled,
        SUM(status = 'Completed') AS completed
      FROM appointments
    `),
    doctorCount: db.prepare('SELECT COUNT(*) AS n FROM doctors'),
  };

  function apptSelect() {
    return `
      SELECT a.id, a.appointment_date AS date, a.appointment_time AS time,
             a.reason, a.status, a.created_at,
             p.id AS patient_id, p.name AS patient_name, p.email AS patient_email, p.phone AS patient_phone,
             d.id AS doctor_id, d.name AS doctor_name, d.specialization
      FROM appointments a
      JOIN patients p ON p.id = a.patient_id
      JOIN doctors  d ON d.id = a.doctor_id`;
  }

  // ---------- Health ----------
  app.get('/api/health', (req, res) => {
    try {
      db.prepare('SELECT 1').get();
      res.json({ status: 'ok', uptime: Math.round(process.uptime()), timestamp: new Date().toISOString() });
    } catch (err) {
      res.status(503).json({ status: 'error', message: 'Database unavailable' });
    }
  });

  // ---------- Doctors ----------
  app.get('/api/doctors', (req, res) => {
    const spec = (req.query.specialization || '').toString().trim();
    const search = (req.query.search || '').toString().trim().toLowerCase();
    const onlyAvailable = req.query.available === 'true';

    let rows = spec ? q.doctorsBySpec.all(spec) : q.doctors.all();
    if (search) {
      rows = rows.filter(r =>
        r.specialization.toLowerCase().includes(search) || r.name.toLowerCase().includes(search));
    }
    if (onlyAvailable) rows = rows.filter(r => r.availability === 'Available');
    res.json(rows.map(formatDoctor));
  });

  app.get('/api/doctors/:id', (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid doctor id' });
    const row = q.doctorById.get(id);
    if (!row) return res.status(404).json({ error: 'Doctor not found' });

    const doctor = formatDoctor(row);
    const date = (req.query.date || '').toString();
    if (date) {
      if (!isRealDate(date)) return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
      const taken = new Set(q.takenSlots.all(id, date).map(r => r.appointment_time));
      const worksThatDay = doctor.available_days.includes(dayName(date));
      doctor.slots_for_date = {
        date,
        available: doctor.availability === 'Available' && worksThatDay && date >= todayStr()
          ? doctor.time_slots.filter(t => !taken.has(t))
          : [],
        booked: [...taken],
      };
    }
    res.json(doctor);
  });

  // ---------- Departments ----------
  app.get('/api/departments', (req, res) => {
    res.json(q.departments.all());
  });

  // ---------- Appointments ----------
  app.get('/api/appointments', (req, res) => {
    const where = [];
    const params = [];
    const { search, date, status, doctor_id, email } = req.query;

    if (search) {
      where.push('(p.name LIKE ? OR p.email LIKE ?)');
      const like = `%${String(search).trim()}%`;
      params.push(like, like);
    }
    if (email) {
      where.push('p.email = ? COLLATE NOCASE');
      params.push(String(email).trim());
    }
    if (date) {
      if (!isRealDate(String(date))) return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
      where.push('a.appointment_date = ?');
      params.push(String(date));
    }
    if (status) {
      if (!STATUSES.includes(String(status))) {
        return res.status(400).json({ error: `status must be one of: ${STATUSES.join(', ')}` });
      }
      where.push('a.status = ?');
      params.push(String(status));
    }
    if (doctor_id) {
      const did = Number(doctor_id);
      if (!Number.isInteger(did)) return res.status(400).json({ error: 'Invalid doctor_id' });
      where.push('a.doctor_id = ?');
      params.push(did);
    }

    const sql = `${apptSelect()} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
                 ORDER BY a.appointment_date DESC, a.appointment_time DESC, a.id DESC`;
    res.json(db.prepare(sql).all(...params));
  });

  app.post('/api/appointments', (req, res) => {
    const b = req.body || {};
    const errors = {};

    const name = String(b.patient_name || '').trim();
    const email = String(b.email || '').trim();
    const phone = String(b.phone || '').trim();
    const reason = String(b.reason || '').trim();
    const date = String(b.appointment_date || '').trim();
    const time = String(b.appointment_time || '').trim();
    const doctorId = Number(b.doctor_id);

    if (name.length < 2 || name.length > 100) errors.patient_name = 'Name must be 2-100 characters';
    if (!EMAIL_RE.test(email) || email.length > 120) errors.email = 'A valid email address is required';
    if (!PHONE_RE.test(phone)) errors.phone = 'A valid phone number is required';
    if (!Number.isInteger(doctorId) || doctorId < 1) errors.doctor_id = 'Please select a doctor';
    if (!isRealDate(date)) errors.appointment_date = 'Date must be a valid YYYY-MM-DD value';
    else if (date < todayStr()) errors.appointment_date = 'Appointments cannot be booked for past dates';
    if (!TIME_RE.test(time)) errors.appointment_time = 'Time must be a valid HH:MM value';
    if (reason.length < 3 || reason.length > 500) errors.reason = 'Reason must be 3-500 characters';

    if (Object.keys(errors).length) {
      return res.status(400).json({ error: 'Validation failed', details: errors });
    }

    const doctor = q.doctorById.get(doctorId);
    if (!doctor) return res.status(404).json({ error: 'Doctor not found' });
    if (doctor.availability !== 'Available') {
      return res.status(409).json({ error: `${doctor.name} is currently unavailable for booking` });
    }
    if (!doctor.available_days.split(',').includes(dayName(date))) {
      return res.status(409).json({
        error: `${doctor.name} is not available on ${dayName(date)}. Available days: ${doctor.available_days.replace(/,/g, ', ')}`,
      });
    }
    if (!doctor.time_slots.split(',').includes(time)) {
      return res.status(409).json({ error: `${time} is not one of ${doctor.name}'s time slots` });
    }
    if (date === todayStr()) {
      const now = new Date();
      const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      if (time <= hhmm) return res.status(400).json({ error: 'Validation failed', details: { appointment_time: 'That time has already passed today' } });
    }

    const book = db.transaction(() => {
      let patient = q.findPatient.get(email);
      if (patient) {
        q.updatePatient.run(name, phone, patient.id);
      } else {
        const info = q.insertPatient.run(name, email, phone);
        patient = { id: info.lastInsertRowid };
      }
      const info = q.insertAppt.run(patient.id, doctorId, date, time, reason);
      return q.apptById.get(info.lastInsertRowid);
    });

    try {
      const appt = book();
      res.status(201).json({ message: 'Appointment booked successfully', appointment: appt });
    } catch (err) {
      if (err && String(err.code).startsWith('SQLITE_CONSTRAINT')) {
        return res.status(409).json({ error: 'This time slot is already booked for the selected doctor' });
      }
      console.error('Booking failed:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  app.patch('/api/appointments/:id/status', (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid appointment id' });
    const status = String((req.body || {}).status || '');
    if (!STATUSES.includes(status)) {
      return res.status(400).json({ error: `status must be one of: ${STATUSES.join(', ')}` });
    }
    const existing = q.apptById.get(id);
    if (!existing) return res.status(404).json({ error: 'Appointment not found' });

    try {
      q.updateStatus.run(status, id);
    } catch (err) {
      if (err && String(err.code).startsWith('SQLITE_CONSTRAINT')) {
        return res.status(409).json({ error: 'Cannot reopen: that slot has since been booked by someone else' });
      }
      throw err;
    }
    res.json({ message: 'Status updated', appointment: q.apptById.get(id) });
  });

  // ---------- Admin stats ----------
  app.get('/api/stats', (req, res) => {
    const c = q.counts.get();
    res.json({
      total_doctors: q.doctorCount.get().n,
      total_appointments: c.total || 0,
      pending: c.pending || 0,
      confirmed: c.confirmed || 0,
      cancelled: c.cancelled || 0,
      completed: c.completed || 0,
    });
  });

  // ---------- Fallbacks ----------
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body' });
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}

module.exports = { createApp, todayStr };
