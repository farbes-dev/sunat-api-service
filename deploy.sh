#!/usr/bin/env bash
set -Eeuo pipefail

BRANCH="${1:-main}"

echo "==> [1/6] Descargando ultimos cambios de la rama '$BRANCH'..."
git fetch origin "$BRANCH"
git checkout "$BRANCH"
git pull origin "$BRANCH"

echo "==> [2/6] Instalando dependencias..."
pnpm install --frozen-lockfile

echo "==> [3/6] Compilando TypeScript y assets..."
pnpm run build

echo "==> [4/6] Ejecutando migraciones de base de datos..."
pnpm run migrate

echo "==> [5/6] Reiniciando servicios en ejecucion..."
SUPERVISOR_PROGRAM="${SUPERVISOR_PROGRAM:-sunat-service:*}"

if command -v supervisorctl >/dev/null 2>&1; then
  echo "Reiniciando con supervisorctl ($SUPERVISOR_PROGRAM)..."
  sudo supervisorctl restart "$SUPERVISOR_PROGRAM" || supervisorctl restart "$SUPERVISOR_PROGRAM"
elif command -v pm2 >/dev/null 2>&1 && pm2 list | grep -q "sunat"; then
  echo "Reiniciando procesos con PM2..."
  pm2 reload all || pm2 restart all
elif command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet sunat-service 2>/dev/null; then
  echo "Reiniciando servicio systemd 'sunat-service'..."
  sudo systemctl restart sunat-service
else
  echo "Aviso: No se detecto gestor de procesos activo (supervisor, PM2, systemd)."
fi

echo "==> [6/6] Despliegue completado con exito."
