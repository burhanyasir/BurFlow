// dash1753 dashboard hunt (frontend half): the SignupDashboard
// "Brand colour found" tile divided every business's detected colour
// by signups, so it could claim over 100% "of all signups". The
// backend now counts signups whose own business has a colour; the
// tile copy must name that population so the number reads as what it
// is, not as a count of websites scanned platform-wide.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const page = readFileSync(join(here, '..', 'src/pages/admin/owner/SignupDashboard.tsx'), 'utf8');

test('brand colour tile names the signup population it counts', () => {
  assert.match(page, /% of signups had a brand colour found/);
  assert.doesNotMatch(page, /% of all signups \(rough guide/);
});
