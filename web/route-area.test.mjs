import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

const source = file => readFileSync(new URL('../src/web/frontend/features/'+file+'.js',import.meta.url),'utf8');
const {rankHistoryVenues,pointInPoly,metersBetween} = runInNewContext(
  ['geo/drawing','records/trace','geo/route-shape'].map(source).join('\n;\n') +
    '\n;({rankHistoryVenues,pointInPoly,metersBetween})', {document:{addEventListener(){}}});

const degrees = 180 / (Math.PI*6371000);
const xy = (x,y) => [32+y*degrees,118+x*degrees/Math.cos(32*Math.PI/180)];
const rect = (id,name,w,h) => ({id,name,ringGcj:[xy(-w,-h),xy(w,-h),xy(w,h),xy(-w,h)]});
const campus = rect(10,'大校区',800,600);
const field = rect(22,'小场地',90,45);
const near = (actual,expected) => assert.ok(Math.abs(actual-expected)<1e-6,actual+' ≠ '+expected);

test('small venue outranks the campus for a short entrance outside, regardless of sample density', () => {
  const path = [xy(-110,20),xy(-109,20),xy(-109,20),xy(-105,20),xy(-93,20),xy(75,20)];
  const fences = [campus,field];
  const before = JSON.stringify([fences,path]);
  const [small,large] = rankHistoryVenues(fences,path);
  assert.equal(small.id,field.id);
  assert.equal(small.index,1);
  assert.equal(small.name,field.name);
  assert.equal(small.containsStart,false);
  near(small.coverage,165/185);
  near(metersBetween(small.center,xy(0,0)),0);
  near(small.nearMeters,20);
  assert.equal(large.id,campus.id);
  assert.equal(large.containsStart,true);
  near(large.coverage,1);
  near(large.nearMeters,0);
  assert.equal(JSON.stringify([fences,path]),before);
});

test('brief crossing does not outrank a venue that covers the whole route, disjoint and tangent areas are omitted', () => {
  const path = [xy(-400,0),xy(400,0)];
  const [large,small] = rankHistoryVenues([field,campus],path);
  assert.equal(large.id,campus.id);
  near(small.coverage,180/800);
  for (const outside of [[xy(95,0),xy(100,0)],[xy(-200,45),xy(200,45)],[xy(-100,50),xy(-90,45)]]) {
    assert.equal(rankHistoryVenues([field],outside).length,0);
  }
});

test('concave venue measures both crossings and rejects a centroid in the notch', () => {
  const ringGcj = [[-100,-100],[100,-100],[100,100],[40,100],[40,-40],[-40,-40],[-40,100],[-100,100],[-100,-100]]
    .map(p=>xy(...p));
  const [match] = rankHistoryVenues([{id:'8',ringGcj}],[xy(-150,0),xy(150,0)]);
  near(match.coverage,.4);
  assert.equal(match.id,8);
  assert.equal(pointInPoly(ringGcj,...match.center),true);
  near(match.nearMeters,0);
  near(match.center[0],32);
});

test('a large venue or a remote center stays on the original line', () => {
  for (const f of [campus,rect(12,'场地',90,100)]) {
    const path = [xy(-75,70),xy(-65,70),xy(-10,70),xy(75,70)];
    const [match] = rankHistoryVenues([f],path);
    assert.equal(match.containsStart,true);
    near(metersBetween(match.center,xy(0,70)),0);
    near(match.nearMeters,0);
  }
});

test('invalid rings, broken paths and duplicate venues do not create false matches', () => {
  const a=xy(-110,0), b=xy(110,0);
  for (const path of [null,[],[a],[a,a],[a,null,b],[a,[NaN,12],b]]) {
    assert.equal(rankHistoryVenues([field],path).length,0);
  }
  const bad = [null,{}, {...field,id:0}, {...field,id:NaN}, {id:4,ringGcj:[a,null,b]}, {id:5,ringGcj:[a,a,a]}];
  const matches = rankHistoryVenues([...bad,{...field,id:'22'},field],[xy(-25,0),xy(25,0)]);
  assert.equal(matches.length,1);
  assert.equal(matches[0].index,bad.length);
  assert.equal(matches[0].id,22);
  assert.equal(matches[0].containsStart,true);
  near(matches[0].coverage,1);
});
