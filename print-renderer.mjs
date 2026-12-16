import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { PRINT_SPEC, printGeometry } from './print-spec.mjs';

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const image = bytes => sharp(bytes, { failOn: 'warning', limitInputPixels: 64_000_000 });

export async function loadPrintProfile(path = process.env.ARTELO_ADOBE_RGB_ICC_PATH ||
  (process.platform === 'darwin' ? '/System/Library/ColorSync/Profiles/AdobeRGB1998.icc' : undefined)) {
  if (!path) throw new Error('Configure the Adobe RGB (1998) ICC profile.');
  // The genuine profile is mounted by the worker host, never bundled from the
  // development filesystem or redistributed in the application deployment.
  const bytes = await readFile(/* turbopackIgnore: true */ path);
  if (bytes.length < 132 || bytes.toString('ascii', 16, 20) !== 'RGB ' ||
      bytes.toString('ascii', 36, 40) !== 'acsp' || !bytes.includes(Buffer.from(PRINT_SPEC.profile))) {
    throw new Error('The print ICC file must be Adobe RGB (1998).');
  }
  return { path, bytes };
}

function makePdf(jpeg, icc, g) {
  const points = inches => inches * 72;
  const w = points(g.width + 2 * g.bleed);
  const h = points(g.height + 2 * g.bleed);
  const b = points(g.bleed);
  const box = `[0 0 ${w} ${h}]`;
  const stream = (dict, data) => Buffer.concat([
    Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`), data, Buffer.from('\nendstream'),
  ]);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox ${box} /BleedBox ${box} /TrimBox [${b} ${b} ${w-b} ${h-b}] /Resources << /XObject << /Art 5 0 R >> >> /Contents 4 0 R >>`,
    stream('', Buffer.from(`q ${w} 0 0 ${h} 0 0 cm /Art Do Q\n`)),
    stream(`/Type /XObject /Subtype /Image /Width ${g.canvasWidth} /Height ${g.canvasHeight} /BitsPerComponent 8 /ColorSpace [/ICCBased 6 0 R] /Filter /DCTDecode`, jpeg),
    stream('/N 3 /Alternate /DeviceRGB', icc),
  ];
  const header = Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1');
  const chunks = [header];
  const offsets = ['0000000000 65535 f \n'];
  let offset = header.length;
  for (const [index, data] of objects.entries()) {
    offsets.push(`${String(offset).padStart(10, '0')} 00000 n \n`);
    const object = Buffer.concat([Buffer.from(`${index+1} 0 obj\n`), Buffer.from(data), Buffer.from('\nendobj\n')]);
    chunks.push(object);
    offset += object.length;
  }
  return Buffer.concat([...chunks, Buffer.from(
    `xref\n0 ${offsets.length}\n${offsets.join('')}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`)]);
}

export async function validatePrintFile(pdf, size, profile, maxBytes = PRINT_SPEC.maxBytes) {
  const g = printGeometry(size);
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new Error('Invalid print file size limit.');
  if (pdf.length > Math.min(maxBytes, PRINT_SPEC.maxBytes)) throw new Error('PDF exceeds the configured file size limit.');
  // Only accept our single, full-page flattened image format. Rebuilding verifies page boxes,
  // placement, the ICC stream, cross-references and absence of extra objects or marks.
  const object = pdf.indexOf('5 0 obj\n');
  const header = pdf.subarray(object, object + 280).toString('latin1');
  const match = object >= 0 && /^5 0 obj\n[^\n]+ \/Length (\d+) >>\nstream\n/.exec(header);
  if (!match) throw new Error('Invalid print PDF structure.');
  const start = object + match[0].length;
  const jpeg = pdf.subarray(start, start + Number(match[1]));
  const meta = await image(jpeg).metadata();
  if (meta.format !== 'jpeg' || meta.channels !== 3 || meta.hasAlpha ||
      meta.width !== g.canvasWidth || meta.height !== g.canvasHeight || meta.density !== g.targetPpi || !meta.icc?.equals(profile.bytes)) {
    throw new Error('Print PDF has incorrect image dimensions, format or embedded color profile.');
  }
  if (!pdf.equals(makePdf(jpeg, profile.bytes, g))) throw new Error('Print PDF failed geometry or flattening validation.');
  await image(jpeg).stats(); // Force decoding of the entire JPEG.
  return { effectivePpi: Math.min(meta.width / (g.width + 2 * g.bleed), meta.height / (g.height + 2 * g.bleed)),
    width: meta.width, height: meta.height, hash: sha256(pdf), fileSize: pdf.length };
}

export async function renderPrintFile(master, size, profile) {
  const g = printGeometry(size);
  const meta = await image(master).metadata();
  if (meta.width * 4 !== meta.height * 3 || (meta.orientation ?? 1) !== 1 || (meta.pages ?? 1) !== 1) {
    throw new Error('The purchased master must be an upright 3:4 still image.');
  }
  // Reject transparency rather than introducing a white matte into a purchased composition.
  if (meta.hasAlpha && !(await image(master).stats()).isOpaque) throw new Error('The purchased master has transparent pixels.');
  const jpeg = await image(master).removeAlpha().resize(g.trimWidth, g.trimHeight, { kernel: sharp.kernel.lanczos3 })
    .extend({ left: g.left, top: g.top, right: g.right, bottom: g.bottom, extendWith: 'copy' })
    // Set density first, then convert pixels with LittleCMS to the output profile.
    // withIccProfile transforms colors; it is not an ICC assignment-only operation.
    .withMetadata({ density: g.targetPpi }).withIccProfile(profile.path)
    .jpeg({ quality: 98, chromaSubsampling: '4:4:4' }).toBuffer();
  const bytes = makePdf(jpeg, profile.bytes, g);
  const validation = await validatePrintFile(bytes, size, profile);
  const sourcePpi = Math.min(meta.width / g.width, meta.height / g.height);
  return { bytes, ...validation, geometry: g, sourceWidth: meta.width, sourceHeight: meta.height, sourcePpi,
    upscaleFactor: Math.max(1, g.targetPpi / sourcePpi), upscaleMethod: 'lanczos3',
    qualityFlags: sourcePpi < PRINT_SPEC.supplierMinPpi ? ['low_native_detail'] :
      sourcePpi < PRINT_SPEC.targetPpi ? ['below_recommended_native_detail'] : [] };
}
