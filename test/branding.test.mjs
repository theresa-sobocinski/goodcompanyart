import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

for (const filename of ['index.html', 'commerce-admin.html', 'operations-admin.html', 'print-admin.html']) {
  test(`${filename}: page title and static visible copy use companion piece`, async () => {
    const source = await readFile(new URL(`../${filename}`, import.meta.url), 'utf8');
    assert.match(source, /<title>companion piece\b/);
    const visible = source.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ');
    assert.doesNotMatch(visible, /goodcompany/i);
    if (filename === 'index.html') {
      assert.match(source, /<h4>companion piece<\/h4>/);
      assert.match(source, /© 2026 companion piece/);
      assert.doesNotMatch(source, /Goodcompany/);
      assert.ok(source.includes('By subscribing, you agree to receive companion piece emails.'));
      assert.ok(source.includes("document.title = 'companion piece — Your pet, turned into art.'"));
    }
  });
}

for (const filename of ['app/layout.tsx', 'app/admin/page.tsx', 'app/admin/orders/page.tsx']) {
  test(`${filename}: Next.js metadata uses companion piece`, async () => {
    const source = await readFile(new URL(`../${filename}`, import.meta.url), 'utf8');
    assert.match(source, /title: 'companion piece\b/);
    assert.doesNotMatch(source, /goodcompany/i);
  });
}

test('admin sign-in copy uses companion piece without renaming the auth integration', async () => {
  const source = await readFile(new URL('../app/admin/admin-auth.tsx', import.meta.url), 'utf8');
  assert.ok(source.includes('Sign in to your companion piece dashboard.'));
  assert.ok(source.includes('window.goodcompanyAuth'));
});

test('dynamic About copy uses companion piece', async () => {
  const source = await readFile(new URL('../gallery-client.js', import.meta.url), 'utf8');
  assert.ok(source.includes("infoCopy.About = ['companion piece turns"));
  assert.doesNotMatch(source, /Goodcompany/);
});