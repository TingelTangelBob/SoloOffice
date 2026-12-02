#!/usr/bin/env bash
# Frontend-only production update for app.solooffice.de.
# This deliberately does not update the backend, database, Control Plane or
# production source tree. For changes outside the supported paths use the
# separately reviewed full deployment procedure.
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
APP_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd -P)"
readonly SCRIPT_DIR APP_DIR
readonly HOST="bp-server"
readonly REMOTE_APP="/opt/solooffice-prod/app"
readonly ORIGIN="https://github.com/TingelTangelBob/SoloOffice.git"
readonly PUBLIC_URL="https://app.solooffice.de"
readonly -a SSH=(ssh -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=30 -o ServerAliveCountMax=20 "$HOST")

fail() { printf 'FEHLER: %s\n' "$*" >&2; exit 1; }
usage() {
  printf '%s\n' 'Aufruf: deploy/solooffice-frontend-prod.sh --confirm-live [--dry-run]' \
    'Veröffentlicht ausschließlich Frontend-Änderungen aus dem sauberen lokalen main.' \
    '--confirm-live ist für den echten Lauf erforderlich.' \
    '--dry-run prüft nur lokal und überträgt oder startet nichts, auch zusammen mit --confirm-live.'
}

DRY_RUN=false
CONFIRM_LIVE=false
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=true ;;
    --confirm-live) CONFIRM_LIVE=true ;;
    --help|-h) usage; exit 0 ;;
    *) usage >&2; fail 'Unbekanntes Argument.' ;;
  esac
done
"$DRY_RUN" || "$CONFIRM_LIVE" || fail 'Ein echter Lauf benötigt --confirm-live.'
command -v git >/dev/null || fail 'Git fehlt.'
cd "$APP_DIR"
[ "$(git rev-parse --show-toplevel)" = "$APP_DIR" ] || fail 'Das SoloOffice-Repository wurde nicht gefunden.'
[ "$(git branch --show-current)" = main ] || fail 'Das Skript verlangt den Branch main.'
DIRTY="$(git status --porcelain --untracked-files=normal)"
if [ -n "$DIRTY" ]; then
  if "$DRY_RUN"; then
    printf '%s\n' 'HINWEIS: Arbeitsbaum enthält Änderungen. Ein echter Live-Lauf ist damit gesperrt.'
  else
    fail 'Der Arbeitsbaum enthält nicht committete oder nicht versionierte Dateien.'
  fi
fi
[ "$(git remote get-url origin)" = "$ORIGIN" ] || fail 'origin ist nicht das erwartete SoloOffice-Repository.'
COMMIT="$(git rev-parse --verify 'HEAD^{commit}')"
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] || fail 'Ungültiger Commit.'

printf 'Ziel: %s (Produktion, nur Frontend)\nCommit: %s\n' "$PUBLIC_URL" "$COMMIT"
printf '%s\n' 'Backend, Datenbank, Control Plane und produktiver Quellordner werden nicht aktualisiert.' \
  'BUILD_COMMIT bleibt der Backend-Stand; die Frontend-Revision steht separat im Image-Label.'
if "$DRY_RUN"; then
  printf '%s\n' 'Lokaler Probelauf: kein Netz, kein Upload, kein Build, keine Änderung.' \
    'Beim echten Lauf werden origin/main, der Backend-Quellstand, die erlaubten Dateipfade, der Build und die Healthchecks zusätzlich geprüft.'
  exit 0
fi

for cmd in ssh node; do command -v "$cmd" >/dev/null || fail "$cmd fehlt."; done
REMOTE_HEAD="$(git ls-remote --exit-code origin refs/heads/main | cut -f1)" || fail 'origin/main nicht erreichbar.'
[ "$COMMIT" = "$REMOTE_HEAD" ] || fail 'Der lokale Commit ist nicht der aktuelle veröffentlichte origin/main. Das Skript pusht nicht.'
VERSION="$(node -p "JSON.parse(require('fs').readFileSync('package.json','utf8')).version")"
[[ "$VERSION" =~ ^[A-Za-z0-9._+-]+$ ]] || fail 'Ungültige Build-Version.'

BASE="$("${SSH[@]}" "cat '$REMOTE_APP/BUILD_COMMIT'")" || fail 'Produktionsstand nicht lesbar.'
[[ "$BASE" =~ ^[0-9a-f]{40}$ ]] || fail 'Produktions-Commit fehlt oder ist ungültig.'
git cat-file -e "$BASE^{commit}" 2>/dev/null || fail 'Produktions-Commit ist lokal nicht vorhanden.'
git merge-base --is-ancestor "$BASE" "$COMMIT" || fail 'Produktions-Commit ist kein Vorfahr des gewünschten Stands.'
CHANGES="$(git -c core.quotepath=false diff --name-only "$BASE" "$COMMIT")" || fail 'Dateivergleich mit dem Produktionsstand ist fehlgeschlagen.'
while IFS= read -r datei; do
  [ -n "$datei" ] || continue
  case "$datei" in
    src/*|public/*|docs/*|*.md|LICENSE|deploy/solooffice-frontend-prod.sh) ;;
    *) fail "Nicht vom Frontend-Upload abgedeckt: $datei. Separates Gesamtupdate erforderlich." ;;
  esac
done <<< "$CHANGES"

printf 'Backend-Quellstand: %s\n' "$BASE"
printf '%s\n' '==> Isolierten Build vorbereiten'
STAGE="$("${SSH[@]}" 'umask 077; mktemp -d /tmp/solooffice-frontend-prod.XXXXXXXX')" || fail 'Temporäres Serververzeichnis konnte nicht angelegt werden.'
[[ "$STAGE" =~ ^/tmp/solooffice-frontend-prod\.[A-Za-z0-9]+$ ]] || fail 'Unerwarteter temporärer Serverpfad.'
cleanup() { "${SSH[@]}" "rm -rf -- '$STAGE'" >/dev/null 2>&1 || printf 'Temporäres Serververzeichnis bitte entfernen: %s\n' "$STAGE" >&2; }
trap cleanup EXIT
git archive --format=tar "$COMMIT" | "${SSH[@]}" "umask 022; tar -xf - -C '$STAGE'" || fail 'Quellarchiv konnte nicht übertragen werden.'

"${SSH[@]}" bash -s -- "$STAGE" "$BASE" "$COMMIT" "$VERSION" <<'REMOTE'
set -euo pipefail
stage="$1" base="$2" commit="$3" version="$4"
app=/opt/solooffice-prod/app
cd "$app"
exec 9>/tmp/solooffice-frontend-prod.lock
flock -n 9 || { echo 'FEHLER: Ein Frontend-Update läuft bereits.' >&2; exit 1; }
[ "$(cat BUILD_COMMIT)" = "$base" ] || { echo 'FEHLER: Produktionsstand hat sich geändert.' >&2; exit 1; }
compose=(docker compose --env-file .env.prod -f docker-compose.yml -f docker-compose.saas.yml)
backend_id="$("${compose[@]}" ps -q backend)"
frontend_id="$("${compose[@]}" ps -q frontend)"
[ -n "$backend_id" ] && [ -n "$frontend_id" ] || { echo 'FEHLER: App-Container fehlen.' >&2; exit 1; }
[ "$(docker inspect -f '{{.State.Health.Status}}' "$backend_id")" = healthy ] || { echo 'FEHLER: Backend ist nicht gesund.' >&2; exit 1; }
backend_revision="$(docker inspect -f '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$backend_id")"
[ "$backend_revision" = "$base" ] || { echo 'FEHLER: Backend-Image und BUILD_COMMIT stimmen nicht überein.' >&2; exit 1; }
image_tag="$(docker inspect -f '{{.Config.Image}}' "$frontend_id")"
old_image="$(docker inspect -f '{{.Image}}' "$frontend_id")"
[ -n "$image_tag" ] && [ -n "$old_image" ] || { echo 'FEHLER: Frontend-Image nicht eindeutig.' >&2; exit 1; }

# Compose validates env_file even when only the frontend is built. The empty
# placeholder is excluded from the Docker context; no secret is copied.
touch "$stage/.env.backend.prod"
printf '%s\n' '==> Frontend bauen und prüfen'
SOLOOFFICE_VERSION="$version" SOLOOFFICE_COMMIT_SHA="$commit" \
  docker compose -p solooffice-frontend-vorpruefung --env-file "$app/.env.prod" \
    -f "$stage/docker-compose.yml" -f "$stage/docker-compose.saas.yml" build frontend
candidate="$(docker image inspect -f '{{.Id}}' solooffice-frontend-vorpruefung-frontend)"
candidate_revision="$(docker image inspect -f '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$candidate")"
[ "$candidate_revision" = "$commit" ] || { echo 'FEHLER: Build-Commit stimmt nicht.' >&2; exit 1; }
[ "$(cat BUILD_COMMIT)" = "$base" ] || { echo 'FEHLER: Produktionsstand hat sich während des Builds geändert.' >&2; exit 1; }
[ "$(docker inspect -f '{{.Image}}' "$frontend_id")" = "$old_image" ] || { echo 'FEHLER: Frontend wurde zwischenzeitlich geändert.' >&2; exit 1; }

rollback_tag="solooffice-frontend-rueckfall:${old_image#sha256:}"
docker tag "$old_image" "$rollback_tag"
rollback() {
  echo 'FEHLER: Umschaltung oder Prüfung fehlgeschlagen; vorheriges Frontend wird wiederhergestellt.' >&2
  docker tag "$old_image" "$image_tag" || { echo 'FEHLER: Rückfall-Image konnte nicht gesetzt werden.' >&2; return 1; }
  "${compose[@]}" up -d --no-build --no-deps --wait --wait-timeout 120 frontend || echo 'FEHLER: Automatische Wiederherstellung fehlgeschlagen.' >&2
}
umschaltung_laueft=false
bei_abbruch() {
  if "$umschaltung_laueft"; then rollback || true; fi
}
trap bei_abbruch EXIT
trap 'exit 1' HUP INT TERM
printf '%s\n' '==> Frontend umschalten und prüfen'
umschaltung_laueft=true
docker tag "$candidate" "$image_tag"
"${compose[@]}" up -d --no-build --no-deps --wait --wait-timeout 120 frontend
new_id="$("${compose[@]}" ps -q frontend)"
if [ -z "$new_id" ] || [ "$(docker inspect -f '{{.Image}}' "$new_id")" != "$candidate" ] \
  || ! curl -fsS --max-time 15 http://127.0.0.1:8080/healthz >/dev/null \
  || ! curl -fsS --max-time 15 https://app.solooffice.de/healthz >/dev/null \
  || [ "$(docker inspect -f '{{.State.Health.Status}}' "$backend_id")" != healthy ]; then
  exit 1
fi
local_index="$(docker exec "$new_id" sha256sum /usr/share/nginx/html/index.html | cut -d ' ' -f1)"
public_index="$(curl -fsS --max-time 15 https://app.solooffice.de/ | sha256sum | cut -d ' ' -f1)"
[ "$local_index" = "$public_index" ] || { echo 'FEHLER: Öffentliches HTML stimmt nicht mit dem neuen Container überein.' >&2; exit 1; }
umschaltung_laueft=false
trap - EXIT HUP INT TERM
# Das Vorprüf-Image trägt nur noch ein zweites Etikett; das Etikett entfernen, das Image bleibt in Betrieb.
docker rmi solooffice-frontend-vorpruefung-frontend >/dev/null 2>&1 || true
printf 'Frontend veröffentlicht: %s\nBackend bleibt: %s\nRückfall-Image: %s\n' "$commit" "$base" "$rollback_tag"
REMOTE
