#!/bin/zsh -l
# Runs the print worker (fulfillment.mjs) with its own settings file, .env.print-worker,
# in the project folder. Started by the macOS background service; see README.md here.
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ ! -f .env.print-worker ]]; then
  echo "$(date) Missing .env.print-worker in $(pwd). See scripts/print-worker/README.md." >&2
  exit 78
fi
# caffeinate -i stops the Mac idle-sleeping while the worker runs (closing the lid still sleeps it).
exec /usr/bin/caffeinate -i node --env-file=.env.print-worker fulfillment.mjs
