#!/usr/bin/env bash
set -Eeuo pipefail

BRANCH="${1:-main}"

echo "==> [1/6] Descargando ultimos cambios de la rama '$BRANCH'..."
git fetch origin "$BRANCH"
git checkout "$BRANCH"
git pull origin "$BRANCH"

SUPERVISOR_PROGRAM="${SUPERVISOR_PROGRAM:-sunat:*}"

stop_services() {
  echo "==> Deteniendo servicios en ejecucion..."
  if command -v supervisorctl >/dev/null 2>&1; then
    sudo supervisorctl stop "$SUPERVISOR_PROGRAM" 2>/dev/null || supervisorctl stop "$SUPERVISOR_PROGRAM" 2>/dev/null || true
  elif command -v pm2 >/dev/null 2>&1 && pm2 list | grep -q "sunat"; then
    pm2 stop all 2>/dev/null || true
  elif command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet sunat-service 2>/dev/null; then
    sudo systemctl stop sunat-service 2>/dev/null || true
  fi
}

start_services() {
  echo "==> Iniciando servicios..."
  if command -v supervisorctl >/dev/null 2>&1; then
    echo "Actualizando configuracion e iniciando con supervisorctl ($SUPERVISOR_PROGRAM)..."
    (sudo supervisorctl reread 2>/dev/null && sudo supervisorctl update 2>/dev/null) || (supervisorctl reread 2>/dev/null && supervisorctl update 2>/dev/null) || true
    sudo supervisorctl start "$SUPERVISOR_PROGRAM" || supervisorctl start "$SUPERVISOR_PROGRAM" || sudo supervisorctl restart "$SUPERVISOR_PROGRAM"
  elif command -v pm2 >/dev/null 2>&1 && pm2 list | grep -q "sunat"; then
    echo "Iniciando procesos con PM2..."
    pm2 restart all || pm2 start all
  elif command -v systemctl >/dev/null 2>&1; then
    echo "Iniciando servicio systemd 'sunat-service'..."
    sudo systemctl start sunat-service
  else
    echo "Aviso: No se detecto gestor de procesos activo (supervisor, PM2, systemd)."
  fi
}

# 1. Detener servicios antes de actualizar dependencias y compilar
stop_services

echo "==> [2/6] Instalando dependencias..."
pnpm install --frozen-lockfile

echo "==> [3/6] Compilando TypeScript y assets..."
pnpm run build

echo "==> [4/6] Ejecutando migraciones de base de datos..."
pnpm run migrate

echo "==> [5/6] Reiniciando e iniciando servicios..."
start_services

echo "==> [6/6] Despliegue completado con exito."
