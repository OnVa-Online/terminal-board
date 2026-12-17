#!/bin/bash
# Terminal Board as a launchd service: the board runs without an `npm start` tab in Ghostty.
#
# Usage (run by the user in a normal Ghostty tab, not by an agent):
#   scripts/service.sh install     build the page, write the LaunchAgent, start it
#   scripts/service.sh restart     rebuild the page and restart the server (after a code change)
#   scripts/service.sh status      is it loaded, is it answering
#   scripts/service.sh logs        last lines of the server logs
#   scripts/service.sh check       what the board reads, area by area (counts only)
#   scripts/service.sh uninstall   stop it and remove the LaunchAgent
#
# Writes only ~/Library/LaunchAgents/online.onva.terminal-board.plist and ~/.terminal-board/logs/.
# macOS permissions now belong to `node`, not Ghostty: macOS asks again once (Ghostty
# control, Documents, Google Drive, Calendar data), and Accessibility is added by hand.

set -u
LABEL="online.onva.terminal-board"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
NODE="$(command -v node || echo /opt/homebrew/bin/node)"
PORT="${TB_PORT:-4317}"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOGS="$HOME/.terminal-board/logs"
DOMAIN="gui/$(id -u)"
URL="http://127.0.0.1:$PORT"

ok()  { echo "  ✓ $*"; }
err() { echo "  ✗ $*"; }

loaded() { launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; }
answering() { curl -s -o /dev/null -m 3 -w '%{http_code}' "$URL/api/state" | grep -q '^200$'; }

build() {
  echo "Construction de la page"
  (cd "$REPO" && PATH="/opt/homebrew/bin:$PATH" npm run build --silent >/dev/null) && ok "web/dist à jour" || { err "npm run build a échoué"; exit 1; }
}

wait_up() {
  for _ in $(seq 1 20); do answering && { ok "le board répond : $URL"; return 0; }; sleep 0.5; done
  err "le board ne répond pas après 10 s : scripts/service.sh logs"
  return 1
}

# TB_* variables set when `install` runs are written into the LaunchAgent (TB_VAULT, TB_DRIVE…).
tb_env() {
  local v
  for v in TB_VAULT TB_PORT TB_TAILSCALE TB_DRIVE TB_BILLING TB_REGISTER TB_DATA_DIR TB_NTFY TB_NTFY_SERVER TB_NTFY_DRY TB_NTFY_TASKS; do
    [ -n "${!v:-}" ] && printf '    <key>%s</key>\n    <string>%s</string>\n' "$v" "${!v}"
  done
  return 0
}

write_plist() {
  mkdir -p "$LOGS" "$(dirname "$PLIST")"
  cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Terminal Board server, always on (written by $REPO/scripts/service.sh). -->
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE</string>
    <string>server/index.ts</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$REPO</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>LANG</key>
    <string>fr_FR.UTF-8</string>
    <key>HOME</key>
    <string>$HOME</string>
$(tb_env)
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>StandardOutPath</key>
  <string>$LOGS/server.out</string>
  <key>StandardErrorPath</key>
  <string>$LOGS/server.err</string>
</dict>
</plist>
EOF
  plutil -lint -s "$PLIST" && ok "$PLIST" || { err "plist invalide"; exit 1; }
}

case "${1:-}" in
  install)
    echo "Prérequis"
    [ -x "$NODE" ] && ok "node $("$NODE" -v)" || { err "$NODE introuvable"; exit 1; }
    if ! loaded && lsof -nP -iTCP:$PORT -sTCP:LISTEN >/dev/null 2>&1; then
      err "le port $PORT est déjà pris (sans doute 'npm start' dans un onglet Ghostty) : arrête-le avec Ctrl-C, puis relance"
      exit 1
    fi
    build
    echo "Service"
    loaded && launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null
    write_plist
    launchctl bootstrap "$DOMAIN" "$PLIST" && ok "chargé ($LABEL), démarre à chaque session" || { err "launchctl bootstrap a échoué"; exit 1; }
    wait_up
    echo
    echo "macOS va demander des autorisations pour « node » : accepte-les toutes"
    echo "  (contrôle de Ghostty et de System Events, dossier Documents, Google Drive, données d'autres apps)."
    echo "Accessibilité (titre des fenêtres) : Réglages Système → Confidentialité et sécurité → Accessibilité → +,"
    echo "  ⇧⌘G, colle : $(readlink -f "$NODE")"
    echo "  puis : scripts/service.sh restart"
    ;;
  restart)
    loaded || { err "service non installé : scripts/service.sh install"; exit 1; }
    build
    launchctl kickstart -k "$DOMAIN/$LABEL" && ok "relancé"
    wait_up
    ;;
  status)
    if loaded; then
      pid="$(launchctl print "$DOMAIN/$LABEL" 2>/dev/null | awk '/^\tpid =/ {print $3}')"
      ok "chargé, pid ${pid:-aucun}"
    else
      err "non chargé"
    fi
    answering && ok "répond : $URL" || err "ne répond pas sur $URL"
    ;;
  check)
    answering || { err "le board ne répond pas sur $URL : scripts/service.sh status, puis logs"; exit 1; }
    curl -s -m 5 "$URL/api/state" | "$NODE" -e '
      let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
        const st = JSON.parse(s);
        const n = (x) => (Array.isArray(x) ? x.length : 0);
        const line = (ok, label, detail) => console.log(`  ${ok ? "✓" : "✗"} ${label} : ${detail}`);
        line(st.ghostty.ok && !st.ghostty.error, "Ghostty", st.ghostty.error ?? `${n(st.terminals)} terminaux`);
        line(n(st.projects) > 0, "Projets du vault", `${n(st.projects)}`);
        line(st.agenda.ok, "Agenda", st.agenda.error ?? `${n(st.agenda.events)} événements`);
        line(st.billing.ok, "Devis et factures", st.billing.error ?? `${n(st.billing.docs)} documents`);
        line(st.drive.ok, "Drive", st.drive.error ?? `${n(st.drive.recent)} fichiers récents`);
        const d = st.desk;
        line(!!d?.app, "App au premier plan", d?.app ? "lue" : "rien (Mac verrouillé ?)");
        if (d?.windowTitles === "unknown") console.log("  · Titres des fenêtres (Accessibilité) : pas encore lus (lus seulement quand une autre app que Ghostty est devant)");
        else line(d?.windowTitles === "ok", "Titres des fenêtres (Accessibilité)", d?.windowTitles ?? "inconnu");
        line(st.alerts.enabled && !st.alerts.error, "Alertes ntfy", st.alerts.error ?? (st.alerts.dryRun ? "essai" : "actives"));
        line(!!st.alerts.publicUrl, "Lien Tailscale des alertes", st.alerts.publicUrl ? "trouvé" : "absent (TB_TAILSCALE=1 et tailscale serve)");
      });'
    ;;
  logs)
    tail -n "${2:-40}" "$LOGS/server.err" "$LOGS/server.out" 2>/dev/null
    ;;
  uninstall)
    loaded && launchctl bootout "$DOMAIN/$LABEL" && ok "arrêté"
    rm -f "$PLIST" && ok "LaunchAgent retiré (journaux gardés dans $LOGS)"
    ;;
  *)
    sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'
    exit 1
    ;;
esac
