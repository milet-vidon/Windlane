import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';

const read = file => readFileSync(new URL('./src/' + file + '.js', import.meta.url), 'utf8');
const code = ['lib/format','features/records/gait','features/session/fields',
  'features/session/preview','features/session/submit'].map(read).join('\n;\n');
const planned = {
  online:true, blocked:false, previewId:'preview-1', actualLength:2007, steps:1835,
  startTimeMs:1788062400000, stopTimeMs:1788063121000, pointCount:3,
  coords:[[31,119],[31.01,119.01],[31.02,119]], issueSummary:'通过',note:'预览'
};
function fixture() {
  const fields = {}, calls = [], confirms = [], paths = [];
  function $(id) {
    if (!fields[id]) {
      const handlers = {};
      fields[id] = {
        value:'', checked:false, disabled:false, innerHTML:'',
        addEventListener(type, fn) { (handlers[type] ??= []).push(fn); },
        dispatch(type) { for (const fn of handlers[type] || []) fn(); }
      };
    }
    return fields[id];
  }
  $('rDist').value='2';
  $('rDur').value='12';
  $('rMode').value='draw';
  $('rRunMode').value='4';
  $('runBtn').disabled=true;
  const ctx = {
    $, renderedAccount:'first', routeRevision:1, recordRows:[], strokes:[],
    followingHistory:()=>false,historyMode:()=>false,historyOwnsMap:()=>false,historyMissing:()=>false,
    beginRouteRequest:()=>ctx.routeRevision, busy(btn,state){btn.disabled=state;},
    locBody:()=>({}),historyAreaBody:()=>({}),endBody:()=>({}),submitMode:()=>$('rMode').value,
    routeCustomPath:()=>[[31,119],[31.01,119.01]], resolveStartAt:async()=>null,
    drawPreview(coords){paths.push(coords);},historyPointSummary(){},loadRecords(){},
    confirm(text){confirms.push(text); return ctx.accept;}, accept:true,
    plan:()=>planned, submit:()=>({submitted:true,steps:planned.steps,distance:planned.actualLength}),
    async api(path, {body}) {
      calls.push([path,JSON.parse(body)]);
      if (path === '/api/plan') return ctx.plan();
      if (path === '/api/run') return ctx.submit();
      throw new Error('unexpected request ' + path);
    }
  };
  runInNewContext(code,ctx);
  return {ctx,$,calls,confirms,paths,plan:()=>$('planBtn').onclick(),run:()=>$('runBtn').onclick()};
}

test('confirmation and single-use submission use the full online preview, including rounded automatic duration', async()=>{
  const {ctx,$,calls,confirms,paths,plan,run}=fixture();
  $('rAutoDur').checked=true;
  $('rAltMin').value='42';
  $('rAltMax').value='58';
  $('rSteps').value='2000';
  ctx.autoDur=()=>721/60;
  ctx.resolveStartAt=async()=>{
    assert.equal($('rDur').value,'12.02');
    return {startMs:1788062399000};
  };
  await plan();
  assert.deepEqual(paths,[planned.coords]);
  assert.equal($('runBtn').disabled,false);
  assert.equal(calls[0][1].duration,721/60);
  assert.equal(calls[0][1].steps,2000);
  assert.equal(calls[0][1].altMin,42);
  assert.equal(calls[0][1].altMax,58);
  assert.equal(calls[0][1].customPath.length,2);
  ctx.readDur=ctx.routeCustomPath=ctx.resolveStartAt=()=>{throw new Error('unexpected replanning')};
  ctx.accept=false;
  await run();
  assert.equal(calls.length,1);
  assert.equal($('runBtn').disabled,false);
  assert.match(confirms[0],/户外跑[\s\S]*2007 米 · 12′01″ · 1835 步/);
  for (const ms of [planned.startTimeMs,planned.stopTimeMs]) {
    assert.ok(confirms[0].includes(new Date(ms).toLocaleString('zh-CN',{hour12:false})));
  }
  ctx.accept=true;
  await Promise.all([run(),run()]);
  assert.deepEqual(calls.slice(1),[['/api/run',{previewId:planned.previewId}]]);
  assert.equal($('runBtn').disabled,true);
  await run();
  assert.equal(calls.length,2);
});

test('a failed, incomplete, short, blocked or offline replan drops the previous preview',async()=>{
  const {ctx,$,plan,run,confirms,calls}=fixture();
  await run();
  for (const invalid of [
    {online:false},{blocked:true},{ok:false},{actualLength:1999.99},{previewId:' '},
    {coords:planned.coords.slice(0,2)},{stopTimeMs:planned.startTimeMs},{steps:0},
    ()=>{throw new Error('timeout')}
  ]) {
    ctx.plan=()=>planned;
    await plan();
    ctx.plan=typeof invalid==='function'?invalid:()=>({...planned,...invalid});
    await plan();
    assert.equal($('runBtn').disabled,true);
    await run();
  }
  assert.equal(confirms.length,0);
  assert.ok(calls.every(([path])=>path==='/api/plan'));
});

test('editing settings, changing accounts or changing the route requires another preview', async()=>{
  const {ctx,$,plan,run,confirms}=fixture();
  for (const change of [
    ()=>{$('rSteps').value='1234'}, ()=>{$('rNoRoads').checked=true},
    ()=>{$('endLat').value='31.3'}, ()=>{$('rDist').value='1.9'},
    ()=>{ctx.renderedAccount='second'}, ()=>{ctx.routeRevision++},
    ()=>{$('rWeight').dispatch('input')}, ()=>{$('rWhen').dispatch('change')}
  ]) {
    await plan();
    assert.equal($('runBtn').disabled,false);
    change();
    await run();
    assert.equal($('runBtn').disabled,true);
  }
  assert.equal(confirms.length,0);
});

test('changed settings and late responses cannot restore an invalidated preview', async()=>{
  const {ctx,$,calls,paths,plan,run}=fixture();
  let resolve;
  ctx.plan=()=>new Promise(done=>{resolve=done});
  const stale=plan();
  await new Promise(done=>setImmediate(done));
  $('rSteps').dispatch('input');
  assert.equal($('planBtn').disabled,false);
  ctx.plan=()=>({...planned,previewId:'fresh'});
  await plan();
  resolve(planned);
  await stale;
  assert.equal(paths.length,1);
  await run();
  assert.deepEqual(calls.at(-1),['/api/run',{previewId:'fresh'}]);
});

test('a submission failure cannot replay the same preview', async()=>{
  const {ctx,$,calls,plan,run}=fixture();
  ctx.submit=()=>{throw new Error('timeout')};
  await plan();
  await run();
  assert.match($('planOut').innerHTML,/查看跑步记录/);
  assert.equal($('runBtn').disabled,true);
  await run();
  assert.equal(calls.length,2);
});

test('map draws every returned point and labels the exact first and last coordinates',()=>{
  const lines=[], marks=[], groups=[], fits=[];
  const L={
    featureGroup(){
      const bounds={extend(other){this.extra=other;}};
      const group={addTo(){return this;},getBounds:()=>bounds};
      groups.push(group);
      return group;
    },
    polyline(points,style){lines.push({points,style});return {addTo(){}};},
    circleMarker(point){return {bindTooltip(label){marks.push([point,label]);return this;},addTo(){}};}
  };
  const draw=runInNewContext(read('features/geo/layers')+'\ndrawPreview',{
    L,map:{},previewLayer:null,$:()=>({}),tok:String,readLocInputs:()=>null,historyMode:()=>false,
    followingHistory:()=>false,fitRegion(bounds){fits.push(bounds);}
  });
  const coords=Array.from({length:701},(_,i)=>[31+i/1e5,119]);
  draw(coords,null,[]);
  assert.equal(lines[0].points,coords);
  assert.equal(lines[0].style.smoothFactor,0);
  assert.deepEqual(marks,[[coords[0],'预览起点'],[coords.at(-1),'预览终点']]);
  assert.equal(fits[0].extra,groups[1].getBounds());
});
