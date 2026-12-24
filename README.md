# Healthcare Appointment & Patient Management System — Backend (v1)

Node.js 22 + Express API with SQLite, running on an Ubuntu VM behind Nginx, managed by **systemd**, and delivered by **GitHub Actions** on a **self-hosted runner**.

The React frontend is in the companion repo **healthcare-frontend**. This README is the full implementation guide for the whole v1 system (VM, Nginx, systemd, runners, DNS, tests).

> All patient data is fictional. No real patient records are used.

**Contents**

1. [Architecture](#1-architecture)
2. [Screenshot convention](#2-screenshot-convention)
3. [Step 1 — Create the VM](#3-step-1--create-the-vm)
4. [Step 2 — Run the backend locally](#4-step-2--run-the-backend-locally)
5. [Step 3 — Push to GitHub over SSH](#5-step-3--push-to-github-over-ssh)
6. [Step 4 — Prepare the server](#6-step-4--prepare-the-server)
7. [Step 5 — Install the self-hosted runner](#7-step-5--install-the-self-hosted-runner)
8. [Step 6 — CI/CD pipeline](#8-step-6--cicd-pipeline)
9. [Step 7 — systemd service](#9-step-7--systemd-service)
10. [Step 8 — Domain name (Cloudflare)](#10-step-8--domain-name-cloudflare)
11. [Database design and API](#11-database-design-and-api)
12. [Step 9 — Test plan](#12-step-9--test-plan-task-10)
13. [Troubleshooting](#13-troubleshooting)
14. [Screenshot checklist](#14-screenshot-checklist)

---

## 1. Architecture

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
| `/var/lib/healthcare` | SQLite database, **outside** the deploy folder so it survives redeploys | `healthcare:healthcare` (750) |

![Architecture diagram](docs/screenshots/backend-00-architecture.png)

> 📸 **Recommended image:** an architecture diagram (draw.io / Excalidraw) of the box diagram above. Save as `docs/screenshots/backend-00-architecture.png`.

---

## 2. Screenshot convention

Every step below has an image placeholder and a blue box that says what to capture. To fill them in:

1. Create the folder once: `mkdir -p docs/screenshots`
2. Take the screenshot (Mac: `Cmd+Shift+4`; show the **command and its output**, and the browser address bar for web pages).
3. Save it with the exact file name shown in the placeholder.
4. Commit: `git add docs && git commit -m "docs: add screenshots" && git push`

Tips: hide secrets (runner registration tokens, API tokens, passwords) before capturing. Crop to the relevant part. PNG, under 500 KB each.

---

## 3. Step 1 — Create the VM

Requirements: Ubuntu 22.04, 2 CPU, 2 GB RAM (4 GB recommended), 20 GB disk. Tools on the Mac: VirtualBox + Vagrant.

`Vagrantfile`:

```ruby
Vagrant.configure("2") do |config|
  config.vm.box = "ubuntu/jammy64"
  config.vm.hostname = "healthcare"
  config.vm.network "private_network", ip: "192.168.56.10"
  config.vm.network "public_network"          # bridged: reachable from phone on same Wi-Fi
  config.vm.provider "virtualbox" do |vb|
    vb.cpus = 2
    vb.memory = 2048
  end
end
```

```bash
vagrant up
vagrant ssh
```

Inside the VM check the basics:

```bash
lsb_release -a
nproc && free -h && df -h /
ip -4 -o addr show
```

![vagrant up finished](docs/screenshots/backend-01-vagrant-up.png)

> 📸 **Capture:** terminal after `vagrant up` completes, then `vagrant ssh` and the output of `lsb_release -a`, `nproc`, `free -h`, `df -h /`.

![VM IP addresses](docs/screenshots/backend-02-vm-ip.png)

> 📸 **Capture:** output of `ip -4 -o addr show` (the bridged/LAN address is the one you will use in DNS and on your phone).

---

## 4. Step 2 — Run the backend locally

On your Mac (or inside the VM):

```bash
git clone git@github.com:<your-user>/healthcare-backend.git
cd healthcare-backend
npm ci
npm test               # 15 API tests (in-memory database)
npm run dev            # API on http://127.0.0.1:3000, DB in ./dev.db
```

Check it:

```bash
curl -i http://127.0.0.1:3000/api/health
curl -s http://127.0.0.1:3000/api/doctors | head -c 400
```

![npm test passing](docs/screenshots/backend-03-npm-test.png)

> 📸 **Capture:** terminal showing `npm test` with all 15 tests passing (`pass 15`, `fail 0`).

![API health response](docs/screenshots/backend-04-api-health.png)

> 📸 **Capture:** `curl -i /api/health` (HTTP 200 and JSON) and the doctors JSON.

---

## 5. Step 3 — Push to GitHub over SSH

```bash
# one-time identity (needed for commits)
git config --global user.name  "Your Name"
git config --global user.email "you@example.com"

# one-time SSH key
ssh-keygen -t ed25519 -C "you@example.com"
cat ~/.ssh/id_ed25519.pub          # add at GitHub → Settings → SSH and GPG keys
ssh -T git@github.com              # "Hi <user>! You've successfully authenticated"

# in the project folder (NOT your home folder)
cd healthcare-backend
git init -b main
git add .
git commit -m "Initial backend"
git remote add origin git@github.com:<your-user>/healthcare-backend.git
git push -u origin main
```

Never commit `node_modules/`, `.env` files or `*.db` files — `.gitignore` already excludes them.

![GitHub SSH test](docs/screenshots/backend-05-ssh-github.png)

> 📸 **Capture:** `ssh -T git@github.com` success message.

![Repository on GitHub](docs/screenshots/backend-06-github-repo.png)

> 📸 **Capture:** the GitHub repository page showing the file list, branch `main` and the latest commit.

---

## 6. Step 4 — Prepare the server

Clone both repos on the VM (any temporary folder) and run the two setup scripts **once**:

```bash
sudo RUNNER_USER=vagrant bash healthcare-backend/deploy/setup-server.sh
sudo bash healthcare-frontend/deploy/setup-nginx.sh
```

> `RUNNER_USER=vagrant` is needed when the runner will run as the `vagrant` user (the common lab setup). Without it the script assumes a dedicated `github-runner` user.

What `setup-server.sh` does:

| Action | Why |
|---|---|
| Installs Git, Node.js 22, Nginx, rsync, ufw, build tools | runtime + `better-sqlite3` build |
| Creates the non-root `healthcare` service user | the API never runs as root |
| Creates `/var/www/healthcare-frontend`, `/opt/healthcare-backend`, `/var/lib/healthcare` with correct owners | least-privilege permissions |
| Installs and enables `healthcare-backend.service` | auto-start after reboot |
| Adds a sudoers file allowing the runner to run **only** restart/start/status of the service, `nginx -t`, and `nginx reload` | passwordless deploys without full sudo |
| Opens only ports 22 and 80 in `ufw` | port 3000 stays private |

Verify:

```bash
node -v && nginx -v
ls -ld /var/www/healthcare-frontend /opt/healthcare-backend /var/lib/healthcare
sudo ufw status
systemctl is-enabled healthcare-backend
```

![setup-server.sh finished](docs/screenshots/backend-07-setup-server.png)

> 📸 **Capture:** the end of the `setup-server.sh` output (no errors).

![Folders and permissions](docs/screenshots/backend-08-permissions.png)

> 📸 **Capture:** `ls -ld` output for the three folders and `sudo ufw status` (only 22 and 80 allowed).

---

## 7. Step 5 — Install the self-hosted runner

Each repository needs **its own** runner (GitHub → repo → **Settings → Actions → Runners → New self-hosted runner → Linux x64**). Run the commands GitHub shows, on the VM, as the runner user.

```bash
mkdir -p ~/actions-runner-backend && cd ~/actions-runner-backend

# 1) download + extract (use the exact version/URL GitHub shows)
curl -o actions-runner-linux-x64.tar.gz -L https://github.com/actions/runner/releases/download/v<VERSION>/actions-runner-linux-x64-<VERSION>.tar.gz
tar xzf actions-runner-linux-x64.tar.gz

# 2) register (token is shown once on the GitHub page; do not publish it)
./config.sh --url https://github.com/<your-user>/healthcare-backend --token <TOKEN>

# 3) install as a service so it survives reboot
sudo ./svc.sh install vagrant
sudo ./svc.sh start
sudo ./svc.sh status
```

> Do step 1 before step 2 — `./config.sh: No such file or directory` means the download/extract was skipped.

Repeat in a different folder (`~/actions-runner-frontend`) for the frontend repo. The workflows use `runs-on: [self-hosted, linux]`.

![Runner registered and idle](docs/screenshots/backend-09-runner-idle.png)

> 📸 **Capture:** GitHub → Settings → Actions → Runners showing the runner with status **Idle** (green).

![Runner service active](docs/screenshots/backend-10-runner-service.png)

> 📸 **Capture:** `sudo ./svc.sh status` showing `active (running)`.

---

## 8. Step 6 — CI/CD pipeline

`.github/workflows/deploy.yml` runs on every push to `main`:

| # | Step | Purpose |
|---|---|---|
| 1 | checkout | get the code |
| 2 | setup Node 22 | runtime |
| 3 | `npm ci` | clean, reproducible install |
| 4 | syntax check | catch broken JS early |
| 5 | `npm test` | 15 API tests |
| 6 | `rsync` to `/opt/healthcare-backend` | deploy (database lives elsewhere, untouched) |
| 7 | `npm ci --omit=dev` | production dependencies |
| 8 | `sudo systemctl restart healthcare-backend` | load new code |
| 9 | verify `is-active` | service is up |
| 10 | `curl /api/health` | application answers |

Trigger a deploy:

```bash
echo "// deploy test" >> src/server.js     # or edit any file
git add . && git commit -m "Trigger deploy" && git push
```

Open the repo → **Actions** tab and watch the run.

**Secrets:** nothing sensitive is needed in v1. If you add some (SMTP password…), store them as GitHub Actions secrets and write them to `/etc/healthcare/backend.env` (loaded by systemd `EnvironmentFile`). Never commit credentials.

![Actions workflow list](docs/screenshots/backend-11-actions-run.png)

> 📸 **Capture:** the Actions tab with a green ✔ run of *Deploy Backend*.

![Workflow step details](docs/screenshots/backend-12-actions-steps.png)

> 📸 **Capture:** the expanded run showing every step green (test, rsync, restart, health check).

---

## 9. Step 7 — systemd service

The unit (`deploy/healthcare-backend.service`) runs as the non-root `healthcare` user, working directory `/opt/healthcare-backend`, `Restart=on-failure`, and may write only to `/var/lib/healthcare`. It binds to `127.0.0.1` so the API is not public.

Demo commands (Task requirement):

```bash
sudo systemctl status healthcare-backend
sudo systemctl stop healthcare-backend
sudo systemctl start healthcare-backend
sudo systemctl restart healthcare-backend
sudo systemctl enable healthcare-backend
sudo journalctl -u healthcare-backend -n 50 --no-pager
```

Proof that the API is not public:

```bash
curl -i http://127.0.0.1:3000/api/health      # on the VM: works
curl -i http://<VM-IP>:3000/api/health         # from your Mac: must FAIL
curl -i http://<VM-IP>/api/health              # through Nginx: works
```

![systemctl status](docs/screenshots/backend-13-systemctl-status.png)

> 📸 **Capture:** `systemctl status healthcare-backend` showing **active (running)** and enabled.

![Port 3000 blocked externally](docs/screenshots/backend-14-port-3000-blocked.png)

> 📸 **Capture (from the Mac):** `curl http://<VM-IP>:3000/api/health` failing, and `curl http://<VM-IP>/api/health` succeeding.

![Reboot proof](docs/screenshots/backend-15-reboot.png)

> 📸 **Capture:** after `sudo reboot` and reconnecting, `systemctl status healthcare-backend` is active again without manual start.

---

## 10. Step 8 — Domain name (Cloudflare)

1. Cloudflare dashboard → your zone → **DNS → Add record**
2. Type `A`, Name `health` (→ `health.kbsingh.com.np`), IPv4 = VM LAN IP, **Proxy status: DNS only** (grey cloud — a private IP cannot be proxied).
3. Check from the Mac:

```bash
dig +short health.kbsingh.com.np
curl -i http://health.kbsingh.com.np/api/health
```

Notes: a private (192.168.x.x) address works only for devices on the same network. If your router blocks private answers ("DNS rebind protection") test with `dig @1.1.1.1 <name>` or add a hosts-file entry on the Mac.

![Cloudflare DNS record](docs/screenshots/backend-16-cloudflare-dns.png)

> 📸 **Capture:** the Cloudflare DNS table with the `A` record (DNS only).

![Site on custom domain](docs/screenshots/backend-17-domain-browser.png)

> 📸 **Capture:** browser showing the homepage on your domain (address bar visible), ideally also on your phone over Wi-Fi.

---

## 11. Database design and API

```
doctors 1 ──< appointments >── 1 patients
```

| Table | Columns |
|---|---|
| `doctors` | `id` PK, `name`, `specialization`, `experience`, `consultation_fee`, `availability` (`Available`/`Unavailable`), `available_days`, `time_slots` |
| `patients` | `id` PK, `name`, `email` UNIQUE, `phone` |
| `appointments` | `id` PK, `patient_id` FK, `doctor_id` FK, `appointment_date`, `appointment_time`, `reason`, `status` (`Pending`/`Confirmed`/`Cancelled`/`Completed`), `created_at` |

Double booking is blocked **in the database**:

```sql
CREATE UNIQUE INDEX ux_active_slot
  ON appointments (doctor_id, appointment_date, appointment_time)
  WHERE status <> 'Cancelled';
```

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/health` | Health check |
| GET | `/api/doctors` | List doctors (`?specialization=`, `?search=`, `?available=true`) |
| GET | `/api/doctors/:id` | Details (`?date=YYYY-MM-DD` adds free/booked slots) |
| GET | `/api/appointments` | List (`?search=`, `?date=`, `?status=`, `?doctor_id=`) |
| POST | `/api/appointments` | Create appointment |
| PATCH | `/api/appointments/:id/status` | Body `{"status":"Confirmed"}` |
| GET | `/api/departments` | Departments with doctor counts |
| GET | `/api/stats` | Counts for the admin dashboard |

Status codes: `200`, `201`, `400` validation, `404` not found, `409` conflict (slot taken / unavailable), `500`. All SQL uses prepared statements.

Inspect the database on the VM:

```bash
sudo apt-get install -y sqlite3
sudo -u healthcare sqlite3 /var/lib/healthcare/healthcare.db
sqlite> .tables
sqlite> SELECT id,name,specialization FROM doctors LIMIT 5;
sqlite> .quit            -- if the prompt shows ...> type ;  or press Ctrl+D
```

![ER diagram](docs/screenshots/backend-18-er-diagram.png)

> 📸 **Recommended image:** a small ER diagram of the 3 tables (draw.io / dbdiagram.io).

![SQLite tables](docs/screenshots/backend-19-sqlite-tables.png)

> 📸 **Capture:** `.tables` and a `SELECT` on `doctors` / `appointments` in the `sqlite3` shell.

---

## 12. Step 9 — Test plan (Task 10)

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

Rows 3–9 are covered at API level by `npm test`. Rows 10–13 must be done on the VM. Tick the Result column and keep one screenshot per row.

![Test case 4 booking](docs/screenshots/backend-20-test-booking.png)

> 📸 **Capture:** booking confirmation page (test 4).

![Test case 7 duplicate slot](docs/screenshots/backend-21-test-duplicate.png)

> 📸 **Capture:** the error shown when the same slot is booked twice (test 7), or `curl` showing HTTP 409.

---

## 13. Troubleshooting

| Symptom | Root cause | Fix |
|---|---|---|
| `fatal: unable to auto-detect email` / "empty ident name" | Git identity not set | `git config --global user.name/user.email` |
| Repo created in the home folder (`git status` lists your whole home) | `git init` ran in `~` | `rm -rf ~/.git`, then `git init` inside the project folder |
| `./config.sh: No such file or directory` | Runner not downloaded/extracted | Run the `curl` and `tar` steps first |
| Deploy step: `rsync: Permission denied` on `/opt/healthcare-backend` | Runner user is not the folder owner (runs as `vagrant`) | `sudo RUNNER_USER=vagrant bash deploy/setup-server.sh` or `sudo chown -R vagrant:healthcare /opt/healthcare-backend` |
| `sudo: a password is required` in workflow | Missing sudoers entry for runner user | Re-run `setup-server.sh`; check `/etc/sudoers.d/healthcare-deploy` |
| `502 Bad Gateway` on `/api/...` | Backend crashed or stopped | `systemctl status healthcare-backend`; `journalctl -u healthcare-backend -n 50` |
| `unable to open database file` | `/var/lib/healthcare` not owned by `healthcare` | `sudo chown -R healthcare:healthcare /var/lib/healthcare && sudo chmod 750 /var/lib/healthcare` |
| `npm ci --omit=dev` fails building `better-sqlite3` | No build tools / network | `sudo apt-get install -y build-essential python3` |
| Refreshing `/doctors` gives Nginx 404 | Missing SPA fallback | Keep `try_files $uri $uri/ /index.html;` |
| Workflow stays "Queued" | Runner offline / not registered for that repo | `sudo ./svc.sh status` in the runner folder; one runner per repo |
| Works on the Mac but not on the phone | Phone on another network / DNS returns a private IP | Same Wi-Fi, bridged network, or Cloudflare Tunnel |
| Port 3000 reachable from outside | `HOST` not loopback / firewall open | Keep `HOST=127.0.0.1` in the unit; `ufw status` must not list 3000 |

---

## 14. Screenshot checklist

| File | What it proves |
|---|---|
| `backend-00-architecture.png` | Architecture |
| `backend-01-vagrant-up.png`, `02-vm-ip.png` | VM created, IP |
| `backend-03-npm-test.png`, `04-api-health.png` | API works locally |
| `backend-05-ssh-github.png`, `06-github-repo.png` | GitHub over SSH |
| `backend-07-setup-server.png`, `08-permissions.png` | Server prepared securely |
| `backend-09-runner-idle.png`, `10-runner-service.png` | Self-hosted runner |
| `backend-11-actions-run.png`, `12-actions-steps.png` | CI/CD green |
| `backend-13-systemctl-status.png`, `14-port-3000-blocked.png`, `15-reboot.png` | systemd + not public |
| `backend-16-cloudflare-dns.png`, `17-domain-browser.png` | Domain |
| `backend-18-er-diagram.png`, `19-sqlite-tables.png` | Database |
| `backend-20-test-booking.png`, `21-test-duplicate.png` | Tests |
