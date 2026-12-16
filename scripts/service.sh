#!/usr/bin/env bash
# Run ClassyMail as macOS background services (launchd), independent of any terminal.
# Two LaunchAgents: the web app (production build on 127.0.0.1:3000) and the cron worker.
# They start at login and restart automatically if they crash.
#
#   npm run service:install     build, install and start both services
#   npm run service:status      show whether they're running
#   npm run service:logs        follow the logs
#   npm run service:restart     rebuild + restart (run after code changes)
#   npm run service:uninstall   stop and remove both services
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
AGENTS="$HOME/Library/LaunchAgents"
LOGS="$HOME/Library/Logs/classymail"
NODE_BIN="$(dirname "$(command -v node)")"
UID_NUM="$(id -u)"
WEB=com.classymail.web
WORKER=com.classymail.worker

plist() { # label, npm script
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$1</string>
  <key>ProgramArguments</key>
  <array><string>$NODE_BIN/npm</string><string>run</string><string>$2</string></array>
  <key>WorkingDirectory</key><string>$ROOT</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$NODE_BIN:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>NODE_ENV</key><string>production</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>15</integer>
  <key>StandardOutPath</key><string>$LOGS/$2.log</string>
  <key>StandardErrorPath</key><string>$LOGS/$2.log</string>
</dict>
</plist>
EOF
}

start() { launchctl bootstrap "gui/$UID_NUM" "$AGENTS/$1.plist"; }
stop() { launchctl bootout "gui/$UID_NUM/$1" 2>/dev/null || true; }

build() {
  echo "Building production app…"
  (cd "$ROOT" && "$NODE_BIN/npm" run build >/dev/null) || { echo "Build failed — run 'npm run build' to see errors." >&2; exit 1; }
}

case "${1:-}" in
  install)
    if lsof -nP -iTCP:3000 -sTCP:LISTEN >/dev/null 2>&1 && ! launchctl print "gui/$UID_NUM/$WEB" >/dev/null 2>&1; then
      echo "Port 3000 is in use. Stop 'npm run dev' / 'dev:all' first." >&2; exit 1
    fi
    mkdir -p "$AGENTS" "$LOGS"
    build
    stop "$WEB"; stop "$WORKER"
    plist "$WEB" start >"$AGENTS/$WEB.plist"
    plist "$WORKER" worker >"$AGENTS/$WORKER.plist"
    start "$WEB"; start "$WORKER"
    echo "Installed. App: http://127.0.0.1:3000   Logs: $LOGS"
    ;;
  restart)
    build
    launchctl kickstart -k "gui/$UID_NUM/$WEB"
    launchctl kickstart -k "gui/$UID_NUM/$WORKER"
    echo "Restarted."
    ;;
  uninstall)
    stop "$WEB"; stop "$WORKER"
    rm -f "$AGENTS/$WEB.plist" "$AGENTS/$WORKER.plist"
    echo "Removed. (Logs kept in $LOGS)"
    ;;
  status)
    for l in "$WEB" "$WORKER"; do
      if out=$(launchctl print "gui/$UID_NUM/$l" 2>/dev/null); then
        state=$(echo "$out" | awk -F'= ' '/^\tstate/{print $2; exit}')
        pid=$(echo "$out" | awk -F'= ' '/^\tpid/{print $2; exit}')
        echo "$l: ${state:-unknown}${pid:+ (pid $pid)}"
      else
        echo "$l: not installed"
      fi
    done
    code=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/ || true)
    echo "http://127.0.0.1:3000 → ${code:-no response}"
    ;;
  logs)
    tail -n 50 -F "$LOGS/start.log" "$LOGS/worker.log"
    ;;
  *)
    echo "usage: $0 install|restart|status|logs|uninstall" >&2; exit 1
    ;;
esac
