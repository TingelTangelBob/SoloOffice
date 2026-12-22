#!/usr/bin/env bash
# Prüft XRechnung-Beispielrechnungen mit dem gepinnten KoSIT-Validator.
# Dasselbe Skript läuft lokal (npm run test:xrechnung) und in GitHub Actions.
#
# Aufruf: scripts/validate-xrechnung.sh [--skip-if-missing] [Rechnung.xml ...]
#   ohne Dateien: Beispielrechnungen mit dem Anwendungsgenerator erzeugen
#   --skip-if-missing: fehlendes Werkzeug (Java, Validator) nur melden, Exit 0
#
# Exit-Codes: 0 = alle Rechnungen angenommen (oder mit --skip-if-missing
#   übersprungen), 1 = mindestens eine Rechnung abgelehnt, 2 = falscher
#   Aufruf, 3 = Werkzeug fehlt oder lässt sich nicht laden.
#
# Umgebung: XRECHNUNG_CACHE_DIR (Cache der KoSIT-Artefakte, Standard
#   ~/.cache/solooffice/kosit-<Validator>-xrechnung-<Konfiguration>),
#   XRECHNUNG_WORK_DIR (Fixtures und Berichte, Standard .test-dist/xrechnung).
set -uo pipefail

# Feste Versionen und Quellen. Änderungen nur bewusst mit neuen Prüfsummen.
VALIDATOR_VERSION="1.6.3"
VALIDATOR_JAR="validator-${VALIDATOR_VERSION}-standalone.jar"
VALIDATOR_URL="https://github.com/itplr-kosit/validator/releases/download/v${VALIDATOR_VERSION}/${VALIDATOR_JAR}"
VALIDATOR_SHA256="799e64befca97d4080e03608c80b85dd5a5ecc5f4ae4f35d1116ec2855b9a7c9"
CONFIG_VERSION="2026-08-31"
CONFIG_ZIP="xrechnung-3.0.2-validator-configuration-${CONFIG_VERSION}.zip"
CONFIG_URL="https://github.com/itplr-kosit/validator-configuration-xrechnung/releases/download/v${CONFIG_VERSION}/${CONFIG_ZIP}"
CONFIG_SHA256="2530cd107c414511c5d0462ec10f886910395abfca820db82e83d70bf01221a8"
MIN_JAVA=11

EXIT_FAILED=1
EXIT_USAGE=2
EXIT_MISSING=3

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cache_dir="${XRECHNUNG_CACHE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/solooffice/kosit-${VALIDATOR_VERSION}-xrechnung-${CONFIG_VERSION}}"
work_dir="${XRECHNUNG_WORK_DIR:-$root/.test-dist/xrechnung}"
skip_if_missing=0
invoices=()

for argument in "$@"; do
  case "$argument" in
    --skip-if-missing) skip_if_missing=1 ;;
    -h|--help) sed -n '2,15p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) echo "Unbekannte Option: $argument (siehe --help)" >&2; exit "$EXIT_USAGE" ;;
    *) invoices+=("$argument") ;;
  esac
done

# Werkzeug fehlt: je nach Option abbrechen (3) oder nur warnen (0).
tool_missing() {
  echo "XRechnung-Prüfung nicht möglich: $1" >&2
  [ -n "${2:-}" ] && echo "  Abhilfe: $2" >&2
  if [ "$skip_if_missing" -eq 1 ]; then
    echo "  Die Prüfung wird übersprungen. Nachholen: npm run test:xrechnung (die CI prüft trotzdem mit Java 17)." >&2
    exit 0
  fi
  exit "$EXIT_MISSING"
}

sha256_of() {
  if command -v sha256sum > /dev/null 2>&1; then sha256sum "$1" | cut -d ' ' -f 1
  else shasum -a 256 "$1" | cut -d ' ' -f 1; fi
}

# Lädt eine Datei (falls nicht im Cache) und prüft die SHA-256-Summe immer.
fetch_pinned() {
  local url="$1" target="$2" expected="$3" actual
  if [ ! -f "$target" ]; then
    echo "Lade $(basename "$target") …"
    command -v curl > /dev/null 2>&1 || tool_missing "curl fehlt, um $(basename "$target") zu laden." "curl installieren oder die Datei von $url nach $target legen."
    if ! curl --fail --location --silent --show-error "$url" --output "$target.part"; then
      rm -f "$target.part"
      tool_missing "Download von $url fehlgeschlagen (Netzwerk?)." "Netzwerk prüfen und erneut versuchen."
    fi
    mv "$target.part" "$target"
  fi
  actual="$(sha256_of "$target")"
  if [ "$actual" != "$expected" ]; then
    rm -f "$target"
    tool_missing "SHA-256 von $(basename "$target") stimmt nicht (erwartet $expected, erhalten $actual); Datei verworfen." "Erneut ausführen, um sie frisch zu laden."
  fi
}

# --- Java prüfen -----------------------------------------------------------
command -v java > /dev/null 2>&1 || tool_missing "Java fehlt (KoSIT braucht Java $MIN_JAVA oder neuer)." "Java $MIN_JAVA+ installieren (z. B. Temurin 17); die CI nutzt Java 17."
java_banner="$(java -version 2>&1 | head -n 1)"
java_version="$(printf '%s' "$java_banner" | sed -n 's/.*"\([^"]*\)".*/\1/p')"
java_major="${java_version%%.*}"
[ "$java_major" = "1" ] && java_major="$(printf '%s' "$java_version" | cut -d . -f 2)"
case "$java_major" in ''|*[!0-9]*) tool_missing "Java-Version nicht erkennbar (\"$java_banner\")." "Java $MIN_JAVA+ installieren." ;; esac
if [ "$java_major" -lt "$MIN_JAVA" ]; then
  tool_missing "Java $java_version gefunden, KoSIT braucht mindestens Java $MIN_JAVA." "Java $MIN_JAVA+ installieren (z. B. Temurin 17); die CI prüft trotzdem mit Java 17."
fi

# --- Validator und Konfiguration (gepinnt, gecacht) ------------------------
mkdir -p "$cache_dir" || tool_missing "Cache-Verzeichnis $cache_dir nicht anlegbar."
fetch_pinned "$VALIDATOR_URL" "$cache_dir/$VALIDATOR_JAR" "$VALIDATOR_SHA256"
fetch_pinned "$CONFIG_URL" "$cache_dir/$CONFIG_ZIP" "$CONFIG_SHA256"
config_dir="$cache_dir/config"
if [ ! -f "$config_dir/scenarios.xml" ]; then
  command -v unzip > /dev/null 2>&1 || tool_missing "unzip fehlt, um $CONFIG_ZIP zu entpacken."
  rm -rf "$config_dir" && mkdir -p "$config_dir"
  unzip -q -o "$cache_dir/$CONFIG_ZIP" -d "$config_dir" || tool_missing "$CONFIG_ZIP lässt sich nicht entpacken."
fi
[ -f "$config_dir/scenarios.xml" ] || tool_missing "scenarios.xml fehlt nach dem Entpacken von $CONFIG_ZIP."

# --- Rechnungen bereitstellen ---------------------------------------------
rm -rf "$work_dir/reports" && mkdir -p "$work_dir/reports"
if [ "${#invoices[@]}" -eq 0 ]; then
  command -v node > /dev/null 2>&1 || tool_missing "Node.js fehlt, um die Beispielrechnungen zu erzeugen."
  [ -x "$root/node_modules/.bin/vite" ] || tool_missing "Abhängigkeiten fehlen (node_modules/.bin/vite)." "im Repository-Wurzelverzeichnis npm ci ausführen."
  echo "Erzeuge Beispielrechnungen mit dem Anwendungsgenerator …"
  fixtures_dir="$work_dir/fixtures"
  # Der Generator lädt Pakete wie jspdf zur Laufzeit und muss deshalb im
  # Repository liegen; außerhalb findet Node kein node_modules.
  generator_dir="$root/.test-dist/xrechnung-generator"
  rm -rf "$fixtures_dir" "$generator_dir"
  (cd "$root" && node_modules/.bin/vite build --ssr scripts/generate-xrechnung-fixtures.ts --outDir "$generator_dir" --emptyOutDir --logLevel warn \
    && node "$generator_dir/generate-xrechnung-fixtures.js" "$fixtures_dir") || { echo "Fixture-Erzeugung fehlgeschlagen." >&2; exit "$EXIT_FAILED"; }
  for file in "$fixtures_dir"/*.xml; do [ -e "$file" ] && invoices+=("$file"); done
  [ "${#invoices[@]}" -gt 0 ] || { echo "Der Generator hat keine Rechnungen erzeugt." >&2; exit "$EXIT_FAILED"; }
fi

# --- Validieren ------------------------------------------------------------
echo "KoSIT-Validator $VALIDATOR_VERSION, XRechnung-Konfiguration $CONFIG_VERSION, Java $java_version"
failed=0
for invoice in "${invoices[@]}"; do
  name="$(basename "$invoice")"
  [ -f "$invoice" ] || { echo "✘ $name: Datei nicht gefunden ($invoice)"; failed=$((failed + 1)); continue; }
  java -jar "$cache_dir/$VALIDATOR_JAR" -s "$config_dir/scenarios.xml" -r "$config_dir" \
    -o "$work_dir/reports" -h "$invoice" > "$work_dir/reports/$name.log" 2>&1
  report="$work_dir/reports/${name%.xml}-report.xml"
  if [ ! -f "$report" ]; then
    echo "✘ $name: Der Validator hat keinen Bericht erzeugt. Ausgabe:"
    sed 's/^/    /' "$work_dir/reports/$name.log"
    failed=$((failed + 1))
    continue
  fi
  node "$root/scripts/summarize-kosit-report.mjs" "$report" "$name" || failed=$((failed + 1))
done

echo
if [ "$failed" -gt 0 ]; then
  echo "XRechnung-Prüfung FEHLGESCHLAGEN: $failed von ${#invoices[@]} Rechnung(en) abgelehnt. Berichte (XML/HTML): $work_dir/reports"
  exit "$EXIT_FAILED"
fi
echo "XRechnung-Prüfung bestanden: ${#invoices[@]} Rechnung(en) angenommen."
