'use strict';

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

// Database lives OUTSIDE the deployment directory (/opt/healthcare-backend)
const DB_PATH = process.env.DB_PATH || '/var/lib/healthcare/healthcare.db';

function openDatabase(dbPath = DB_PATH) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  migrate(db);
  seed(db);
  return db;
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS doctors (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      name             TEXT    NOT NULL,
      specialization   TEXT    NOT NULL,
      experience       INTEGER NOT NULL CHECK (experience >= 0),
      consultation_fee REAL    NOT NULL CHECK (consultation_fee >= 0),
      availability     TEXT    NOT NULL DEFAULT 'Available'
                       CHECK (availability IN ('Available', 'Unavailable')),
      available_days   TEXT    NOT NULL DEFAULT 'Mon,Tue,Wed,Thu,Fri',
      time_slots       TEXT    NOT NULL DEFAULT '09:00,10:00,11:00,14:00,15:00,16:00'
    );

    CREATE TABLE IF NOT EXISTS patients (
      id    INTEGER PRIMARY KEY AUTOINCREMENT,
      name  TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      phone TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS appointments (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      patient_id       INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      doctor_id        INTEGER NOT NULL REFERENCES doctors(id)  ON DELETE RESTRICT,
      appointment_date TEXT    NOT NULL,
      appointment_time TEXT    NOT NULL,
      reason           TEXT    NOT NULL,
      status           TEXT    NOT NULL DEFAULT 'Pending'
                       CHECK (status IN ('Pending', 'Confirmed', 'Cancelled', 'Completed')),
      created_at       TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- Same doctor + date + time can only be held by one active appointment.
    -- Cancelled appointments free the slot up again.
    CREATE UNIQUE INDEX IF NOT EXISTS ux_active_slot
      ON appointments (doctor_id, appointment_date, appointment_time)
      WHERE status <> 'Cancelled';

    CREATE INDEX IF NOT EXISTS ix_appointments_date   ON appointments (appointment_date);
    CREATE INDEX IF NOT EXISTS ix_appointments_status ON appointments (status);
  `);
}

// Fictional data only.
const DOCTORS = [
  ['Dr. Anita Sharma', 'Cardiology', 14, 1500, 'Available', 'Mon,Tue,Wed,Thu,Fri', '09:00,10:00,11:00,14:00,15:00'],
  ['Dr. Rajesh Thapa', 'Neurology', 11, 1800, 'Available', 'Mon,Wed,Fri', '10:00,11:00,13:00,14:00,16:00'],
  ['Dr. Sunita Gurung', 'Pediatrics', 9, 1000, 'Available', 'Mon,Tue,Wed,Thu,Fri,Sat', '09:00,10:00,11:00,12:00,15:00'],
  ['Dr. Bikash Rai', 'Orthopedics', 16, 1600, 'Available', 'Tue,Thu,Sat', '09:30,10:30,11:30,14:30,15:30'],
  ['Dr. Mina Shrestha', 'Dermatology', 7, 1200, 'Available', 'Mon,Tue,Thu,Fri', '10:00,11:00,14:00,15:00,16:00'],
  ['Dr. Prakash Adhikari', 'General Medicine', 20, 800, 'Available', 'Mon,Tue,Wed,Thu,Fri,Sat', '08:00,09:00,10:00,11:00,12:00,14:00'],
  ['Dr. Laxmi Karki', 'Gynecology', 12, 1400, 'Unavailable', 'Mon,Wed,Fri', '09:00,10:00,11:00,13:00'],
  ['Dr. Hiroshi Tanaka', 'ENT', 10, 1300, 'Available', 'Tue,Wed,Thu', '09:00,10:00,14:00,15:00'],
];

function seed(db) {
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM doctors').get();
  if (n > 0) return;
  const insert = db.prepare(`
    INSERT INTO doctors (name, specialization, experience, consultation_fee, availability, available_days, time_slots)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const tx = db.transaction(rows => rows.forEach(r => insert.run(...r)));
  tx(DOCTORS);
}

module.exports = { openDatabase, DB_PATH };
