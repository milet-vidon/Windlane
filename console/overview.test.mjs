import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';

const read = file => readFileSync(new URL('./src/'+file, import.meta.url),'utf8');
const noDom = () => ({addEventListener(){}});
const f=runInNewContext([
  read('lib/format.js'),
  read('features/records/overview.js'),
  read('features/quick-find.js'),
  '({mileageSeries,quickResults})'
].join('\n;\n'), {
  $:noDom, document:noDom(), recordFacts:row=>row
});

test('mileage has no synthetic minimum, even for an empty account',()=>{
  assert.equal(f.mileageSeries([]).length,0);
  assert.equal(f.mileageSeries([{distance:0,date:'—'}])[0].height,0);
});

test('chronological bars retain the original record identity and scale',()=>{
  const rows=[{date:'2026-12-09',distance:1.25},{date:'2026-12-01',distance:2.5}];
  const bars=f.mileageSeries(rows);
  assert.deepEqual(Array.from(bars,b=>[b.index,b.height]),[[1,100],[0,50]]);
  assert.equal(rows[0].distance,1.25);
});

test('navigation and history search support multiple words or an exact record id',()=>{
  const rows=[{id:419,distance:2.1,date:'2026-12-01'},{rrid:520,distance:3,date:'2026-12-03'}];
  assert.equal(f.quickResults('12-03  3.00 KM',rows)[0].id,520);
  assert.equal(f.quickResults('419',rows)[0].id,419);
  assert.equal(f.quickResults('里程',rows)[0].label,'学期进度');
  assert.equal(f.quickResults('提交',rows).length,0);
  assert.equal(f.quickResults('xyz',rows).length,0);
});
