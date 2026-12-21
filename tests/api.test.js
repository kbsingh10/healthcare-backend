'use strict';

process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDatabase } = require('../src/db');
const { createApp } = require('../src/app');

let server, base, db;

// Next date (>= tomorrow) that falls on one of the given weekday names.
function nextDate(days, skip = 1) {
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const d = new Date();
  d.setDate(d.getDate() + skip);
  for (let i = 0; i < 14; i++) {
    if (days.includes(names[d.getDay()])) {
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${d.getFullYear()}-${m}-${day}`;
    }
    d.setDate(d.getDate() + 1);
  }
  throw new Error('no date');
}

const call = async (method, path, body) => {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
};

test.before(async () => {
  db = openDatabase(':memory:');
  const app = createApp(db);
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => { server.close(); db.close(); });

const goodBooking = (over = {}) => ({
  patient_name: 'Test Patient',
  email: 'test.patient@example.com',
  phone: '+977-9800000000',
  doctor_id: 1,
  appointment_date: nextDate(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']),
  appointment_time: '09:00',
  reason: 'Routine checkup',
  ...over,
});

test('GET /api/health', async () => {
  const r = await call('GET', '/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'ok');
});

test('GET /api/doctors lists seeded doctors', async () => {
  const r = await call('GET', '/api/doctors');
  assert.equal(r.status, 200);
  assert.ok(r.body.length >= 6);
  assert.ok(Array.isArray(r.body[0].time_slots));
});

test('search doctors by specialization', async () => {
  const r = await call('GET', '/api/doctors?specialization=Cardiology');
  assert.equal(r.status, 200);
  assert.ok(r.body.length >= 1);
  assert.ok(r.body.every(d => d.specialization === 'Cardiology'));
});

test('GET /api/doctors/:id returns details, 404 and 400', async () => {
  assert.equal((await call('GET', '/api/doctors/1')).status, 200);
  assert.equal((await call('GET', '/api/doctors/9999')).status, 404);
  assert.equal((await call('GET', '/api/doctors/abc')).status, 400);
});

test('GET /api/departments', async () => {
  const r = await call('GET', '/api/departments');
  assert.equal(r.status, 200);
  assert.ok(r.body.some(d => d.name === 'Cardiology'));
});

test('incomplete form is rejected with 400', async () => {
  const r = await call('POST', '/api/appointments', { patient_name: 'X' });
  assert.equal(r.status, 400);
  assert.ok(r.body.details.email);
  assert.ok(r.body.details.reason);
});

test('past date is rejected', async () => {
  const r = await call('POST', '/api/appointments', goodBooking({ appointment_date: '2020-01-06' }));
  assert.equal(r.status, 400);
  assert.match(r.body.details.appointment_date, /past/i);
});

test('booking succeeds and duplicate slot is rejected', async () => {
  const body = goodBooking();
  const first = await call('POST', '/api/appointments', body);
  assert.equal(first.status, 201);
  assert.equal(first.body.appointment.status, 'Pending');

  const dup = await call('POST', '/api/appointments', goodBooking({
    patient_name: 'Someone Else', email: 'other@example.com',
  }));
  assert.equal(dup.status, 409);
  assert.match(dup.body.error, /already booked/i);
});

test('unavailable doctor cannot be booked', async () => {
  const r = await call('POST', '/api/appointments', goodBooking({
    doctor_id: 7, appointment_date: nextDate(['Mon', 'Wed', 'Fri']), appointment_time: '09:00',
  }));
  assert.equal(r.status, 409);
  assert.match(r.body.error, /unavailable/i);
});

test('doctor day / slot constraints are enforced', async () => {
  // Doctor 2 works Mon, Wed, Fri only
  const tue = nextDate(['Tue']);
  const r1 = await call('POST', '/api/appointments', goodBooking({ doctor_id: 2, appointment_date: tue, appointment_time: '10:00' }));
  assert.equal(r1.status, 409);
  const r2 = await call('POST', '/api/appointments', goodBooking({
    doctor_id: 2, appointment_date: nextDate(['Mon']), appointment_time: '03:33',
  }));
  assert.equal(r2.status, 409);
});

test('appointments list, search and filters', async () => {
  const all = await call('GET', '/api/appointments');
  assert.equal(all.status, 200);
  assert.ok(all.body.length >= 1);

  const byEmail = await call('GET', '/api/appointments?search=test.patient');
  assert.ok(byEmail.body.length >= 1);

  const none = await call('GET', '/api/appointments?search=nobody-matches-this');
  assert.deepEqual(none.body, []);

  const badStatus = await call('GET', '/api/appointments?status=Nope');
  assert.equal(badStatus.status, 400);
});

test('status updates work and cancelled slots are re-bookable', async () => {
  const list = await call('GET', '/api/appointments?status=Pending');
  const appt = list.body[0];

  const bad = await call('PATCH', `/api/appointments/${appt.id}/status`, { status: 'Bogus' });
  assert.equal(bad.status, 400);

  const ok = await call('PATCH', `/api/appointments/${appt.id}/status`, { status: 'Confirmed' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.appointment.status, 'Confirmed');

  const missing = await call('PATCH', '/api/appointments/99999/status', { status: 'Confirmed' });
  assert.equal(missing.status, 404);

  await call('PATCH', `/api/appointments/${appt.id}/status`, { status: 'Cancelled' });
  const rebook = await call('POST', '/api/appointments', goodBooking({
    patient_name: 'Rebooker', email: 'rebook@example.com',
    appointment_date: appt.date, appointment_time: appt.time, doctor_id: appt.doctor_id,
  }));
  assert.equal(rebook.status, 201);
});

test('GET /api/stats counts', async () => {
  const r = await call('GET', '/api/stats');
  assert.equal(r.status, 200);
  assert.equal(r.body.total_appointments,
    r.body.pending + r.body.confirmed + r.body.cancelled + r.body.completed);
});

test('SQL injection attempt is treated as plain data', async () => {
  const r = await call('GET', `/api/appointments?search=${encodeURIComponent("' OR 1=1; DROP TABLE patients;--")}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, []);
  assert.equal((await call('GET', '/api/appointments')).status, 200);
});

test('unknown API route returns 404 JSON', async () => {
  const r = await call('GET', '/api/nope');
  assert.equal(r.status, 404);
});
