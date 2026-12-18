import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Every worker dependency is local/in-memory. Never inherit provider credentials,
// load developer environment files, or permit a real network request.
function runFixture(scenario) {
  return JSON.parse(execFileSync(process.execPath, ['--experimental-test-module-mocks', '--input-type=module', '-e', `
    import { mock } from 'node:test';
    import { PRINT_SPEC, printGeometry } from './print-spec.mjs';
    import { arteloProductInfo } from './artelo-manufacturing.mjs';
    const scenario = process.env.FIXTURE_SCENARIO;
    const g = printGeometry('9 × 12');
    const pdf = Buffer.from('local PDF fixture');
    const calls = { signed: 0, uploads: 0, statusReads: 0, submits: 0, mappingReads: 0, productInfo: null };
    const item = { id: 'item', artworkVersionId: 'version', artworkId: 'artwork',
      masterStoragePath: 'master', previewStoragePath: 'preview', variantId: 'variant',
      size: '9 × 12', frame: 'oak', printWidthInches: g.width, printHeightInches: g.height,
      aspectRatio: PRINT_SPEC.aspectRatio, orientation: PRINT_SPEC.orientation,
      supplierProductId: 'sku', quantity: 1, linePayableCents: 5000 };
    if (scenario === 'preview-master') item.masterStoragePath = item.previewStoragePath;
    const mapping = { verification_status: 'verified', verified_at: '2020-01-01T00:00:00Z',
      last_verified_at: '2020-01-02T00:00:00Z', verified_until: '2099-01-01T00:00:00Z',
      print_canvas_width_inches: g.width, print_canvas_height_inches: g.height,
      product_info: arteloProductInfo(item.size, item.frame), frame_lip_inches: 0.125, max_file_bytes: 10000 };
    if (scenario === 'missing-file-limit') mapping.max_file_bytes = null;
    if (scenario === 'invalid-file-limit') mapping.max_file_bytes = -1;
    if (scenario === 'unknown-overlap') mapping.frame_lip_inches = null;
    if (scenario === 'invalid-overlap') mapping.frame_lip_inches = -1;
    if (scenario === 'old-mats') mapping.product_info.includeMats = true;
    if (scenario === 'no-pins') mapping.product_info.includeHangingPins = false;
    if (scenario === 'unassembled') mapping.product_info.includeFramingService = false;
    if (scenario === 'wrong-paper') mapping.product_info.paperType = 'MattePoster';
    if (scenario === 'wrong-finish') mapping.product_info.frameColor = 'NaturalPremiumOak';
    if (scenario === 'stale-opening') mapping.mat_opening_width_inches = 6;
    if (['unverified', 'revoked'].includes(scenario)) mapping.verification_status = scenario;
    if (scenario === 'expired') mapping.verified_until = '2020-01-03T00:00:00Z';
    if (scenario === 'future') mapping.last_verified_at = '2098-01-01T00:00:00Z';
    if (scenario === 'future-original') mapping.verified_at = '2098-01-01T00:00:00Z';
    if (scenario === 'invalid-date') mapping.verified_until = 'invalid';
    if (scenario === 'missing-date') mapping.last_verified_at = null;
    if (scenario === 'missing-product-info') mapping.product_info = null;
    const fulfillment = { order_id: 'order', livemode: true, attempt_count: 0,
      lease_token: 'lease', lease_until: new Date(Date.now() + 60000).toISOString(), status: 'queued',
      shipping_address: { name: 'Local Fixture', street1: '1 Test St', zipcode: '10001',
        city: 'New York', state: 'NY', country: 'US' } };
    const jobs = [{ id: 'job', order_item_id: 'item', artwork_version_id: 'version',
      product_variant_id: 'variant', print_file_id: 'file', status: 'ready' }];
    const rows = {
      gallery_orders: { id: 'order', status: 'paid', items: [item], settled_amount_cents: 5000 },
      artwork_versions: { id: 'version', artwork_id: 'artwork', master_storage_path: item.masterStoragePath,
        preview_storage_path: 'preview', content_hash: 'fixture-hash' },
      product_variants: { id: 'variant', size: item.size, frame: item.frame, target_ppi: g.targetPpi,
        bleed_inches: g.bleed, safe_margin_inches: g.safeMargin },
      print_files: { id: 'file', artwork_version_id: 'version', cache_key: 'fixture-hash',
        validation_status: 'passed', storage_path: 'print.pdf', content_hash: 'fixture-hash', file_size_bytes: pdf.length,
        source_ppi: 96, validation_results: { upscale: { method: 'fixture-upscale' } } },
      print_fulfillments: fulfillment,
      print_supplier_uploads: { print_file_id: 'file' },
    };
    if (scenario === 'unpaid-order') rows.gallery_orders.status = 'pending';
    if (scenario === 'test-payment') fulfillment.livemode = false;
    if (scenario === 'wrong-integration') fulfillment.supplier_integration = 'another-integration';
    if (scenario === 'expired-lease') fulfillment.lease_until = '2020-01-01T00:00:00Z';
    if (scenario === 'ambiguous-upload') rows.print_supplier_uploads.started_at = '2020-01-01T00:00:00Z';
    if (scenario === 'duplicate-lines') {
      rows.gallery_orders.items.push({ ...item, id: 'second-item' });
      jobs.push({ ...jobs[0], id: 'duplicate-job' });
    }
    if (scenario === 'not-upscaled') rows.print_files.validation_results = {};
    if (scenario === 'reused-upload') rows.print_supplier_uploads.supplier_artwork_id = 'upload-fixture';
    const updates = [];
    const result = table => {
      if (table === 'artelo_variant_mappings') {
        calls.mappingReads++;
        if (scenario === 'revoked-before-upload' && calls.mappingReads > 1) mapping.verification_status = 'revoked';
        return scenario === 'missing' ? null : { ...mapping };
      }
      return table === 'print_preparation_jobs' ? jobs : rows[table];
    };
    const db = {
      from(table) {
        let changes;
        const execute = () => {
          if (changes && rows[table]) Object.assign(rows[table], changes);
          if (changes && table === 'print_fulfillments') updates.push(changes);
          return { data: result(table) };
        };
        const builder = {
          select() { return this; }, eq() { return this; }, is() { return this; },
          update(value) { changes = value; return this; },
          upsert() { return this; }, insert() { return this; },
          single: async () => execute(), maybeSingle: async () => execute(),
          then(resolve, reject) { return Promise.resolve(execute()).then(resolve, reject); },
        };
        return builder;
      },
      rpc: async name => ({ data: name === 'claim_print_job' ? [] : [{ ...fulfillment }] }),
      storage: { from: () => ({
        download: async () => ({ data: new Blob([pdf]) }),
        createSignedUrl: async () => { calls.signed++; return { data: { signedUrl: 'https://fixture.invalid/print.pdf' } }; },
      }) },
    };
    mock.module('./gallery.mjs', { namedExports: { db, checked: result => {
      if (result.error) throw result.error;
      return result.data;
    } } });
    mock.module('./print-renderer.mjs', { namedExports: {
      loadPrintProfile: async () => ({ bytes: Buffer.from('fixture ICC') }),
      renderPrintFile: async () => { throw new Error('unexpected render'); },
      sha256: () => 'fixture-hash', validatePrintFile: async () => ({ effectivePpi: 300 }),
    } });
    globalThis.fetch = async (url, init) => {
      if (url === 'https://www.artelo.com/api/open/uploads/files/create') {
        calls.uploads++;
        if (scenario === 'revoked-during-upload') mapping.verification_status = 'revoked';
        if (scenario === 'expired-during-upload') mapping.verified_until = '2020-01-03T00:00:00Z';
        if (scenario === 'config-changed-during-upload') mapping.product_info.includeMats = true;
        if (scenario === 'hold-during-upload') fulfillment.manual_hold = true;
        return Response.json({ id: 'upload-fixture', status: 'Success' });
      }
      if (url === 'https://www.artelo.com/api/open/uploads/files/get-by-id?id=upload-fixture') {
        calls.statusReads++;
        const upload = { id: 'upload-fixture', status: 'Success', fileType: 'PDF', size: pdf.length,
          width: g.canvasWidth, height: g.canvasHeight };
        if (scenario === 'pdf-rounding') { upload.width++; upload.height--; }
        if (scenario === 'wrong-upload-id') upload.id = 'other-file';
        if (scenario === 'wrong-upload-type') upload.fileType = 'PNG';
        if (scenario === 'wrong-upload-size') upload.size++;
        if (scenario === 'wrong-upload-width') upload.width += 2;
        if (scenario === 'wrong-upload-height') upload.height -= 2;
        if (scenario === 'missing-upload-dimensions') delete upload.width;
        if (scenario === 'pending-upload') return Response.json({ status: 'Pending' });
        return Response.json(upload);
      }
      if (url === 'https://www.artelo.com/api/open/orders/create') {
        calls.submits++;
        const order = JSON.parse(init.body);
        calls.productInfo = order.items[0].productInfo;
        return Response.json({ id: 'supplier-fixture', orderId: order.orderId, status: 'Received' });
      }
      throw new Error('Unexpected request blocked by local fixture');
    };
    const { runPrintWorkerOnce } = await import('./fulfillment.mjs');
    await runPrintWorkerOnce();
    console.log(JSON.stringify({ calls, outcome: updates.at(-1) }));
  `], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: process.env.HOME, DOTENV_CONFIG_PATH: '/dev/null',
      APP_ENV: 'production', FULFILLMENT_MODE: 'live', PRODUCTION_FULFILLMENT_ENABLED: 'true',
      ARTELO_MODE: 'live', ARTELO_PHYSICAL_QA_APPROVED: 'true', ARTELO_API_PDF_CONFIRMED: 'true',
      ARTELO_INTEGRATION_ID: 'local-fixture', ARTELO_API_KEY: 'fixture-only', FIXTURE_SCENARIO: scenario },
    stdio: ['ignore', 'pipe', 'pipe'],
  }));
}

test('worker holds invalid supplier approvals before sharing artwork or submitting an order', () => {
  for (const scenario of ['missing', 'unverified', 'revoked', 'expired', 'future', 'future-original',
    'invalid-date', 'missing-date', 'missing-product-info', 'revoked-before-upload']) {
    const { calls, outcome } = runFixture(scenario);
    assert.equal(outcome.status, 'held', scenario);
    assert.equal(outcome.error_message, 'supplier_mapping_unverified', scenario);
    assert.equal(calls.signed, 0, scenario);
    assert.equal(calls.uploads, 0, scenario);
    assert.equal(calls.submits, 0, scenario);
  }
});

test('worker rechecks approvals after supplier upload and holds changed mappings', () => {
  for (const scenario of ['revoked-during-upload', 'expired-during-upload']) {
    const { calls, outcome } = runFixture(scenario);
    assert.equal(calls.uploads, 1, scenario);
    assert.equal(calls.submits, 0, scenario);
    assert.equal(outcome.status, 'held', scenario);
    assert.equal(outcome.error_message, 'supplier_mapping_unverified', scenario);
  }
});

test('worker rejects approvals of a different manufacturing configuration before file exposure', () => {
  for (const scenario of ['old-mats', 'no-pins', 'unassembled', 'wrong-paper', 'wrong-finish', 'stale-opening']) {
    const { calls, outcome } = runFixture(scenario);
    assert.equal(outcome.error_message, 'supplier_configuration_mismatch', scenario);
    assert.equal(outcome.status, 'held', scenario);
    assert.equal(calls.signed + calls.uploads + calls.submits, 0, scenario);
  }
  const changed = runFixture('config-changed-during-upload');
  assert.equal(changed.calls.submits, 0);
  assert.equal(changed.outcome.error_message, 'supplier_configuration_mismatch');
});

test('worker preserves the valid approval path using only mocked Artelo responses', () => {
  const { calls, outcome } = runFixture('verified');
  assert.equal(calls.signed, 1);
  assert.equal(calls.uploads, 1);
  assert.equal(calls.submits, 1);
  assert.equal(calls.mappingReads, 3);
  assert.equal(outcome.status, 'submitted');
  assert.equal(outcome.supplier_order_id, 'supplier-fixture');
  assert.equal(calls.productInfo.includeMats, false);
  assert.equal(calls.productInfo.includeHangingPins, true);
  assert.equal(calls.productInfo.includeFramingService, true);
  assert.equal(calls.productInfo.paperType, 'ArchivalMatteFineArt');
  assert.equal(calls.productInfo.orientation, 'Vertical');
});

test('worker requires explicitly reviewed no-mat frame overlap before sharing artwork', () => {
  for (const scenario of ['unknown-overlap', 'invalid-overlap']) {
    const { calls, outcome } = runFixture(scenario);
    assert.equal(outcome.status, 'held');
    assert.equal(outcome.error_message, 'supplier_overlap_unverified');
    assert.equal(calls.signed + calls.uploads + calls.submits, 0);
  }
});

test('worker holds incorrect processed uploads before manufacturing', () => {
  const scenarios = {
    'wrong-upload-id': 'supplier_upload_identity_mismatch',
    'wrong-upload-type': 'supplier_upload_file_mismatch',
    'wrong-upload-size': 'supplier_upload_file_mismatch',
    'wrong-upload-width': 'supplier_processed_dimensions_failed',
    'wrong-upload-height': 'supplier_processed_dimensions_failed',
    'missing-upload-dimensions': 'supplier_processed_dimensions_failed',
  };
  for (const [scenario, code] of Object.entries(scenarios)) {
    const { calls, outcome } = runFixture(scenario);
    assert.equal(calls.uploads, 1, scenario);
    assert.equal(calls.statusReads, 1, scenario);
    assert.equal(calls.submits, 0, scenario);
    assert.equal(outcome.status, 'held', scenario);
    assert.equal(outcome.error_message, code, scenario);
  }
});

test('worker checks new and reused uploads and preserves exact placement under PDF rounding', () => {
  for (const scenario of ['pdf-rounding', 'reused-upload', 'missing-file-limit']) {
    const { calls, outcome } = runFixture(scenario);
    assert.equal(calls.statusReads, 1, scenario);
    assert.equal(calls.uploads, scenario === 'reused-upload' ? 0 : 1, scenario);
    assert.equal(calls.submits, 1, scenario);
    assert.equal(outcome.status, 'submitted', scenario);
    assert.deepEqual(calls.productInfo.designs[0].overrides,
      { x: 0, y: 0, rotation: 0, width: 2775, height: 3675 }, scenario);
  }
  const pending = runFixture('pending-upload');
  assert.equal(pending.calls.submits, 0);
  assert.equal(pending.outcome.error_message, undefined);
});

test('worker rejects preview masters, duplicate lines and invalid file limits before exposure', () => {
  for (const [scenario, code] of [['preview-master', 'production_master_is_preview'],
    ['duplicate-lines', 'order_line_count_mismatch'], ['invalid-file-limit', 'print_file_validation_failed'],
    ['not-upscaled', 'print_not_upscaled']]) {
    const { calls, outcome } = runFixture(scenario);
    assert.equal(outcome.status, 'held', scenario);
    assert.equal(outcome.error_message, code, scenario);
    assert.equal(calls.signed + calls.uploads + calls.submits, 0, scenario);
  }
});

test('fulfillment audit: unpaid and non-live orders cannot expose artwork or submit physical orders', () => {
  for (const [scenario, code] of [['unpaid-order', 'verified_shipping_address_missing'],
    ['test-payment', 'supplier_environment_disabled'], ['wrong-integration', 'supplier_integration_mismatch']]) {
    const { calls, outcome } = runFixture(scenario);
    assert.equal(outcome.status, 'held', scenario);
    assert.equal(outcome.error_message, code, scenario);
    assert.equal(calls.signed + calls.uploads + calls.submits, 0, scenario);
  }
});

test('fulfillment audit: expired leases, new holds and ambiguous uploads cannot create an order', () => {
  for (const [scenario, code] of [['expired-lease', 'fulfillment_claim_lost'],
    ['hold-during-upload', 'fulfillment_claim_lost'], ['ambiguous-upload', 'supplier_upload_requires_reconciliation']]) {
    const { calls, outcome } = runFixture(scenario);
    assert.equal(outcome.status, 'held', scenario);
    assert.equal(outcome.error_message, code, scenario);
    assert.equal(calls.submits, 0, scenario);
    if (scenario === 'ambiguous-upload') assert.equal(calls.uploads, 0);
  }
});