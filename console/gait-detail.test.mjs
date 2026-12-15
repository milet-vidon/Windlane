import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {gzipSync} from 'node:zlib';

const read = file => readFileSync(new URL('./src/' + file + '.js', import.meta.url), 'utf8');
const source = ['lib/format', 'features/records/timeline', 'features/records/trace', 'features/records/gait']
  .map(read).join('\n;\n');
const gzip = value => gzipSync(JSON.stringify(value)).toString('base64');
const bucket = (beginTime, stepsNum) => ({beginTime, endTime:beginTime + 10000, stepsNum});

function fixture() {
  const detail = {}, remembered = [];
  const layer = {addTo() {}, clearLayers() {}};
  const page = {
    Blob, DecompressionStream, Response, atob, console:{log() {}, warn() {}},
    document:{querySelectorAll:() => []}, $:() => detail, layer,
    L:{polyline:() => layer, circleMarker:() => layer}, map:{invalidateSize() {}},
    historyOwnsMap:() => true, addUseRouteButton() {}
  };
  runInNewContext(source, page);
  page.rememberGaitDetail = (...args) => remembered.push(args);
  return {page, detail, remembered};
}

test('only complete active ten-second windows and full kilometres contribute', async () => {
  const {page} = fixture();
  const ranges = await page.detailGaitRanges({
    stepsPerTenSec:[bucket(0, '28'), bucket(10000, 31), bucket(20000, 0), null,
      bucket(30000, -3), bucket(40000, true), bucket(50000, 3.5), bucket(60000, ''),
      {beginTime:70000, endTime:72500, stepsNum:8}, {beginTime:null, endTime:10000, stepsNum:4}],
    lapsJson:JSON.stringify([{isFullLap:true, distance:'1000', avgStride:'104.25'},
      {distance:1000, step:800}, {distance:1000, isFullLap:false, avgStride:150},
      {distance:32, avgStride:8}, {isFullLap:true, distance:50, avgStride:400},
      {distance:1000, avgStride:null, step:0}, {avgStride:500}, null])
  }, {step_freq_json:gzip([bucket(0, 45)])});
  assert.deepEqual(structuredClone(ranges), {
    cadence:{min:168, max:186, count:2}, stride:{min:104.25, max:125, count:2}
  });
});

test('a padded final bucket does not contribute to minimum cadence', async () => {
  const {page} = fixture();
  for (const start of [0, 1800000000000]) {
    const result = await page.detailGaitRanges({
      totalTime:23, startTime:start/1000, stopTime:start+23000,
      stepsPerTenSec:[bucket(start,25),bucket(start+10000,26),bucket(start+20000,3)]
    });
    assert.deepEqual(structuredClone(result.cadence), {min:150, max:156, count:2});
  }
});

test('missing or broken columns leave the other metric and whole-run estimates intact', async () => {
  const {page} = fixture();
  const d = {totalDis:2000, totalTime:600, avgStepFreq:160, step_freq_json:'[invalid', laps_json:'!'};
  const ranges = await page.detailGaitRanges(d, {laps_json:gzip([{isFullLap:true, avgStride:115}])});
  assert.deepEqual(structuredClone(ranges), {cadence:null, stride:{min:115, max:115, count:1}});
  const html = page.detailHtml(d, 0, ranges);
  assert.match(html, /125\.0 厘米\/步（估算）/);
  assert.match(html, /115 厘米\/步（1 个完整公里）/);
  assert.doesNotMatch(html, /最低|最高|NaN|Infinity/);
  assert.deepEqual(structuredClone(await page.detailGaitRanges({})), {cadence:null, stride:null});
});

test('selection reuses the track response and keeps the original list and detail objects', async () => {
  const {page, detail, remembered} = fixture();
  const row = Object.freeze({rrid:42});
  const d = Object.freeze({totalDistance:2000, totalTime:600, totalSteps:1800});
  const obs = {
    run_data:gzip({allLocJson:JSON.stringify([{lat:25, lng:110}, {lat:25.01, lng:110}])}),
    step_freq_json:gzip([bucket(0, 29), bucket(10000, 31)]),
    laps_json:gzip([{distance:1000, avgStride:108}, {distance:1000, avgStride:114}])
  };
  const calls = [];
  page.api = async url => {
    calls.push(url);
    return url === '/api/record/42' ? d : {data:obs};
  };
  await page.selectRec(row);
  assert.deepEqual(calls, ['/api/record/42', '/api/obs/fetch']);
  assert.equal(remembered.length, 1);
  assert.equal(remembered[0][0], row);
  assert.equal(remembered[0][1], d);
  assert.deepEqual(structuredClone(remembered[0][2]), {
    cadence:{min:174, max:186, count:2}, stride:{min:108, max:114, count:2}
  });
  assert.match(detail.innerHTML, /180\.0 步\/分/);
  assert.match(detail.innerHTML, /111\.1 厘米\/步/);
  assert.match(detail.innerHTML, /最低 174，最高 186 步\/分/);
  assert.match(detail.innerHTML, /最低 108，最高 114 厘米\/步/);
  assert.doesNotMatch(detail.innerHTML, /估算/);
});

test('late decompression cannot replace the newly selected record', {timeout:2000}, async () => {
  const {page, remembered} = fixture();
  let resume, started;
  const decoding = new Promise(resolve => { started = resolve; });
  page.ungzipB64 = () => new Promise(resolve => { resume = resolve; started(); });
  const calls = [];
  page.api = async url => {
    calls.push(url);
    return {route:[{lat:25, lng:110}], stepsPerTenSec:url.endsWith('/1') ? 'packed' : [bucket(0, 30)]};
  };
  const first = page.selectRec({rrid:1});
  await decoding;
  await page.selectRec({rrid:2});
  resume(JSON.stringify([bucket(0, 26)]));
  await first;
  assert.deepEqual(calls, ['/api/record/1', '/api/record/2']);
  assert.deepEqual(remembered.map(([row]) => row.rrid), [2]);
});
