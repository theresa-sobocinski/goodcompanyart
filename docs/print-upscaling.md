# Print upscaling

Generated artwork is about 1152 x 1536 pixels: 128 / 96 / 64 PPI at 9 x 12 / 12 x 16 / 18 x 24,
below Artelo's 150-PPI minimum at every size. Without upscaling, the renderer only stretches the
image to 300 PPI (Lanczos), which passes Artelo's check but prints soft.

With `PRINT_UPSCALE=1`, `fulfillment.mjs` runs `print-upscale.mjs` on each purchased master before
rendering the PDF:

1. Real-ESRGAN `realesrgan-x4plus`, exact 4x, no face restoration, on the exact purchased image
   (nothing is regenerated). Result: 4608 x 6144 for a 1152 x 1536 master, i.e. 384 / 288 / 192 PPI.
2. Fidelity check: the 4x result is shrunk back to the original size and compared.
   Any 32-pixel area whose average color moved more than 16 (0-255), or a whole-image mean
   difference above 10, holds the order as `upscale_changed_artwork` for manual review.
   Calibrated on eight real upscaler runs (worst normal result 12.4; a modest recolor scored 25+).
3. The AI result is mixed 50/50 (`PRINT_UPSCALE_BLEND`, default 0.5) with a plain 4x Lanczos enlargement.
   Pure AI output looked over-crisp on the Martini test (hard, glossy strokes and a few invented specks in
   flat areas); the mix keeps most of the sharpness. Pixel count, and so PPI, is unchanged. The fidelity check
   runs on the pure AI result before mixing, so mixing cannot hide a change.
4. Any upscaler failure holds the order as `print_upscale_failed`. Nothing is sent unupscaled
   while upscaling is enabled.

**Blurry files can never be sent.** Two hard checks, independent of configuration:
- Preparation: a worker without the upscaler holds the order (`print_upscale_required`) instead of making a
  stretched file, whenever the artwork is below 150 PPI at the purchased size.
- Submission: a print file is sent to Artelo only if it was upscaled or already has 150+ native PPI
  (`print_not_upscaled` otherwise).
Orders placed while the print-worker Mac is off simply wait in the queue.

Print files record `upscale_method`, upscaled PPI and the fidelity numbers in `validation_results`.
Turning upscaling on changes the print cache key, so earlier non-upscaled files are not reused.

## Hosting

The worker needs the `realesrgan-ncnn-vulkan` binary for its platform plus the `models` folder
(`PRINT_UPSCALER_BIN`). It needs Vulkan: works on a Mac (Apple GPU) and on Linux hosts with a GPU.
It will not run inside a Vercel function; run `npm run worker:print` on a machine that has it.
A macOS copy is in `.local/tools/realesrgan/`.

The Stripe sandbox fulfillment path (`sandbox-fulfillment.mjs`) uses the same upscaler and check (reads `.env.local`).
It is turned on locally in `.env.local`, pointing at the macOS binary in `.local/tools/realesrgan/`.

Still required before launch: order a physical sample of each size (especially 18 x 24) and review it.
