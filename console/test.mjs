import './overview.test.mjs';
import './history-query.test.mjs';
import './route-area.test.mjs';
import './area.test.mjs';
import './route-shape.test.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const html = read('dist/index.html');
const js = read('dist/js/bundle.js');
const ids = new Set(Array.from(html.matchAll(/\bid="([^"]+)"/g), m=>m[1]));
const legacy = JSON.parse(read('controls-0.1.14.json'));

test('stable controls, UI sections and API routes', () => {
  for (const id of Object.keys(legacy.ids)) assert.ok(ids.has(id), id);
  for (const path of legacy.apis) assert.ok(js.includes(path), path);
  for (const match of html.matchAll(/<use href="#([^"]+)"/g)) assert.ok(ids.has(match[1]),match[1]);
  for (const match of js.matchAll(/\$\('([\w-]+)'\)/g)) {
    assert.ok(ids.has(match[1]) || ['pickOther','pickMsg'].includes(match[1]),match[1]);
  }
});
test('each visual option points at an existing native select value', () => {
  for(const m of html.matchAll(/data-select="([^"]+)"[^>]*>([\s\S]*?)<\/div>/g)) {
    const options = Array.from(m[2].matchAll(/type="radio"[^>]+value="([^"]+)"/g),r=>r[1]);
    assert.deepEqual(options,legacy.ids[m[1]].choices);
  }
});
const format = read('./src/lib/format.js');
function formatResult(expr) { return runInNewContext(format+'\n'+expr,{}); }
test('pace rounding and blank data', () => {
  assert.equal(formatResult('pace(1,359.8)'), '6′00″/km');
  assert.equal(formatResult('pace(0,540)'), '—');
  assert.equal(formatResult('fmtDur(89)'), '1′29″');
});
test('escaped content stays text', () => {
  assert.equal(formatResult("esc('<b> &')"),'&lt;b&gt; &amp;');
});
