# Healthcare Appointment & Patient Management System — Backend

Node.js + Express API with SQLite. Deployed on an Ubuntu VM behind Nginx, managed by systemd, and delivered by GitHub Actions on a self-hosted runner.

The React frontend lives in the companion repo **healthcare-frontend**. This README covers the whole system (architecture, server setup, deployment, testing, troubleshooting).

> All patient data is fictional. No real patient records are used.

## Architecture

```
            Patient / Admin
                   |
              Web Browser
                   |
              NGINX :80
         +---------+----------+
         |                    |
   React build           /api/ requests
 /var/www/healthcare-       |
      frontend              v
                    Node.js + Express
                   127.0.0.1:3000 (loopback only)
                   /opt/healthcare-backend
                            |
                         SQLite
                  /var/lib/healthcare/healthcare.db

  GitHub repos -> GitHub Actions -> self-hosted runner (on the VM) -> deploy
```

| Path | Purpose | Owner |
|---|---|---|
| `/var/www/healthcare-frontend` | React production build served by Nginx | `github-runner:www-data` (755) |
| `/opt/healthcare-backend` | Backend code (replaced on every deploy) | `github-runner:healthcare` (750) |
| `/var/lib/healthcare` | SQLite database, **outside** the deploy dir | `healthcare:healthcare` (750) |

## Database design

```
doctors 1 ──< appointments >── 1 patients
```

| Table | Columns |
|---|---|
| `doctors` | `id` PK, `name`, `specialization`, `experience`, `consultation_fee`, `availability` (`Available`/`Unavailable`), `available_days`, `time_slots` |
| `patients` | `id` PK, `name`, `email` UNIQUE, `phone` |
| `appointments` | `id` PK, `patient_id` FK→patients, `doctor_id` FK→doctors, `appointment_date`, `appointment_time`, `reason`, `status` (`Pending`/`Confirmed`/`Cancelled`/`Completed`), `created_at` |

`available_days` and `time_slots` are comma-separated lists on `doctors` (to satisfy the "available days / time slots" requirement without extra tables).

Duplicate prevention is enforced **in the database**, not just in code:

```sql
CREATE UNIQUE INDEX ux_active_slot
  ON appointments (doctor_id, appointment_date, appointment_time)
  WHERE status <> 'Cancelled';
```

Two simultaneous requests for the same slot cannot both succeed, and cancelling an appointment frees its slot.

## API

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/health` | Health check |
| GET | `/api/doctors` | List doctors (`?specialization=`, `?search=`, `?available=true`) |
| GET | `/api/doctors/:id` | Doctor details (`?date=YYYY-MM-DD` adds free/booked slots for that day) |
| GET | `/api/appointments` | List (`?search=` name/email, `?date=`, `?status=`, `?doctor_id=`) |
| POST | `/api/appointments` | Create appointment |
| PATCH | `/api/appointments/:id/status` | Body `{"status":"Confirmed"}` |
| GET | `/api/departments` | Departments with doctor counts |
| GET | `/api/stats` | Counts for the admin dashboard |

Status codes: `200`, `201` created, `400` validation error, `404` not found, `409` conflict (slot taken / doctor unavailable / doctor not working that day), `500`.

All SQL uses prepared statements with bound parameters.

## Local development

```bash
npm ci
npm test               # 15 API tests (in-memory database)
npm run dev            # API on http://127.0.0.1:3000, DB in ./dev.db
```

Frontend (second repo): `npm ci && npm run dev` — Vite proxies `/api` to port 3000.

## Server setup (Ubuntu 22.04/24.04 VM — one time)

**Day 1–5 checklist.** Requirements: 2 CPU, 2 GB RAM, 20 GB disk.

1. Clone both repos on the VM (any temp location) and run:
   ```bash
   sudo bash healthcare-backend/deploy/setup-server.sh
   sudo bash healthcare-frontend/deploy/setup-nginx.sh
   ```
   This installs Git, Node.js 22, Nginx, creates the `healthcare` service user and `github-runner` user, creates the three directories with correct permissions, installs and enables `healthcare-backend.service`, grants the runner passwordless sudo for **only** the restart/reload/`nginx -t` commands, and opens only ports 22 and 80 in the firewall.

2. Install the self-hosted runner **for each repo** (GitHub → repo → Settings → Actions → Runners → New self-hosted runner → Linux x64). Run the commands GitHub shows as the `github-runner` user:
   ```bash
   sudo -iu github-runner
   mkdir actions-runner-backend && cd actions-runner-backend
   # ...download + ./config.sh --url https://github.com/<you>/healthcare-backend --token <TOKEN>
   sudo ./svc.sh install github-runner && sudo ./svc.sh start   # run svc.sh from a sudo-capable user
   ```
   Repeat in a separate folder (`actions-runner-frontend`) for the frontend repo. The workflows use `runs-on: [self-hosted, linux]`.

3. Push to `main` in each repo. The pipelines deploy automatically.

## CI/CD pipelines

**Backend** (`.github/workflows/deploy.yml`): checkout → setup Node → `npm ci` → syntax check → API tests → rsync to `/opt/healthcare-backend` (database untouched, it lives in `/var/lib/healthcare`) → `npm ci --omit=dev` → restart service → verify `is-active` → `curl /api/health`.

**Frontend**: checkout → setup Node → `npm ci` → lint → build → validate `dist/` → rsync to `/var/www/healthcare-frontend` → `nginx -t` → reload Nginx → check HTTP 200.

**Secrets:** nothing sensitive is required today. If you add some (SMTP password, etc.), store them as GitHub Actions secrets and write them to `/etc/healthcare/backend.env` (loaded by the service through `EnvironmentFile`). Never commit credentials or `.db` files — `.gitignore` already excludes them.

## systemd commands (for the demo)

```bash
sudo systemctl start healthcare-backend
sudo systemctl stop healthcare-backend
sudo systemctl restart healthcare-backend
sudo systemctl status healthcare-backend
sudo systemctl enable healthcare-backend
sudo journalctl -u healthcare-backend -f
```

The unit runs as the non-root `healthcare` user, working directory `/opt/healthcare-backend`, `Restart=on-failure`, and can only write to `/var/lib/healthcare`.

## Verification commands

```bash
curl -i http://127.0.0.1:3000/api/health        # direct to backend (on the VM)
curl -i http://<VM-IP>/api/health               # through Nginx
curl -i http://<VM-IP>:3000/api/health          # must FAIL from another machine (not public)
ls -ld /var/www/healthcare-frontend /opt/healthcare-backend /var/lib/healthcare
```

## Test plan (Task 10)

| # | Test case | Expected | How | Result |
|---|---|---|---|---|
| 1 | Open website | Homepage loads | Browse to `http://<VM-IP>/` | ☐ |
| 2 | View doctors | List appears | Doctors page | ☐ |
| 3 | Search specialization | Matching doctors | Type "Cardiology" | ☐ |
| 4 | Book appointment | Created, confirmation shown | Book page | ☐ |
| 5 | Incomplete form | Validation errors | Submit empty form | ☐ |
| 6 | Past appointment | Rejected | API returns 400 (`npm test` covers it) | ☐ |
| 7 | Occupied slot | Rejected | Book same slot twice → 409 | ☐ |
| 8 | My Appointments | Saved appointments shown | My Appointments page | ☐ |
| 9 | Update status | Status changes | Admin page dropdown | ☐ |
| 10 | Restart backend | API returns | `sudo systemctl restart healthcare-backend` then `curl /api/health` | ☐ |
| 11 | Reboot VM | Auto-starts | `sudo reboot`, then open site | ☐ |
| 12 | Push frontend change | Auto deploy | Edit text, push, watch Actions | ☐ |
| 13 | Push backend change | Auto deploy | Edit, push, watch Actions | ☐ |

Automated coverage: `npm test` runs 15 API tests covering rows 3–9 at the API level (validation, past dates, duplicate slots, status updates, SQL-injection input, unavailable doctors). Rows 10–13 must be done on your VM — tick the Result column and add screenshots as you go.

## Troubleshooting

| Symptom | Root cause | Fix |
|---|---|---|
| `502 Bad Gateway` on `/api/...` | Backend not running or crashed | `sudo systemctl status healthcare-backend`; `sudo journalctl -u healthcare-backend -n 50`; restart |
| Service fails with `EACCES` / "unable to open database file" | `/var/lib/healthcare` not owned by `healthcare`, or unit lost `ReadWritePaths` | `sudo chown -R healthcare:healthcare /var/lib/healthcare && sudo chmod 750 /var/lib/healthcare` |
| Deploy step fails: `sudo: a password is required` | Runner user missing sudoers entry | Re-run `setup-server.sh`; check `/etc/sudoers.d/healthcare-deploy` |
| `npm ci --omit=dev` fails building `better-sqlite3` | Missing build tools or no network to GitHub releases | `sudo apt-get install -y build-essential python3`; check VM internet access |
| Refreshing `/doctors` shows Nginx 404 | Missing SPA fallback | Keep `try_files $uri $uri/ /index.html;` in `location /` |
| Workflow stays "Queued" | Runner offline or not registered for that repo | `sudo ./svc.sh status` in the runner folder; each repo needs its own runner |
| Website shows old version after deploy | Browser cache | Hard refresh; `index.html` is served with `no-cache`, assets are hashed |
| Port 3000 reachable from outside | `HOST` not loopback / firewall open | Keep `HOST=127.0.0.1` in the unit; `sudo ufw status` must not list 3000 |

## Bonus ideas (optional)

Docker Compose, HTTPS via Let's Encrypt (`certbot --nginx`), PostgreSQL, Prometheus/Grafana, database backups (`sqlite3 healthcare.db ".backup backup.db"` on a cron), staging environment.
