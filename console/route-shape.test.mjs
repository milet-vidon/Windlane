import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

// Load the actual distance and validation helpers used in the browser.
const source = path => readFileSync(new URL('./src/features/' + path, import.meta.url), 'utf8');
const geometry = ['geo/drawing.js', 'records/trace.js', 'geo/route-shape.js'].map(source).join('\n;\n');
const document = {addEventListener() {}};
const {cleanHistoryRoute, historySection, projectToHistory, routeLenM, segmentFraction} =
  runInNewContext(geometry + '\n;({cleanHistoryRoute, historySection, projectToHistory, routeLenM, segmentFraction})', {document});

const A = [32, 118], B = [32, 118.002], C = [32.002, 118.002], D = [32.002, 118];
const open = [A, B, C, D];
const loop = [...open, A];
const north = (p, meters) => [p[0] + meters * 180 / (Math.PI * 6371000), p[1]];
const near = (actual, expected, eps = 1e-8) =>
  assert.ok(Math.abs(actual - expected) < eps, `expected ${expected}, got ${actual}`);
function samePath(actual, expected) {
  assert.equal(actual.length, expected.length);
  actual.forEach(([lat, lng], i) => {
    near(lat, expected[i][0]);
    near(lng, expected[i][1]);
  });
}

test('projection targets the nearest segment interior and uses latitude-scaled longitude', () => {
  const hit = projectToHistory(north([32, 118.001], 22), open);
  samePath([hit.point], [[32, 118.001]]);
  near(hit.pos, 0.5);
  near(hit.meters, 22);
  // At 60 degrees the eastward leg has half the scale of the northward leg.
  near(segmentFraction([60, 118.002], [60, 118], [60.002, 118.002]), 0.2);
});

test('projection clamps to endpoints, tolerates repeated vertices and ignores missing segments', () => {
  assert.equal(segmentFraction(A, A, A), 0);
  assert.equal(projectToHistory([32, 117.999], [A, A, B]).pos, 0);
  assert.equal(projectToHistory([32, 118.003], [A, B]).pos, 1);
  assert.equal(projectToHistory(A, [A]), null);
});

test('clicks up to 50 m snap onto the route, farther clicks leave the previous selection intact', () => {
  // Execute the production click handler with only its map and form effects stubbed out.
  const fields = {rMode:{value:'history'}, histFollow:{checked:true}, atlasCard:{classList:{contains:()=>false}}};
  const app = runInNewContext([geometry, source('records/route-venue.js'),source('records/route-focus.js'), `
    historySelection = {source:histRoute, start:null, end:null, path:histRoute.pts};
    resetRouteLayers = updateHistoryDistance = syncHistoryLocation = drawHistoryPath = historyStatus = queueHistoryQuery = () => {};
    ({changeHistoryPoint, activeHistoryPath})
  `].join('\n;\n'), {
    document, matchMedia:()=>({matches:false}), histRoute:{pts:open}, $:id => fields[id] ??= {}, renderHistInfo() {}, setOut() {}
  });
  const click = meters => app.changeHistoryPoint('start', north([32,118.001], meters));
  assert.equal(click(50), true);
  const selected = app.activeHistoryPath();
  samePath(selected, [[32,118.001], B, C, D]);
  assert.equal(click(50.01), false);
  assert.equal(app.activeHistoryPath(), selected);
});

test('open routes retain all corners between projected endpoints and allow one-sided edits', () => {
  const start = projectToHistory([32, 118.0005], open);
  const end = projectToHistory([32.002, 118.001], open);
  samePath(historySection(open, start, end), [start.point, B, C, end.point]);
  samePath(historySection(open, start, null), [start.point, B, C, D]);
  samePath(historySection(open, null, end), [A, B, C, end.point]);
  samePath(historySection(open, null, null), [A, B, C, D]);
});

test('an open route cannot wrap, reverse direction, or collapse to a sub-meter segment', () => {
  const start = projectToHistory(B, open);
  assert.equal(historySection(open, start, projectToHistory(A, open)), null);
  assert.equal(historySection(open, start, start), null);
  assert.equal(historySection(open, start, projectToHistory(north(B, 0.4), open)), null);
  assert.equal(historySection(open, projectToHistory(D, open), null), null);
});

test('rotating a closed route preserves its length and wraps through the seam just once', () => {
  const start = projectToHistory([32.002, 118.001], loop);
  const rotated = historySection(loop, start, null);
  samePath(rotated, [start.point, D, A, B, C, start.point]);
  near(routeLenM(rotated), routeLenM(loop), 1e-5);
  samePath(historySection(loop, start, projectToHistory(B, loop)), [start.point, D, A, B]);
  samePath(historySection(loop, projectToHistory(B, loop), null), [B, C, D, A, B]);
});

test('near-closed tracks wrap only when the endpoint gap is within 25 m', () => {
  const start = projectToHistory(C, open);
  const end = projectToHistory(B, open);
  const last = north(A, 25);
  samePath(historySection([...open, last], start, end), [C, D, last, A, B]);
  assert.equal(historySection([...open, north(A, 25.01)], start, end), null);
});

test('on repeated laps an overlapping endpoint selects the next passage after the start', () => {
  const laps = [...loop, B, C, D, A];
  const start = projectToHistory(C, laps);
  const end = projectToHistory(B, laps, start.pos);
  assert.equal(end.pos, 5);
  samePath(historySection(laps, start, end), [C, D, A, B]);
});

test('stored routes normalize numeric strings, drop unusable samples and remeasure length', () => {
  const pts = [['32','118'], A, null, [94,118], [-1,118], [32,0], [32,''], ['NaN',118], B, C, A];
  const input = {rrid:42, pts, meters:1};
  const route = cleanHistoryRoute(input);
  samePath(route.pts, [A, B, C, A]);
  assert.equal(route.rrid, '42');
  near(route.meters, routeLenM([A, B, C, A]));
  assert.equal(input.pts.length, 11);
  assert.equal(input.meters, 1);
});

test('missing, malformed, duplicate-only and sub-meter saved routes are discarded', () => {
  for (const item of [null, {}, {pts:'broken'}, {pts:[]}, {pts:[A, A, [null, 118]]},
    {pts:[[true,118],B]}, {pts:[[[32],118],B]}, {pts:[A, north(A, .4)]}, {pts:[[32, 181], [Infinity, 118], [32, 'x']]}]) {
    assert.equal(cleanHistoryRoute(item), null);
  }
});

test('two distant routes refresh the GCJ start and end, reject a late points response, and restore the old location', async () => {
  const fields = Object.create(null);
  const $ = key => fields[key] ??= {value:'', disabled:false, classList:{toggle(){}}, dispatchEvent(){}};
  const requests = [];
  const api = url => new Promise(resolve=>requests.push({url,resolve}));
  const logs = [];
  const library = source('records/library.js');
  const hooks = [
    geometry, source('geo/coordinates.js'), library,
    source('records/route-venue.js'),source('records/route-focus.js'),`
      initMap = syncHistoryVisibility = focusHistoryPath = drawHistoryPath = syncLocToMap = drawEndMarker = () => {};
      const switchTo = pts => {
        histRoute = cleanHistoryRoute({label:'test',pts});
        syncHistoryMode();
      };
      ({switchTo, changeHistoryPoint, locBody, endBody, routeCustomPath,
        fetchFencesAndPoints, leave(){ $('rMode').value='free'; syncHistoryMode(); }})
    `
  ].join('\n;\n');
  const f = runInNewContext(hooks,{document, $, api, Event, URLSearchParams, clearTimeout,
    busy(btn,state){btn.disabled=state;},discardPreview(){},stopOtherMapModes(){},syncVenues(){},setOut(){},esc:String, window:{__fences:[]}, map:null, layer:null,
    previewLayer:null, trackLayer:null, lastFence:null,lastCheckpoints:[],drawPreview(){logs.push('preview');},
    matchMedia:()=>({matches:false})});
  $('atlasCard').classList.contains = () => false;
  $('rMode').value = 'history';
  $('histFollow').checked = true;
  for (const [key,value] of Object.entries({llLat:'40',llLng:'105',llCoord:'bd09',endLat:'41',endLng:'106'})) $(key).value=value;
  f.switchTo(open);
  assert.deepEqual({...f.locBody()}, {lat:A[0],lng:A[1],coord:'gcj02'});
  assert.deepEqual({...f.endBody()}, {endLat:D[0],endLng:D[1]});
  const pending = f.fetchFencesAndPoints();
  const other = open.map(([a,b])=>[a+1,b+1]);
  f.switchTo(other);
  requests[0].resolve({points:[]});
  await pending;
  assert.deepEqual(logs,[]);
  assert.equal($('llFetch').disabled,false);
  assert.equal(f.changeHistoryPoint('start',[33,119.001]),true);
  assert.equal(f.changeHistoryPoint('end',[33.001,119.002]),true);
  samePath(f.routeCustomPath(), [[33,119.001],other[1],[33.001,119.002]]);
  assert.deepEqual({...f.locBody()},{lat:33,lng:119.001,coord:'gcj02'});
  assert.deepEqual({...f.endBody()},{endLat:33.001,endLng:119.002});
  const next = f.fetchFencesAndPoints();
  const query = new URL(requests[1].url,'http://localhost').searchParams;
  assert.equal(query.get('lat'),'33.000000');
  assert.equal(query.get('lng'),'119.001000');
  assert.equal(query.get('distance'),$('rDist').value);
  requests[1].resolve({points:[]});
  await next;
  assert.deepEqual(logs,['preview']);
  f.leave();
  assert.deepEqual({...f.locBody()},{lat:40,lng:105,coord:'bd09'});
  assert.deepEqual({...f.endBody()},{endLat:41,endLng:106});
  assert.equal($('llLat').disabled,false);
});
