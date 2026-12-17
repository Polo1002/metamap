#!/bin/bash
# Chronomètre l'application Mac sur une bibliothèque d'essai (voir generate_library.py).
#
#   scripts/bench/run-app.sh <résultat.jsonl> [dossier]
#
# Avec un dossier : MetaMap l'ajoute (premier import). Sans dossier : MetaMap rouvre les dossiers
# mémorisés (réouverture). La fenêtre doit rester visible pendant le parcours : macOS ralentit
# l'affichage des fenêtres cachées, ce qui fausserait les mesures.
# L'application de mesure (`npm run bench:app:build`) a son propre identifiant : ses données et ses
# vignettes sont rangées à part, sans toucher à la bibliothèque de l'application MetaMap habituelle.
# Variable METAMAP_APP : chemin d'une autre application à mesurer.
set -euo pipefail

output=$1
folder=${2:-}
app=${METAMAP_APP:-src-tauri/target/release/bundle/macos/MetaMap Mesures.app}
app="$(cd "$(dirname "$app")" && pwd)/$(basename "$app")"

rm -f "$output"
before=$(pgrep -f com.apple.WebKit.WebContent | sort || true)
if [ -n "$folder" ]; then
  open -n --env "METAMAP_BENCH=$output" -a "$app" --args "$(cd "$folder" && pwd)"
else
  open -n --env "METAMAP_BENCH=$output" -a "$app"
fi

sleep 3
app_pid=$(pgrep -n -f "$app/Contents/MacOS/metamap")
web_pids=$(comm -13 <(echo "$before") <(pgrep -f com.apple.WebKit.WebContent | sort) | tr '\n' ' ')
echo "MetaMap : processus $app_pid ; pages : $web_pids"

# Mémoire (Mo) et processeur, toutes les 5 s, jusqu'à la fin du parcours.
peak_app=0
peak_web=0
started=$(date +%s)
until grep -q '"bench:done"' "$output" 2>/dev/null; do
  app_mb=$(ps -o rss= -p "$app_pid" 2>/dev/null | awk '{print int($1/1024)}')
  web_mb=0
  for pid in $web_pids; do
    web_mb=$((web_mb + $(ps -o rss= -p "$pid" 2>/dev/null | awk '{print int($1/1024)}' || echo 0)))
  done
  [ "${app_mb:-0}" -gt "$peak_app" ] && peak_app=$app_mb
  [ "$web_mb" -gt "$peak_web" ] && peak_web=$web_mb
  if ! kill -0 "$app_pid" 2>/dev/null; then
    echo "MetaMap s'est arrêté avant la fin du parcours" >&2
    exit 1
  fi
  sleep 5
done
elapsed=$(($(date +%s) - started))
echo "{\"name\":\"bench:memory\",\"appPeakMB\":$peak_app,\"pagePeakMB\":$peak_web,\"pageEndMB\":$web_mb,\"elapsedS\":$elapsed}" >> "$output"
echo "Parcours terminé en ${elapsed} s ; mémoire maximale : application ${peak_app} Mo, page ${peak_web} Mo (${web_mb} Mo à la fin)"
kill "$app_pid"
