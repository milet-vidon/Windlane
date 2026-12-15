import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';

const read = file => readFileSync(new URL('./src/' + file + '.js', import.meta.url), 'utf8');
const source = ['lib/format', 'features/records/timeline', 'features/records/gait'].map(read).join('\n;\n');
const f = runInNewContext(source + '\n({gaitAverage, rememberGaitDetail, gaitReference, gaitPreviewHtml})');
const render = runInNewContext(source + '\n' + read('features/session/preview') + '\nsimulatedGaitHtml', {$:()=>({})});
const runs = () => [10, 150, 160, 170, 400].map((avgStepFreq, i) =>
  ({rrid:i+1, totalDis:2000, totalTime:'600', avgStepFreq, sportType:'1'}));
const range = (min, max, count=2) => ({min,max,count});

test('whole-run stride prefers metres and actual steps, with a marked estimate when only cadence is available', () => {
  const actual = f.gaitAverage({totalDis:'2004.5', distanceKm:2, totalSteps:'2000', totalTime:600, avgStepFreq:190});
  assert.equal(actual.stride.toFixed(3), '100.225');
  assert.equal(actual.estimated, false);
  assert.equal(actual.cadence, 190);
  const inferred = f.gaitAverage({total_distance:2, total_time:600, avg_step_freq:'160'});
  assert.equal(inferred.stride, 125);
  assert.equal(inferred.estimated, true);
  assert.equal(f.gaitAverage({steps:1800, runTime:600}).cadence, 180);
  assert.equal(f.gaitAverage({totalTime:0, avgStepFreq:160, totalDis:2000}).stride, null);
});

test('pace, sport, source record and duplicate filters precede the whole-run quartiles', () => {
  const rows = runs();
  rows.push({...rows[0], rrid:'1'}, {...rows[1], rrid:6, sportType:4},
    {...rows[2], rrid:7, totalTime:691}, {...rows[3], rrid:8, totalTime:509},
    {...rows[4], rrid:9}, {rrid:10, totalTime:600, totalDis:2000, avgStepFreq:0});
  const ref = f.gaitReference(rows,300,1,'9');
  assert.deepEqual(structuredClone(ref.cadence), {kind:'averages', count:5, min:150, max:170});
  assert.equal(ref.stride.min, 20000/170);
  assert.equal(ref.stride.max, 20000/150);
  assert.equal(f.gaitReference(rows,300,4).cadence, null);
  assert.equal(f.gaitReference(runs(),300,1,5).stride, null);
  assert.match(f.gaitPreviewHtml(rows,300,1,'9'),/平均步频参考.*150～170 步\/分.*中间 50%/);
  assert.equal(f.gaitPreviewHtml([],300,1), '');
});

test('per-run median extremes require at least two samples each and are isolated by list and metric', () => {
  const rows = runs();
  for (const [i,row] of rows.entries()) {
    f.rememberGaitDetail(row, {}, {
      cadence:[range(100,160),range(120,180),range(130,200),range(1,500,900),null][i],
      stride:[range(80,105),range(90,120),range(110,110,1),null,null][i]
    });
  }
  const ref = f.gaitReference(rows,300,1);
  assert.deepEqual(structuredClone(ref.cadence), {kind:'segments', count:4, min:110, max:190});
  assert.equal(ref.stride.kind, 'averages');
  f.rememberGaitDetail(rows[2], {}, {cadence:range(130,200),stride:range(95,130)});
  assert.deepEqual(structuredClone(f.gaitReference(rows,300,1).stride), {kind:'segments',count:3,min:90,max:120});
  assert.equal(f.gaitReference(rows,300,1,'3').stride, null);
  assert.equal(f.gaitReference(runs(),300,1).cadence.kind, 'averages');
  const html = f.gaitPreviewHtml(rows,300,1);
  assert.match(html, /10 秒步频范围.*110～190 步\/分.*整公里步长范围.*90～120 厘米\/步/);
  assert.doesNotMatch(html, /中间 50%|NaN|Infinity/);
});

test('simulation ranges use the returned units, collapse equal values and tolerate missing data', () => {
  const gait = {
    cadenceSpm:range(84,84), stepLengthCm:range(65,65.01), speedMps:range(0.91,0.91)
  };
  const html = render({gait,steps:840}, 1000);
  assert.match(html, /本次模拟步数.*840 步（目标 1000 步）/);
  assert.match(html, /模拟步频范围.*84 步\/分.*模拟步长范围.*65 厘米\/步.*模拟速度范围.*0\.91 米\/秒/);
  assert.doesNotMatch(html, /～/);
  assert.doesNotMatch(render({steps:840}, 840), /目标|范围/);
  assert.doesNotMatch(render({gait:{cadenceSpm:range(NaN,180), speedMps:range(4,1)}}), /范围|NaN/);
});

test('only responses without a gait object use legacy averages', () => {
  const run = {steps:1000, actualLength:1100};
  assert.match(render(run), /平均步长.*110\.0 厘米\/步/);
  for (const distanceM of [1099, 1101]) {
    const html = render({...run, gait:{distanceM}});
    assert.doesNotMatch(html, /模拟里程|速度受限|平均步长/);
  }
  assert.match(render({...run,gait:{distanceM:1101.01}}), /模拟里程.*1101\.01 m/);
});

test('continuous gait averages override rounded steps and geometry without repeating constant ranges', () => {
  const gait = {
    distanceM:30, avgCadenceSpm:153.6, avgStepLengthCm:117.1875, avgSpeedMps:3,
    cadenceSpm:range(153.58,153.62), stepLengthCm:range(117.17,117.21), speedMps:range(3,3)
  };
  const html = render({gait, actualLength:30.5, avgCadence:156, steps:26});
  assert.match(html, /模拟平均步频.*153\.6 步\/分.*模拟平均步长.*117\.2 厘米\/步.*模拟平均速度.*3\.00 米\/秒/);
  assert.doesNotMatch(html, /范围|156\.0|115\.4|117\.3|模拟里程/);
});

test('online and local previews show this simulation separately from optional history', async () => {
  const inputs = {}, requests = [], recordRows = [];
  const $ = id => inputs[id] ??= {value:'', addEventListener(){}, insertAdjacentHTML(_,html){this.innerHTML+=html;}};
  $('rDist').value = '2';
  $('rDur').value = '10';
  $('rSteps').value = '1800';
  const features = ['session/fields','session/preview','session/submit','identity/actions'];
  const ctx = {
    $, renderedAccount:'tester', recordRows, online:true, busy(){}, confirm:()=>true, resolveStartAt:async()=>null,
    followingHistory:()=>false, historyMissing:()=>false, historyOwnsMap:()=>false,
    histRoute:{rrid:1}, historyMode:()=>$('rMode').value==='history', activeHistoryPath:()=>[],
    beginRouteRequest:()=>1, routeRevision:1, submitMode:()=>'free', routeCustomPath:()=>[],
    locBody:()=>({}), historyAreaBody:()=>({}), endBody:()=>({}), loadAccounts(){},
    drawPreview(){}, historyPointSummary(){},
    async api(url, options) {
      requests.push([url,JSON.parse(options.body)]);
      return {
        online:ctx.online, actualLength:2000, steps:1800, avgCadence:180, stepAutocorr:0.01,
        gait:{distanceM:1980, avgCadenceSpm:179.98, avgStepLengthCm:110.01, avgSpeedMps:3.3,
          cadenceSpm:range(179.13,180), stepLengthCm:range(105.3,122.5), speedMps:range(3.154,3.67)}
      };
    }
  };
  runInNewContext([source,...features.map(file => read('features/'+file))].join('\n;\n'),ctx);
  ctx.loadRecords = () => {};
  async function exercise() {
    await $('planBtn').onclick();
    const html = $('planOut').innerHTML;
    await $('accBatch').onclick();
    return html;
  }
  const online = await exercise();
  assert.match(online, /实际里程.*2000 m[\s\S]*模拟里程.*1980 m[\s\S]*速度受限[\s\S]*平均步长.*110\.0 厘米\/步/);
  assert.match(online, /本次模拟步数.*1800 步.*步频范围.*179\.1～180 步\/分.*步长范围.*105\.3～122\.5 厘米\/步.*速度范围.*3\.15～3\.67 米\/秒/);
  assert.match(online, /步数自相关.*0\.010/);
  assert.doesNotMatch(online, /历史参考|历史记录不足|偏低|正常/);
  const emptyHistory = requests.splice(0);
  recordRows.push(...runs());
  ctx.online = false;
  const local = await exercise();
  assert.match(local, /本地合成[\s\S]*步频范围.*179\.1～180 步\/分/);
  assert.match(local, /平均步长.*110\.0 厘米\/步.*平均速度.*3\.30 米\/秒[\s\S]*<details><summary>历史参考<\/summary>.*150～170 步\/分.*<\/details>/);
  assert.deepEqual(requests, emptyHistory);
  assert.equal(requests[0][1].steps, 1800);
  assert.deepEqual(requests.map(([url])=>url), ['/api/plan','/api/batch']);
  assert.equal($('rSteps').value, '1800');
  $('rSteps').value = '1.8e3';
  await $('planBtn').onclick();
  assert.equal(requests.at(-1)[1].steps, 1800);
  assert.doesNotMatch($('planOut').innerHTML, /目标 1 步/);
  for (const value of ['123.4','2147483648']) {
    $('rSteps').value = value;
    await $('planBtn').onclick();
    assert.match($('planOut').innerHTML, /有效的正整数/);
  }
  assert.equal(requests.length, 3);
  $('rSteps').value = '';
  $('rMode').value = 'history';
  await $('planBtn').onclick();
  assert.equal(requests.at(-1)[1].steps, 0);
  assert.match($('planOut').innerHTML, /当前只显示选中的历史路线/);
  assert.doesNotMatch($('planOut').innerHTML, /模拟步数|速度范围|历史参考/);
  recordRows.push({...recordRows[0],rrid:6});
  await $('planBtn').onclick();
  assert.match($('planOut').innerHTML, /历史路线.*历史参考/);
  assert.doesNotMatch($('planOut').innerHTML, /模拟步数|速度范围/);
});
