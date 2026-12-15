import './overview.test.mjs';
import './gait-detail.test.mjs';
import './gait-preview.test.mjs';
import './preview-submit.test.mjs';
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

test('preview and batch requests use the same altitude defaults and manual overrides', async () => {
  const inputs = {}, requests = [];
  const $ = id => inputs[id] ??= {value:'', addEventListener(){}};
  $('rDist').value = '2';
  $('rDur').value = '12';
  const features = ['session/fields', 'session/preview', 'session/submit', 'identity/actions'];
  runInNewContext(features.map(file => read('src/features/'+file+'.js')).join('\n;\n'), {
    $, renderedAccount:'tester', busy(){}, esc:String, confirm:()=>true, resolveStartAt:async()=>null,
    followingHistory:()=>false, historyMissing:()=>false, historyOwnsMap:()=>false,
    beginRouteRequest:()=>1, routeRevision:1, submitMode:()=>'free', routeCustomPath:()=>[],
    locBody:()=>({}), historyAreaBody:()=>({}), endBody:()=>({}), loadRecords(){}, loadAccounts(){},
    async api(url, options) {
      const {altMin, altMax} = JSON.parse(options.body);
      requests.push([url, altMin, altMax]);
      return {ok:false};
    }
  });
  for (const [lo, hi, min, max] of [
    ['', '', 38, 49], ['35', '49', 35, 49], ['200', '260', 200, 260], ['0', '5', 0, 5],
    ['100', '', 38, 49], ['', '100', 38, 49], ['50', '30', 38, 49],
    ['100', '101', 38, 49], ['-500', '0', 38, 49], ['0', '9000', 38, 49]
  ]) {
    $('rAltMin').value = lo;
    $('rAltMax').value = hi;
    for (const id of ['planBtn', 'accBatch']) await $(id).onclick();
    assert.deepEqual(requests.splice(0), ['/api/plan', '/api/batch'].map(url => [url, min, max]));
  }
});
