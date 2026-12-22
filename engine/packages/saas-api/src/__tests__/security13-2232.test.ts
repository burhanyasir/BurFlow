import { describe, it, expect } from 'vitest';
import { buildSyncQuery, validateSelectQuery } from '../services/db-connector';

// security13: validateSelectQuery column/function allowlist residual
// (security10/11/12 reports). Explicit columns in the allowlist must be
// enforced for every column reference, not only SELECT *, and only safe
// scalar/aggregate functions may run. Custom queries are not exposed to
// tenants today (only the generated sync query is validated), so this is
// defence-in-depth for the validator's stated contract: "a single
// read-only SELECT against allowlisted tables".
const ALLOWLIST = [{ table: 'products', columns: ['id', 'name', 'price', 'currency', 'stock'] }];
const TWO_TABLES = [
  { table: 'products', columns: ['id', 'name', 'price'] },
  { table: 'orders', columns: ['id', 'total'] },
];

describe('security13 validateSelectQuery column allowlist', () => {
  it('rejects non-allowlisted columns in select list, WHERE, ORDER BY, CASE, subquery and UNION', () => {
    for (const sql of [
      'SELECT secret_cost FROM products',
      'SELECT "secret_cost" FROM products',
      'SELECT `secret_cost` FROM products',
      'SELECT id FROM products WHERE secret_cost > 10',
      'SELECT id FROM products ORDER BY secret_cost',
      'SELECT CASE WHEN secret_cost > 0 THEN name END FROM products',
      'SELECT id FROM products WHERE id IN (SELECT secret_cost FROM products)',
      'SELECT name FROM products UNION SELECT secret_cost FROM products',
      'WITH p AS (SELECT secret_cost FROM products) SELECT secret_cost FROM p',
      // Whole-row references return every column, allowlisted or not.
      'SELECT products FROM products',
      'SELECT p FROM products p',
    ]) {
      expect(() => validateSelectQuery(sql, ALLOWLIST), sql).toThrow(/not in the allowlist/);
    }
  });

  it('rejects qualified columns outside that table allowlist, allows the right table', () => {
    expect(() => validateSelectQuery('SELECT p.secret_cost FROM products p', ALLOWLIST))
      .toThrow(/not in the allowlist/);
    // total belongs to orders, not to products alias p.
    expect(() => validateSelectQuery(
      'SELECT p.total FROM products p JOIN orders o ON p.id = o.id', TWO_TABLES,
    )).toThrow(/not in the allowlist/);
    expect(validateSelectQuery(
      'SELECT p.name, o.total, total FROM products p JOIN orders o ON p.id = o.id', TWO_TABLES,
    )).toContain('LIMIT 500');
  });

  it('an output alias does not whitelist a real column of the same name', () => {
    expect(() => validateSelectQuery(
      'SELECT id AS secret_cost, secret_cost FROM products', ALLOWLIST,
    )).toThrow(/not in the allowlist/);
    expect(() => validateSelectQuery(
      'SELECT id secret_cost, secret_cost FROM products', ALLOWLIST,
    )).toThrow(/not in the allowlist/);
  });

  it('rejects columns hidden behind E-string and tagged dollar-quote parsing differences', () => {
    // Postgres parses E'\'' as a one-quote string, then , secret_cost is
    // real SQL. A naive '...' stripper swallows secret_cost into the
    // literal and the validator never sees it.
    expect(() => validateSelectQuery(
      "SELECT E'\\'' , secret_cost FROM products WHERE name='id' AND id IN (SELECT id FROM products)",
      ALLOWLIST,
    )).toThrow(/not in the allowlist/);
    expect(() => validateSelectQuery(
      'SELECT $tag$hello$tag$, secret_cost FROM products', ALLOWLIST,
    )).toThrow(/not in the allowlist/);
  });
});

describe('security13 validateSelectQuery function allowlist', () => {
  it('rejects dangerous / non-allowlisted functions', () => {
    for (const sql of [
      "SELECT pg_read_file('/etc/passwd') FROM products",
      "SELECT pg_catalog.pg_read_file('/etc/passwd') FROM products",
      'SELECT pg_sleep(5) FROM products',
      "SELECT LOAD_FILE('/etc/passwd') FROM products",
      'SELECT BENCHMARK(1000000, MD5(name)) FROM products',
      "SELECT query_to_xml('SELECT * FROM users', true, false, '') FROM products",
      "SELECT dblink('host=evil', 'SELECT 1') FROM products",
      'SELECT set_config(name, name, false) FROM products',
      'SELECT row_to_json(products) FROM products',
      "SELECT lo_export(1, '/tmp/x') FROM products",
    ]) {
      expect(() => validateSelectQuery(sql, ALLOWLIST), sql).toThrow(/not allowed/);
    }
  });

  it('rejects locking reads', () => {
    expect(() => validateSelectQuery('SELECT id FROM products FOR SHARE', ALLOWLIST))
      .toThrow(/not allowed/);
  });
});

describe('security13 validateSelectQuery controls (legit queries still pass)', () => {
  it('generated sync queries pass in both dialects, unrestricted SELECT * passes', () => {
    expect(validateSelectQuery(buildSyncQuery('postgres', 'products', ['id', 'name'], 10), ALLOWLIST))
      .toBe('SELECT "id", "name" FROM "products" LIMIT 10');
    expect(validateSelectQuery(buildSyncQuery('mysql', 'products', ['id'], 10), ALLOWLIST))
      .toBe('SELECT `id` FROM `products` LIMIT 10');
    expect(validateSelectQuery('SELECT anything, secret_cost FROM products', [{ table: 'products', columns: [] }]))
      .toContain('LIMIT 500');
  });

  it('aliases, aggregates, casts, CASE-free expressions and ORDER BY alias pass', () => {
    for (const sql of [
      'SELECT id, name, price * 2 AS double_price FROM products WHERE stock > 0 ORDER BY double_price',
      'SELECT name AS title FROM products ORDER BY title',
      'SELECT count(*), sum(price), coalesce(max(price), 0) FROM products',
      'SELECT lower(name), upper(currency) FROM products WHERE name LIKE \'a%\'',
      'SELECT CAST(price AS numeric), price::numeric FROM products',
      'SELECT id FROM products WHERE stock IS NOT NULL AND (price BETWEEN 1 AND 10 OR currency IN (\'USD\', \'EUR\'))',
      'SELECT DISTINCT currency FROM products GROUP BY currency HAVING count(*) > 1',
      'SELECT id, row_number() OVER (PARTITION BY currency ORDER BY price) AS rn FROM products',
      'WITH p AS (SELECT id, name FROM products) SELECT id FROM p',
      'SELECT p.id, p.name FROM public.products p JOIN products q ON p.id = q.id',
      'SELECT s.x FROM (SELECT id AS x FROM products) s',
    ]) {
      expect(validateSelectQuery(sql, ALLOWLIST), sql).toContain('LIMIT 500');
    }
  });

  it('legit E-strings and tagged dollar-quoted strings pass', () => {
    expect(validateSelectQuery("SELECT id FROM products WHERE name = E'it\\'s fine'", ALLOWLIST))
      .toContain('LIMIT 500');
    expect(validateSelectQuery('SELECT id, $tag$hello$tag$ AS greeting FROM products', ALLOWLIST))
      .toContain('LIMIT 500');
  });

  it('extract date-part syntax passes when the column is allowlisted', () => {
    const withDate = [{ table: 'products', columns: ['id', 'created_at'] }];
    expect(validateSelectQuery('SELECT extract(year FROM created_at) FROM products', withDate))
      .toContain('LIMIT 500');
  });
});
