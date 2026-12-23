#!/bin/sh
# Respaldo diario de la base de datos de Supabase con pg_dump.
# Corre dentro del contenedor "backups" (imagen postgres) y guarda en deploy/backups:
#   cryptoville-AAAAMMDD-HHMM-public.sql.gz  -> tablas de la app (schema public)
#   cryptoville-AAAAMMDD-HHMM-auth.sql.gz    -> cuentas de Supabase Auth (auth.users, solo datos)
# Borra los respaldos con más de BACKUP_KEEP_DAYS días (7 por defecto), pero solo después de un respaldo bueno.
# Opcional: BACKUP_PING_URL (por ejemplo, de healthchecks.io). Se llama cuando sale bien y con /fail cuando falla;
# si deja de llegar el aviso, ese servicio te escribe. Sin eso, un respaldo que falla solo queda en el registro.
set -eu
# Sin pipefail, si pg_dump falla, gzip igual termina bien y queda un respaldo vacío que cuenta como bueno.
set -o pipefail

DESTINO=/backups
DIAS="${BACKUP_KEEP_DAYS:-7}"
URL="${DIRECT_URL:?Falta DIRECT_URL en el .env}"
# Un respaldo del schema public con datos pesa más que esto aun comprimido; menos es señal de que salió vacío.
MINIMO_BYTES=1024

avisar() {
  [ -n "${BACKUP_PING_URL:-}" ] || return 0
  wget -q -T 20 -O /dev/null "$BACKUP_PING_URL$1" || echo "[backup] no se pudo avisar a BACKUP_PING_URL" >&2
}

respaldar() {
  FECHA=$(date -u +%Y%m%d-%H%M)
  PUBLICO="$DESTINO/cryptoville-$FECHA-public.sql.gz"
  CUENTAS="$DESTINO/cryptoville-$FECHA-auth.sql.gz"
  echo "[backup] $FECHA: iniciando"
  if pg_dump "$URL" --no-owner --no-privileges --schema=public | gzip > "$PUBLICO.tmp" \
    && pg_dump "$URL" --no-owner --no-privileges --data-only --table=auth.users | gzip > "$CUENTAS.tmp" \
    && [ "$(wc -c < "$PUBLICO.tmp")" -ge "$MINIMO_BYTES" ] \
    && gzip -t "$PUBLICO.tmp" && gzip -t "$CUENTAS.tmp"; then
    mv "$PUBLICO.tmp" "$PUBLICO"
    mv "$CUENTAS.tmp" "$CUENTAS"
    echo "[backup] $FECHA: listo ($(wc -c < "$PUBLICO") bytes)"
    # Los viejos se borran solo si este salió bien: una racha de fallas no se lleva los respaldos buenos.
    find "$DESTINO" -name 'cryptoville-*.sql.gz' -mtime +"$DIAS" -delete
    avisar ""
  else
    rm -f "$DESTINO"/*.tmp
    echo "[backup] $FECHA: FALLÓ (revisa DIRECT_URL y el registro de arriba). No se borró ningún respaldo anterior." >&2
    avisar "/fail"
  fi
}

if [ "${1:-}" = "--una-vez" ]; then
  respaldar
  exit 0
fi

# Un respaldo al arrancar y luego uno cada 24 horas.
while true; do
  respaldar
  sleep 86400
done
