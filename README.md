# Healthcare Appointment System — Backend (v1)

Node.js + Express API with SQLite. Runs on an Ubuntu VM behind Nginx, managed by systemd, deployed by GitHub Actions on a self-hosted runner.

Frontend repo: **healthcare-frontend**. All patient data is fictional.

## Architecture

```
Browser → Nginx :80 ─┬─ /      → React build   (/var/www/healthcare-frontend)
                     └─ /api/  → Node.js API   (127.0.0.1:3000, /opt/healthcare-backend)
                                      └─ SQLite (/var/lib/healthcare/healthcare.db)

GitHub push → GitHub Actions → self-hosted runner (on the VM) → deploy
```

> 📷 Screenshot: architecture diagram (draw.io or Excalidraw).

---

## Part A — Infrastructure setup

### A1. Tools on your Mac
Install **VirtualBox** and **Vagrant**.

### A2. Create the VM
`Vagrantfile`:

```ruby
Vagrant.configure("2") do |config|
  config.vm.box = "ubuntu/jammy64"
  config.vm.hostname = "healthcare"
  config.vm.network "private_network", ip: "192.168.56.10"
  config.vm.network "public_network"      # bridged, so your phone can reach it
  config.vm.provider "virtualbox" do |vb|
    vb.cpus = 2
    vb.memory = 2048
  end
end
```

```bash
vagrant up
vagrant ssh
ip -4 -o addr show        # note the LAN IP (192.168.x.x)
```

> 📷 Screenshot: `vagrant up` finished, and the `ip` output.

### A3. Get the code onto the VM
```bash
git clone git@github.com:<you>/healthcare-backend.git
git clone git@github.com:<you>/healthcare-frontend.git
```
(Set up Git first: `git config --global user.name "…"` and `user.email "…"`, add your SSH key to GitHub, test with `ssh -T git@github.com`.)

### A4. Prepare the server (run once)
```bash
sudo RUNNER_USER=vagrant bash healthcare-backend/deploy/setup-server.sh
sudo bash healthcare-frontend/deploy/setup-nginx.sh
```
This installs Node 22, Nginx and tools; creates the `healthcare` service user; creates the three folders with correct owners; installs the systemd service; allows the runner to restart only the app and reload Nginx; opens only ports 22 and 80.

Check:
```bash
ls -ld /var/www/healthcare-frontend /opt/healthcare-backend /var/lib/healthcare
sudo ufw status
sudo nginx -t
```

> 📷 Screenshot: the three folders with owners, and `ufw status` (only 22 and 80).

### A5. Install the GitHub runner (one per repo)
GitHub → repo → **Settings → Actions → Runners → New self-hosted runner → Linux x64**. On the VM:

```bash
mkdir ~/actions-runner-backend && cd ~/actions-runner-backend
curl -o runner.tar.gz -L <download URL from GitHub>
tar xzf runner.tar.gz
./config.sh --url https://github.com/<you>/healthcare-backend --token <TOKEN>
sudo ./svc.sh install vagrant
sudo ./svc.sh start
```
Repeat with `actions-runner-frontend` for the frontend repo.

> 📷 Screenshot: GitHub Runners page showing the runner **Idle**.

### A6. Domain (optional)
Cloudflare → DNS → add `A` record `health` → VM LAN IP, **DNS only** (grey cloud). Test: `dig +short health.kbsingh.com.np`.

> 📷 Screenshot: the Cloudflare DNS record.

---

## Part B — Run and deploy the application

### B1. Run locally
```bash
cd healthcare-backend
npm ci
npm test              # 15 tests
npm run dev           # http://127.0.0.1:3000
curl -i http://127.0.0.1:3000/api/health
```

> 📷 Screenshot: `npm test` all passing, and the health response.

### B2. Deploy
Push to `main`. The workflow runs: `npm ci` → syntax check → tests → rsync to `/opt/healthcare-backend` → `npm ci --omit=dev` → restart service → health check.

```bash
git add . && git commit -m "Deploy" && git push
```

> 📷 Screenshot: GitHub **Actions** run with all steps green.

### B3. systemd
```bash
sudo systemctl status healthcare-backend
sudo systemctl restart healthcare-backend
sudo journalctl -u healthcare-backend -n 50 --no-pager
```
The service runs as a non-root user and listens on `127.0.0.1` only.

```bash
curl http://<VM-IP>/api/health        # works (via Nginx)
curl http://<VM-IP>:3000/api/health   # must fail (not public)
```

> 📷 Screenshot: `systemctl status` showing active (running); the failed port-3000 request.

### B4. Open the site
Browse to `http://<VM-IP>/` or your domain.

> 📷 Screenshot: homepage in the browser (address bar visible).

---

## Database and API

Tables: `doctors`, `patients`, `appointments` (patient → many appointments ← doctor).

Double booking is blocked by the database:
```sql
CREATE UNIQUE INDEX ux_active_slot
  ON appointments (doctor_id, appointment_date, appointment_time)
  WHERE status <> 'Cancelled';
```

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/health` | Health check |
| GET | `/api/doctors` | List (`?specialization=`, `?search=`, `?available=true`) |
| GET | `/api/doctors/:id` | Details (`?date=` adds free slots) |
| GET | `/api/appointments` | List (`?search=`, `?date=`, `?status=`) |
| POST | `/api/appointments` | Book |
| PATCH | `/api/appointments/:id/status` | Change status |
| GET | `/api/departments` | Departments |
| GET | `/api/stats` | Admin counts |

View data: `sudo -u healthcare sqlite3 /var/lib/healthcare/healthcare.db` then `.tables`.

> 📷 Screenshot: ER diagram, or `.tables` and a `SELECT` in sqlite3.

---

## Test checklist

| # | Test | Expected |
|---|---|---|
| 1 | Open website | Homepage loads |
| 2 | View / search doctors | Matching list |
| 3 | Book appointment | Confirmation |
| 4 | Empty form | Validation errors |
| 5 | Past date | Rejected (400) |
| 6 | Same slot twice | Rejected (409) |
| 7 | My Appointments | Booking listed |
| 8 | Admin changes status | Status updates |
| 9 | Restart backend | API returns |
| 10 | Reboot VM | App starts by itself |
| 11 | Push frontend / backend change | Auto-deploy |

> 📷 Screenshot: one per row you demonstrate (booking confirmation, duplicate-slot error, admin status change).

---

## Troubleshooting

| Problem | Fix |
|---|---|
| Git "empty ident name" | Set `user.name` and `user.email` |
| `git status` shows your whole home folder | `rm -rf ~/.git`, run `git init` inside the project |
| `./config.sh: No such file` | Download and extract the runner first |
| `rsync: Permission denied` in deploy | `sudo RUNNER_USER=vagrant bash deploy/setup-server.sh` |
| `sudo: a password is required` | Re-run `setup-server.sh` (sudoers file) |
| 502 on `/api` | `systemctl status healthcare-backend`, check `journalctl` |
| `unable to open database file` | `sudo chown -R healthcare:healthcare /var/lib/healthcare` |
| Refresh on `/doctors` gives 404 | Keep `try_files $uri $uri/ /index.html;` in Nginx |
| Workflow stuck "Queued" | Runner offline; each repo needs its own runner |
| Phone can't open site | Same Wi-Fi + bridged VM network |
