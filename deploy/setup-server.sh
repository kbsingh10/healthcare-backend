#!/usr/bin/env bash
# One-time Ubuntu VM preparation for the Healthcare app (Day 1 + Day 5).
# Run as a sudo-capable user:  sudo bash deploy/setup-server.sh
# Safe to re-run.
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "Run with sudo: sudo bash $0" >&2
  exit 1
fi

RUNNER_USER="${RUNNER_USER:-github-runner}"   # user that owns the GitHub Actions runner
SERVICE_USER="healthcare"                     # non-root user the API runs as
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "==> Installing packages (git, curl, rsync, nginx, ufw)"
apt-get update -y
apt-get install -y git curl rsync nginx ufw ca-certificates build-essential python3

if ! command -v node >/dev/null || [[ "$(node -v | cut -d. -f1 | tr -d v)" -lt 20 ]]; then
  echo "==> Installing Node.js 22 (NodeSource)"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
node -v && npm -v

echo "==> Creating users"
id -u "$SERVICE_USER" >/dev/null 2>&1 || useradd --system --home /var/lib/healthcare --shell /usr/sbin/nologin "$SERVICE_USER"
id -u "$RUNNER_USER"  >/dev/null 2>&1 || useradd --create-home --shell /bin/bash "$RUNNER_USER"

echo "==> Creating directories and permissions"
# Frontend: written by the runner, read by nginx (www-data)
install -d -o "$RUNNER_USER" -g www-data -m 755 /var/www/healthcare-frontend
# Backend code: written by the runner, read by the service user
install -d -o "$RUNNER_USER" -g "$SERVICE_USER" -m 750 /opt/healthcare-backend
# Database: owned by the service user only, OUTSIDE the deploy directory (survives redeploys)
install -d -o "$SERVICE_USER" -g "$SERVICE_USER" -m 750 /var/lib/healthcare
# Optional env/secrets file location
install -d -o root -g "$SERVICE_USER" -m 750 /etc/healthcare

echo "==> Installing systemd service"
install -m 644 "$HERE/healthcare-backend.service" /etc/systemd/system/healthcare-backend.service
systemctl daemon-reload
systemctl enable healthcare-backend   # auto-start after reboot (starts once first deploy finishes)

echo "==> Allowing the runner to restart services without a password (only these commands)"
SUDOERS=/etc/sudoers.d/healthcare-deploy
cat > "$SUDOERS" <<EOF
$RUNNER_USER ALL=(root) NOPASSWD: /usr/bin/systemctl restart healthcare-backend, \\
  /usr/bin/systemctl start healthcare-backend, \\
  /usr/bin/systemctl is-active healthcare-backend, \\
  /usr/bin/systemctl status healthcare-backend, \\
  /usr/sbin/nginx -t, \\
  /usr/bin/systemctl reload nginx
EOF
chmod 440 "$SUDOERS"
visudo -cf "$SUDOERS"

echo "==> Firewall: only SSH and HTTP are public (port 3000 stays closed)"
ufw allow OpenSSH
ufw allow 80/tcp
ufw --force enable

echo
echo "Done. Next: install the GitHub Actions runner as '$RUNNER_USER', then run frontend deploy/setup-nginx.sh"
