# Print worker on this Mac

Runs `fulfillment.mjs` as a macOS background service so purchased artwork is upscaled
(see `docs/print-upscaling.md`) and prepared for Artelo on a machine that can run the upscaler.

## Set up (once, at launch)

1. Copy `scripts/print-worker/env.template` to `.env.print-worker` in the project folder and fill in
   production values. Keep the `PRODUCTION_FULFILLMENT_ENABLED` / `ARTELO_PHYSICAL_QA_APPROVED` /
   `ARTELO_API_PDF_CONFIRMED` switches false until physical samples are approved.
2. Run `zsh scripts/print-worker/install.sh`.

Safe mode (installed before launch): `.env.print-worker` has no `ARTELO_API_KEY`, so the worker only
prepares and upscales print files and never sends anything to Artelo. At launch, add the key and set
`PRODUCTION_FULFILLMENT_ENABLED`, `ARTELO_PHYSICAL_QA_APPROVED` and `ARTELO_API_PDF_CONFIRMED` to `true`,
then restart: `launchctl kickstart -k gui/$(id -u)/com.companionpiece.print-worker`.

The service starts at login, restarts if it stops, and keeps the Mac from idle-sleeping while it runs
(closing the lid still sleeps it). Orders placed while the Mac is off or asleep wait in the queue.

- Log: `~/Library/Logs/companion-print-worker.log`
- Status: `launchctl print gui/$(id -u)/com.companionpiece.print-worker | grep state`
- Stop and remove: `zsh scripts/print-worker/uninstall.sh`

The service runs from a copy in `~/Library/Application Support/CompanionPiece/print-worker`, because macOS
blocks background services from reading the Desktop folder. After pulling code changes or editing
`.env.print-worker`, run `install.sh` again to refresh the copy.

Do not also run the worker on another machine against the same database.
