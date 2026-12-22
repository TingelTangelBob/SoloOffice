#!/usr/bin/env bash
# Prüft ZUGFeRD-Rechnungen mit dem gepinnten Mustang-Validator: PDF/A-3 (veraPDF),
# XMP-Metadaten, CII-Schema und die Geschäftsregeln der EN 16931.
#
# Aufruf: scripts/validate-zugferd.sh Rechnung.pdf [...]
#   Beispielrechnungen erzeugt vorher scripts/validate-xrechnung.sh
#   (Ordner fixtures im Arbeitsverzeichnis).
#
# Exit-Codes: 0 = alle gültig, 1 = mindestens eine ungültig, 2 = keine Datei
#   angegeben, 3 = Werkzeug fehlt.
# Umgebung: ZUGFERD_CACHE_DIR (Ablage des Validators), ZUGFERD_REPORT_DIR
#   (Berichte), ZUGFERD_JOBS (gleichzeitige Prüfungen, Standard 2).
set -uo pipefail

# Feste Version und Quelle. Änderungen nur bewusst mit neuer Prüfsumme.
MUSTANG_VERSION="2.27.0"
MUSTANG_JAR="Mustang-CLI-${MUSTANG_VERSION}.jar"
MUSTANG_URL="https://github.com/ZUGFeRD/mustangproject/releases/download/core-${MUSTANG_VERSION}/${MUSTANG_JAR}"
MUSTANG_SHA256="731ec37f62048202ca28b0d05c4e66ec96363acd547ae0c39fec1d979a83bb70"

[ "$#" -gt 0 ] || { echo "Aufruf: scripts/validate-zugferd.sh Rechnung.pdf [...]" >&2; exit 2; }
command -v java > /dev/null 2>&1 || { echo "Java fehlt (die CI nutzt Java 17)." >&2; exit 3; }

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cache_dir="${ZUGFERD_CACHE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/solooffice/mustang-${MUSTANG_VERSION}}"
report_dir="${ZUGFERD_REPORT_DIR:-$root/.test-dist/zugferd/reports}"
jar="$cache_dir/$MUSTANG_JAR"
mkdir -p "$cache_dir" "$report_dir"

if [ ! -f "$jar" ]; then
  echo "Lade $MUSTANG_JAR …"
  curl --fail --location --silent --show-error "$MUSTANG_URL" --output "$jar.part" && mv "$jar.part" "$jar" \
    || { rm -f "$jar.part"; echo "Download von $MUSTANG_URL fehlgeschlagen." >&2; exit 3; }
fi
if command -v sha256sum > /dev/null 2>&1; then actual="$(sha256sum "$jar" | cut -d ' ' -f 1)"; else actual="$(shasum -a 256 "$jar" | cut -d ' ' -f 1)"; fi
[ "$actual" = "$MUSTANG_SHA256" ] || { rm -f "$jar"; echo "SHA-256 von $MUSTANG_JAR stimmt nicht; Datei verworfen." >&2; exit 3; }

# Mustang meldet auch bei ungültigen Rechnungen nicht verlässlich einen Fehlercode.
# Maßgeblich sind deshalb die Ergebnisse im Bericht: PDF, XML und Gesamturteil.
export jar report_dir
printf '%s\0' "$@" | xargs -0 -P "${ZUGFERD_JOBS:-2}" -I {} bash -c '
  java -jar "$jar" --disable-file-logging --action validate --source "$1" > "$report_dir/$(basename "$1").log" 2>&1 || true
' _ {}

failed=0
for invoice in "$@"; do
  name="$(basename "$invoice")"
  report="$report_dir/$name.log"
  valid="$(grep -o '<summary status="valid"' "$report" | wc -l | tr -d ' ')"
  if [ "$valid" -ge 3 ] && ! grep -q '<summary status="invalid"' "$report" && grep -q 'isCompliant="true"' "$report"; then
    echo "✔ $name: gültig (PDF/A-3 und EN 16931)"
  else
    echo "✘ $name: ungültig"
    grep -oE '<(error|exception)[^>]*>[^<]{0,300}' "$report" | sort -u | head -20 | sed 's/^/    /'
    failed=$((failed + 1))
  fi
done

echo
if [ "$failed" -gt 0 ]; then
  echo "ZUGFeRD-Prüfung FEHLGESCHLAGEN: $failed von $# Rechnung(en) ungültig. Berichte: $report_dir"
  exit 1
fi
echo "ZUGFeRD-Prüfung bestanden: $# Rechnung(en) gültig."
