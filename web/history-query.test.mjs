import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {test} from 'node:test';
import assert from 'node:assert/strict';
const read = path=>readFileSync(new URL('../src/web/frontend/features/'+path+'.js',import.meta.url),'utf8');
const ui = ['geo/map','geo/coordinates','geo/drawing','records/trace','geo/route-shape',
  'records/library','records/route-venue','records/route-focus','session/fields','session/preview'].map(read).join('\n;\n');
const campus={id:1,name:'测试校区',ringGcj:[[31,119],[31.1,119],[31.1,119.1],[31,119.1]]};
const field={id:2,name:'测试场地',ringGcj:[[31.049,119.049],[31.049,119.051],[31.051,119.051],[31.051,119.049]]};
const route=[[31.05,119.0493],[31.05,119.0507],[31.0502,119.0504]];
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function setup(fences) {
  const elements={}, calls=[], rendered=[], timers=new Set(), storage=new Map();
  const $=key=>elements[key]??={value:'',style:{},dataset:{},addEventListener(){},appendChild(){},
    dispatchEvent(e){this['on'+e.type]?.(e)},classList:{toggle(){},contains(){return false},add(){}}};
  const context={
    $, window:{__fences:fences}, document:{addEventListener(){},createElement(){return {}}},
    localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}, Event,URLSearchParams,
    esc:String, setTimeout(fn){timers.add(fn);return fn},clearTimeout(fn){timers.delete(fn)},
    trackLayer:null, lastFence:null, lastCheckpoints:[],
    syncVenues(){},stopOtherMapModes(){},setOut(){},revealMap(){},setDrawMode(){},
    resolveStartAt:async()=>null,busy(btn,state){btn.disabled=state;},
    matchMedia:()=>({matches:false}),drawPreview:(coords,fence,pts)=>rendered.push(pts),
    api:(url,options)=>new Promise(resolve=>calls.push({url,options,resolve}))
  };
  $('rRunMode').value='4'; $('rMode').value='free'; $('rAutoDur').checked=true;
  const app=runInNewContext(ui+`
    initMap=drawHistoryPath=syncHistoryVisibility=()=>{};
    function load(pts) {setHistRoute(cleanHistoryRoute({pts, label:'演示'}));useHistoryRoute();}
    ({load,routeCustomPath,selectHistoryCenter,fitToAccountArea,pointQueryParams,endBody})
  `,context);
  function flush(){const pending=[...timers];timers.clear();pending.forEach(fn=>fn());}
  return {...app,$,flush,calls,rendered,timers};
}

test('entering history defaults to scored mode, waits for venues, queries once with a nearby center',async()=>{
  const f=setup(), {$}=f;
  const loading=f.fitToAccountArea();
  f.load(route);
  assert.equal($('rRunMode').value,'1');
  f.flush();
  assert.deepEqual(f.calls.map(c=>c.url),['/api/fences']);
  f.calls[0].resolve({fences:[campus,field]});
  await loading;
  f.flush();
  assert.equal(f.calls.length,2);
  const {url,options}=f.calls[1];
  assert.equal(options,undefined);
  const q=new URL(url,'http://localhost');
  assert.equal(q.pathname,'/api/points');
  assert.equal(q.searchParams.get('areaId'),'2');
  assert.equal(q.searchParams.get('coord'),'gcj02');
  assert.equal(Number(q.searchParams.get('lng')),119.05);
  assert.equal(q.searchParams.get('distance'),$('rDist').value);
  assert.equal($('planBtn').disabled,true);
  f.calls[1].resolve({points:[{gcjLat:31.05,gcjLng:119.05,isFixed:1,insideFence:true}],fence:field});
  await tick();
  assert.equal($('planBtn').disabled,false);
  assert.match($('histPoints').textContent,/场内 1\/1.*距原线 15 米内 1\/1/);
  assert.deepEqual(Array.from(f.routeCustomPath(),p=>Array.from(p)),route);
});

test('manual center changes the query, keeps the original path and endpoint, and can be reset',async()=>{
  const f=setup([campus,field]);
  f.load(route);
  const original=f.routeCustomPath(), end=f.endBody();
  assert.equal(f.selectHistoryCenter([31.02,119.02]),false);
  assert.equal(f.selectHistoryCenter([31.0501,119.0501]),true);
  assert.equal(f.routeCustomPath(),original);
  assert.deepEqual(f.endBody(),end);
  assert.equal(f.timers.size,1);
  f.flush();
  const old=f.calls[0];
  assert.equal(Number(new URL(old.url,'http://localhost').searchParams.get('lat')),31.0501);
  f.$('histCenterAuto').onclick();
  f.flush();
  f.calls[1].resolve({points:[],fence:field});
  old.resolve({points:[{name:'过期点'}],fence:field});
  await tick();
  assert.equal(f.rendered.length,1);
  assert.equal(f.rendered[0].length,0);
  assert.equal(f.routeCustomPath(),original);
  assert.equal(Number(f.pointQueryParams().get('lat')),31.05);
  assert.equal(f.$('histCenterMode').textContent,'自动匹配');
});

test('loading a saved route and clearing it cancels delayed reads, unrelated venues never get queried',()=>{
  const f=setup([campus,field]);
  f.load(route);
  f.$('histName').value='演示';
  f.$('histNameSave').onclick();
  f.$('rRunMode').value='4';
  f.$('histLoad').onclick();
  assert.equal(f.$('rRunMode').value,'1');
  assert.equal(f.timers.size,1);
  f.$('histClear').onclick();
  f.flush();
  assert.equal(f.calls.length,0);
  f.load([[30,110],[30.01,110]]);
  f.flush();
  assert.equal(f.calls.length,0);
  assert.match(f.$('histAreaHint').textContent,/未找到与轨迹重合的场地/);
});
