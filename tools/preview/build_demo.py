"""Create one portable, data-only demo from the compiled UI. No HTTP server needed."""
from pathlib import Path
import base64
import html
import hashlib
import json
import re
import subprocess
from dev_fixture import ROOT, X, Y, RECORDS, api

HERE=Path(__file__).resolve().parent
OUT=HERE.parents[1] / 'dist' / 'windlane-demo.html'
OUT.parent.mkdir(exist_ok=True)
LEAFLET=ROOT/'vendor/leaflet'

def js(obj): return json.dumps(obj,ensure_ascii=False,separators=(',',':')).replace('<','\\u003c')
def b64(b): return base64.b64encode(b).decode('ascii')
def image(f): return 'data:image/png;base64,'+b64(f.read_bytes())
def sha(s): return "'sha256-"+b64(hashlib.sha256(s.encode('utf-8')).digest())+"'"
def once(old,new,txt):
    assert txt.count(old)==1, old[:120]
    return txt.replace(old,new)
def sub(pattern,new,txt):
    out,n = re.subn(pattern,lambda _:new,txt,flags=re.S)
    assert n==1, (n,pattern)
    return out

def snapshots():
    routes=['me','accounts','records','fences','points','semester','blockers','starttimes','netcheck','device','egress-ip','health']
    routes.extend('record/'+str(rec['rrid']) for rec in RECORDS)
    return {('/api/'+r):api('/api/'+r,{},'dashboard','GET') for r in routes}

def boilerplate():
    stub="""'use strict';
const snapshots=__SNAPSHOTS__;
const $=id=>document.getElementById(id);
const busy=(btn,on)=>{if(btn){btn.classList.toggle('busy',on);btn.disabled=on;}};
const tok=n=>getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const previewNotice='只读预览使用虚构数据，不登录、不提交，也不保存修改。';
const fetch=async (url,opts={})=>{
  const [path,qs]=String(url).split('?');
  if ((opts.method || 'GET')!=='GET' || !Object.hasOwn(snapshots,path)) throw Error(previewNotice);
  const data=JSON.parse(JSON.stringify(snapshots[path]));
  if (path==='/api/points'){
    const id=Number(new URLSearchParams(qs).get('areaId'));
    data.fence=snapshots['/api/fences'].fences.find(f=>f.id===id)||data.fence;
    data.points.forEach(p=>{p.insideFence=pointInPoly(data.fence.ringGcj,p.gcjLat,p.gcjLng);});
  }
  if (path==='/api/device'){
    const q=new URLSearchParams(qs);
    data.results=data.results.filter(r=>(!q.get('brand')||r.brand===q.get('brand'))&&
      [r.model,r.brand,r.name].join(' ').toLowerCase().includes((q.get('q')||'').toLowerCase()));
  }
  return {ok:true,status:200,json:async()=>({ok:true,data})};
};
const api=async(url,opt)=>(await (await fetch(url,opt)).json()).data;
const baseMapArt=__ILLUSTRATION__;
const nightArt=baseMapArt.replaceAll('#ecedef','#d4e5dd').replaceAll('#f3f4f3','#e2ecde')
  .replaceAll('#c6e8c8','#94cfac').replaceAll('#aadaef','#85c5e1').replaceAll('#c5e6cd','#a2d0a9')
  .replaceAll('#deebdf','#c7dbd1').replaceAll('#afdaed','#93cfdf');
const tileArtwork=L.TileLayer.extend({
   getTileUrl(coords) {
     const k=2**(16-coords.z), s=256*k, x=coords.x*s-__MX__, y=coords.y*s-__MY__;
     const scene=this._url==='label'?'':coords.z<12?'<rect x="-1e9" y="-1e9" width="2e9" height="2e9" fill="#deebdf"/>':
       this._url==='road'?baseMapArt:nightArt;
     const svg='<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="'+[x,y,s,s].join(' ')+'">'+scene+'</svg>';
     return 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);
   }
});
function tilePreview(name,options){ return new tileArtwork(name,options); }
L.Control.Attribution.mergeOptions({prefix:false});
L.Icon.Default.mergeOptions(__MARKERS__);
L.Icon.Default.prototype._getIconUrl=L.Icon.prototype._getIconUrl;
const previewRoutes=new Map();
const fakeDefaults=Object.freeze({getItem(k){return previewRoutes.get(k)},setItem(k,v){previewRoutes.set(k,v)}});
const disabledReason='仅供预览，不会联网、提交或保存。';
""".replace('__SNAPSHOTS__',js(snapshots())).replace('__ILLUSTRATION__',js((HERE/'fixture_map.svgpart').read_text())).replace('__MX__',str(X)).replace('__MY__',str(Y))
    return stub.replace('__MARKERS__',js({k:image(LEAFLET/'images'/v) for k,v in {'iconUrl':'marker-icon.png','iconRetinaUrl':'marker-icon-2x.png','shadowUrl':'marker-shadow.png'}.items()}))

def preview_bundle():
    app=(ROOT/'js/bundle.js').read_text()
    sections = re.split(r'^// ((?:features|lib)/[\w/-]+)\n',app,flags=re.M)
    code = dict(zip(sections[1::2],sections[2::2]))
    code['lib/client']=boilerplate()
    session=code['features/identity/session']
    code['features/identity/session']=session[session.index('function enter(me)'):session.index("$('logout').onclick")]+"""
$('reload').onclick=loadRecords;
"""
    code['features/identity/actions']=''
    code['features/identity/accounts']=code['features/identity/accounts'].split("  list.querySelectorAll('button[data-act]')")[0]+"""
  list.querySelectorAll('button').forEach(b=>{ b.disabled=true; b.title=disabledReason; });
}
"""
    code['features/identity/boot']="""
$('buildTag').textContent='Windlane · 离线预览';
$('egMsg').textContent='网络和设备仅作展示，修改不会保存。';
document.addEventListener('submit',event=>event.preventDefault());
document.addEventListener('click',event=>{
  const link=event.target.closest('a[href]');
  if(link&&!link.getAttribute('href').startsWith('#')) event.preventDefault();
},true);
enter(snapshots['/api/me']);
loadAccounts();
"""
    code['features/session/submit']="""
function setOut(text,err=false){
  const result=$('planOut');
  result.replaceChildren();
  if(text){
    const node=document.createElement('div');
    node.className=err?'msg err':'msg';
    node.textContent=text;
    result.appendChild(node);
  }
}
"""
    code['features/session/preview']="""
$('planBtn').onclick=()=>{
  const mode=$('rMode').value;
  if (mode==='history'&&historyMissing()) return setOut('先从跑步记录里选择一条路线。',true);
  let pts;
  if(mode==='history') pts=activeHistoryPath();
  else if(mode==='draw') pts=useDrawing();
  else pts=snapshots[mode==='stadium'?'/api/record/710079':'/api/record/710078'].track.map(p=>[p.gLat,p.gLng]);
  if(!pts?.length) return;
  if (historyAreaBody().areaId && $('rRunMode').value !== '4') {
    beginRouteRequest();
    const area=historyAreaBody().areaId;
    const fence=snapshots['/api/fences'].fences.find(f=>f.id===area);
    const points=snapshots['/api/points'].points.map(p=>({...p,insideFence:fence ? pointInPoly(fence.ringGcj,p.gcjLat,p.gcjLng) : null}));
    const report=pointAreaReport(points,fence,true);
    drawPreview(report.blocked ? null : pts,fence,points);
    historyPointSummary(points,fence,report);
    if (report.blocked) {
      setOut('离线示例 · '+report.summary,true);
      revealMap();
      return;
    }
  } else drawPreview(pts,null,[]);
  if (!followingHistory()) fitRegion(L.latLngBounds(pts),24);
  setOut('仅展示示例轨迹。完整规划请使用本地应用。');
  revealMap();
};
"""
    code['features/preferences/network']=code['features/preferences/network'].split('async function egSave')[0]+"""
egLoad();
"""
    code['features/records/library']=code['features/records/library'].replace('localStorage','fakeDefaults')
    code['features/records/library']=code['features/records/library'].replace('已保存 ', '预览内暂存，刷新后清空 · ')
    code['features/records/timeline']=code['features/records/timeline'].replace('await navigator.clipboard.writeText(id);','throw Error(disabledReason);').replace('点击复制 rrid','点击选中示例编号').replace('点击复制编号','点击选中示例编号')
    code['features/records/trace']="async function obsTrack(){return null;}\n"+code['features/records/trace'][code['features/records/trace'].index('function findTrack('):]
    workspace=code['features/workspace']
    workspace=sub(r"\$\('passwordToggle'\)\.onclick\s*=.*?\n\};",'',workspace)
    workspace=once("'近 '+items.length+' 条跑步记录'","'离线预览 · '+items.length+' 条虚构记录'",workspace)
    code['features/workspace']=workspace
    maps=code['features/geo/map'].replace('L.tileLayer(', 'tilePreview(')
    names=iter(['road','satellite','label'])
    maps,n=re.subn(r"https://[^'\s]+autonavi\.com/appmaptile[^'\s]+",lambda m:next(names),maps)
    assert n==3
    code['features/geo/map']=maps.replace('© 高德地图','虚构校园示意图').replace("'高德路网'","'示意路网'").replace("'高德卫星'","'示意绿地'")
    src='(() => {\n'+'\n;\n'.join(code.values())+'\n})();'
    for banned in ['window.fetch','navigator.clipboard','sessionStorage.','localStorage.','/api/login','/api/run','/api/logout','/api/batch','autonavi.com','document.cookie','location.replace']:
        assert banned not in src,banned
    return src

def make_demo():
    doc=(ROOT/'index.html').read_text()
    # Remove URL token handling, the login form and all credential inputs entirely.
    doc=sub(r'<script>.*?</script>','',doc)
    doc=sub(r'<main id="entry".*?</main>','<div id="entry" hidden><div id="login"></div></div>',doc)
    doc=sub(r'<h3>添加账号</h3>.*?<div id="accMsg".*?</div>','<p class="hint">这里的账号均为虚构示例。离线预览不支持登录、删除或提交。</p>',doc)
    doc=sub(r'<div class="action-row">\s*<button class="ghost" id="accLoginAll".*?</div>','',doc)
    doc=sub(r'<title>.*?</title>','<title>逐风 Windlane · 离线交互预览</title>',doc)
    doc=doc.replace('确认后会向服务端提交真实记录','只读示例，不会提交任何记录').replace('真实提交</button>','提交已禁用</button>').replace('生成轨迹</button>','预览示例</button>')
    doc=doc.replace('http://host:port（留空直连）','离线预览不设置代理')
    doc=doc.replace('近期跑步</strong>','离线预览 · 虚构记录</strong>')
    for ident in ['runBtn','devApply','devClear','egInput','egSave','egProbe','netcheckBtn','blockSave']:
        pattern=r'<(?:button|input)\b[^>]*\bid="'+ident+r'"[^>]*>'
        item=re.search(pattern,doc)
        assert item,ident
        tag=re.sub(' title="[^"]*"','',item.group())
        doc=once(item.group(),tag[:-1]+' disabled title="离线预览不执行该操作">',doc)
    licensing=('<details class="demo-license"><summary>关于预览与许可</summary><p>示例人物、校区、路线和数据均为虚构。所有改动仅在本次预览内有效，刷新后重置。</p>'
        '<p>逐风工作台基于 IRmsk 的 pace-forge 0.1.14 网页界面重新设计。本文件只含界面与本地示例数据，不包含 Rust 后端。</p>'
        '<pre>'+html.escape((ROOT.parent.parent/'LICENSE').read_text())+'</pre><h3>Leaflet 1.9.4</h3><pre>'+html.escape((LEAFLET/'LICENSE').read_text())+'</pre></details>')
    doc=once('<footer class="build-info">',licensing+'<footer class="build-info">',doc)
    style=(LEAFLET/'leaflet.css').read_text()
    style=re.sub(r'url\(images/([a-z0-9.-]+)\)',lambda m:'url("'+image(LEAFLET/'images'/m[1])+'")',style)
    doc=once('<link rel="stylesheet" href="/vendor/leaflet/leaflet.css">','<style>'+style+'</style>',doc)
    style=(ROOT/'assets/console.css').read_text()+"""
.demo-license{font-size:12px;line-height:1.7;color:var(--muted);margin:16px 0;}
.demo-license summary{cursor:pointer;font-weight:600;color:var(--ink)}
.demo-license pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:11px}
#runBtn:disabled{background:var(--line);color:var(--muted);border-color:transparent;opacity:1;box-shadow:none}
"""
    doc=once('<link rel="stylesheet" href="/assets/console.css">','<style>'+style+'</style>',doc)
    doc=once('src="/assets/sunrise.png"','src="'+image(ROOT/'assets/sunrise.png')+'"',doc)
    libraries=(LEAFLET/'leaflet.js').read_text().split('//# sourceMappingURL=')[0]
    app=preview_bundle()
    scripts=[]
    for path,source in [('/vendor/leaflet/leaflet.js',libraries),('/js/bundle.js',app)]:
        source=source.replace('</script','<\\/script')
        subprocess.run(['node','--check','-'],input=source,text=True,check=True)
        scripts.append(sha(source))
        doc=once(f'<script src="{path}"></script>','<script>'+source+'</script>',doc)
    csp="default-src 'none'; base-uri 'none'; object-src 'none'; form-action 'none'; connect-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src "+' '.join(scripts)
    doc=once('<meta charset="utf-8">','<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="'+csp+'">',doc)
    assert not re.search(r'<(?:form|input[^>]+type="(?:password|tel)"|script src=|img src="/|link[^>]+href="/)',doc)
    assert len(re.findall(r'<script>',doc))==2
    OUT.write_text(doc)
    print(OUT,OUT.stat().st_size,'bytes')

if __name__=='__main__':make_demo()
