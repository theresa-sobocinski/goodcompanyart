#!/bin/zsh
# Installs and starts the print worker as a background service for this Mac user.
# It starts at login, restarts if it stops, and logs to ~/Library/Logs/companion-print-worker.log.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
project="$(cd "$here/../.." && pwd)"
label="com.companionpiece.print-worker"
plist="$HOME/Library/LaunchAgents/$label.plist"
log="$HOME/Library/Logs/companion-print-worker.log"

if [[ ! -f "$project/.env.print-worker" ]]; then
  echo "Create $project/.env.print-worker first (copy scripts/print-worker/env.template and fill it in)."
  exit 1
fi
bin="$(grep -E '^PRINT_UPSCALER_BIN=' "$project/.env.print-worker" | cut -d= -f2- || true)"
if [[ -z "$bin" || ! -x "$bin" ]]; then
  echo "PRINT_UPSCALER_BIN in .env.print-worker must point at the realesrgan-ncnn-vulkan program."
  exit 1
fi
chmod +x "$here/run.sh"
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key><array><string>$here/run.sh</string></array>
  <key>WorkingDirectory</key><string>$project</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>60</integer>
  <key>StandardOutPath</key><string>$log</string>
  <key>StandardErrorPath</key><string>$log</string>
</dict>
</plist>
PLIST
launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$plist"
echo "Print worker installed and running. Log: $log"
echo "Status: launchctl print gui/$(id -u)/$label | grep state"
