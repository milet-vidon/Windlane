import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = file => readFileSync(new URL('./src/features/'+file+'.js', import.meta.url),'utf8');
const files = ['geo/map','geo/drawing','geo/coordinates','records/trace','geo/route-shape','records/route-venue','records/route-focus','session/fields','session/preview'];
const ringGcj = [[30,110],[31,110],[31,111],[30,111]];
const venues = [
  {id:7, name:'另一个地点', ringGcj:ringGcj.map(([a,b])=>[a+5,b])},
  {id:8, name:'校园', ringGcj}, {id:9, name:'场地', ringGcj},
  {id:8, name:'重复', ringGcj}, {id:null, name:'无编号', ringGcj}, {id:12, ring:ringGcj}
];

function setup(fences=venues) {
  const inputs={}, calls=[], drawn=[], changes=[], messages=[];
  const $ = key => inputs[key] ??= {id:key,value:'',classList:{toggle(){},add(){},contains(){return false;}}, dispatchEvent(){},addEventListener(){}};
  $('rMode').value='history';
  $('histFollow').checked=true;
  $('rDist').value='1.2';
  $('rDur').value='12';
  $('rSteps').value='';
  $('fenceSel').disabled=true;
  const active = runInNewContext(files.map(source).join('\n;\n') + `
    drawHistoryPath = () => {};
    historySelection = {source:histRoute, path:histRoute.pts};
    syncHistoryLocation();
    ({historyAreaBody, activeHistoryPath, fetchFencesAndPoints, historyPointSummary, changeHistoryPoint, clearLoc})
  `, {
    $, renderedAccount:'tester', document:{addEventListener(type,handler){if (type==='change') changes.push(handler);}},
    window:{__fences:fences}, URLSearchParams, Event, matchMedia:()=>({matches:false}),
    histRoute:{pts:[[30.2,110.2],[30.2,110.3]]}, histLayer:null,
    previewLayer:null, trackLayer:null, lastFence:null, lastCheckpoints:[], map:null, layer:null,
    clearTimeout, syncVenues(){}, renderHistInfo(){}, stopReplay(){}, stopOtherMapModes(){},
    setOut(text){messages.push(text);}, esc:String, busy(btn,state){btn.disabled=state;}, readDur:()=>12, altBody:()=>({}),
    historyMissing:()=>false, resolveStartAt:async()=>null, submitMode:()=>'history', routeCustomPath:()=>[],
    api:(url,options)=>new Promise(resolve=>calls.push({url,options,resolve})),
    drawPreview:(coords,fence,points)=>drawn.push(points)
  });
  function selectVenue(index) {
    $('rMode').value='free';
    const target=$('fenceSel');
    target.disabled=false;
    target.value=String(index);
    changes.forEach(handler=>handler({target}));
  }
  return { $, calls, drawn, selectVenue, messages, ...active };
}

test('overlapping venues use the first matching ID, preserve route and send the selected ID', async () => {
  const f=setup(), {$,calls}=f;
  assert.equal(f.historyAreaBody().areaId,8);
  assert.equal(($('histArea').innerHTML.match(/<option/g)||[]).length,2);
  const pts=f.activeHistoryPath();
  const pending=f.fetchFencesAndPoints();
  assert.equal(new URLSearchParams(calls[0].url.split('?')[1]).get('areaId'),'8');
  $('histArea').value='9';
  $('histArea').onchange();
  calls[0].resolve({points:[{gcjLat:30.2,gcjLng:110.21}]});
  await pending;
  assert.equal(f.historyAreaBody().areaId,9);
  assert.equal(f.activeHistoryPath(),pts);
  assert.equal($('llLat').value,'30.200000');
  assert.equal($('llLng').value,'110.250000');
  assert.equal(f.drawn.length,0);
  const preview=$('planBtn').onclick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(JSON.parse(calls[1].options.body).areaId,9);
  const query=f.fetchFencesAndPoints();
  calls[2].resolve({points:[]});
  calls[1].resolve({online:true,checkpoints:[{gcjLat:30.2,gcjLng:110.21}]});
  await Promise.all([preview,query]);
  assert.equal(f.drawn.length,1);
  assert.equal(f.drawn[0].length,0);
  assert.equal($('histPointDetails').hidden,true);
  $('histFollow').checked=false;
  assert.equal(f.historyAreaBody().areaId,undefined);
});

test('missing or non-containing fences do not supply an ID', () => {
  for (const fences of [[], [venues[0]], [venues[4]], [venues[5]]]) {
    const f=setup(fences);
    assert.equal(f.historyAreaBody().areaId,undefined);
    assert.equal(f.$('histArea').disabled,true);
  }
});

test('outside a venue, far from a path and unknown membership are independent', () => {
  const { $, historyPointSummary }=setup();
  historyPointSummary([
    {name:'近点',gcjLat:30.2,gcjLng:110.22,insideFence:false,isFixed:1},
    {name:'远点',gcjLat:30.24,gcjLng:110.22,insideFence:true,isFixed:0},
    {name:'待确认',gcjLat:30.2,gcjLng:110.26,insideFence:null}
  ], {id:9,name:'场地'});
  assert.match($('histPoints').textContent,/所选区域「校园」.*场内 1\/3.*场外 1 个.*归属未知 1 个.*不一致.*超过 50 米 1 个/);
  assert.match($('histPointList').innerHTML,/class="outside".*近点.*必经.*场外.*距路线 0 米.*远点.*普通.*场内.*待确认.*归属未知/);
  historyPointSummary([],null);
  assert.equal($('histPointList').innerHTML,'');
  assert.equal($('histPointDetails').hidden,true);
});

test('manual venue uses the official ID in query and plan, invalidates old responses and can be cleared', async () => {
  const f=setup(venues.map(v=>({...v,ring:v.ringGcj})));
  f.selectVenue('');
  assert.equal(f.historyAreaBody().areaId,undefined);
  f.selectVenue(0);
  assert.equal(f.historyAreaBody().areaId,7);
  const stale=f.fetchFencesAndPoints();
  assert.equal(new URL(f.calls[0].url,'http://localhost').searchParams.get('areaId'),'7');
  f.selectVenue(2);
  assert.equal(f.$('llFetch').disabled,false);
  f.calls[0].resolve({points:[{insideFence:false}]});
  await stale;
  assert.equal(f.drawn.length,0);
  const plan=f.$('planBtn').onclick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(JSON.parse(f.calls[1].options.body).areaId,9);
  f.selectVenue(1);
  f.calls[1].resolve({ok:false,checkpoints:[{insideFence:false}]});
  await plan;
  assert.equal(f.drawn.length,0);
  const current=f.fetchFencesAndPoints();
  f.calls[2].resolve({fence:venues[1],points:[{insideFence:false,isFixed:1}]});
  await current;
  assert.match(f.messages.at(-1),/所选区域「校园」.*场内 0\/1.*停止规划/);
  f.clearLoc();
  assert.equal(f.historyAreaBody().areaId,undefined);
  f.selectVenue(4);
  assert.equal(f.historyAreaBody().areaId,undefined);
});

test('a projected start outside the selected venue cannot silently switch to the larger one', () => {
  const small={id:9,name:'小场地',ringGcj:[[30,110],[31,110],[31,110.25],[30,110.25]]};
  const f=setup([venues[1],small]);
  f.$('histArea').value='9';
  f.$('histArea').onchange();
  assert.match(f.$('histAreaHint').textContent,/终点在所选区域外/);
  assert.equal(f.changeHistoryPoint('start',[30.2,110.21]),true);
  const before=f.activeHistoryPath();
  assert.equal(f.changeHistoryPoint('start',[30.2,110.27]),false);
  assert.equal(f.historyAreaBody().areaId,9);
  assert.equal(f.activeHistoryPath(),before);
  assert.equal(f.$('llLng').value,'110.230000');
  assert.match(f.$('histMapStatus').textContent,/不在「小场地」内.*保留当前起点/);
});

test('query and stopped preview show all assigned points including the fixed one outside the selected area', async () => {
  const f=setup(), {$,calls}=f;
  const points=[
    {index:1,name:'北门',gcjLat:30.2,gcjLng:110.22,insideFence:false,isFixed:1},
    {index:2,name:'南门',gcjLat:30.2,gcjLng:110.27,insideFence:true,isFixed:0}
  ];
  const query=f.fetchFencesAndPoints();
  calls[0].resolve({fence:venues[1],points});
  await query;
  assert.match($('histPoints').textContent,/场内 1\/2.*必经 1 个.*普通 1 个.*将停止规划/);
  assert.match($('histPointList').innerHTML,/北门.*必经.*场外.*南门.*普通.*场内/);
  const plan=$('planBtn').onclick();
  await new Promise(resolve=>setImmediate(resolve));
  calls[1].resolve({ok:false,error:'场外点，停止规划',fence:venues[1],checkpoints:points});
  await plan;
  assert.equal(f.drawn[1],points);
  assert.match($('histPoints').textContent,/场内 1\/2.*已停止规划.*仅供核对/);
  assert.equal(f.messages.at(-1),'场外点，停止规划');
});

test('query and preview keep identical manual coordinates and CRS before conversion', async () => {
  const f=setup(venues.map(v=>({...v,ring:v.ringGcj})));
  f.selectVenue(1);
  f.$('llCoord').value='bd09';
  f.$('llLat').value='30.22222201';
  f.$('llLng').value='110.23333307';
  const query=f.fetchFencesAndPoints();
  const params=new URL(f.calls[0].url,'http://localhost').searchParams;
  f.calls[0].resolve({points:[],fence:venues[1]});
  await query;
  const preview=f.$('planBtn').onclick();
  await new Promise(resolve=>setImmediate(resolve));
  const body=JSON.parse(f.calls[1].options.body);
  for(const key of ['lat','lng','coord','areaId','distance']) {
    assert.equal(params.get(key), String(body[key]));
  }
  f.calls[1].resolve({ok:false,error:'示例'});
  await preview;
});

test('a late point query cannot remove the newer preview in free mode',async()=>{
  const f=setup(venues.map(v=>({...v,ring:v.ringGcj})));
  f.selectVenue(1);
  const query=f.fetchFencesAndPoints();
  const plan=f.$('planBtn').onclick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.$('llFetch').disabled,false);
  f.calls[1].resolve({ok:false,error:'重新规划',fence:venues[1],checkpoints:[]});
  await plan;
  f.calls[0].resolve({fence:venues[1],points:[{gcjLat:30.2,gcjLng:110.21}]});
  await query;
  assert.deepEqual(f.drawn,[[]]);
});
