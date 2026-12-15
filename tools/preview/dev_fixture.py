"""Four local, non-persistent front-end previews. All names and map data are fictitious."""
import datetime as dt
import json
import math
import re
import signal
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from mimetypes import guess_type

import tomllib
ROOT = Path(__file__).resolve().parents[2] / 'console/dist'
VERSION = tomllib.loads((ROOT.parents[1] / 'Cargo.toml').read_text())['package']['version']
MODES = ['dashboard','picker','login','unlock']
SCHOOL = '云岬大学 · 滨海校区'
ACCOUNTS = [
    dict(id=f'demo-{i}', label=label, username=f'000 0000 000{i}', school=school, enabled=i!=3, loggedIn=i==1, hasPassword=True, current=i==1)
    for i,(label,school) in enumerate([('林小满',SCHOOL),('陈一禾','云岬大学 · 北校区'),('周星野','星港学院 · 南校区')],1)
]
ME = dict(uid='demo-1',id='demo-1',unid='demo-1',name='林小满',username=ACCOUNTS[0]['username'],school=SCHOOL,
          campus_name=SCHOOL,depart='设计学院',loggedIn=True)
EPOCH = dt.datetime(2026,12,14,17,30,tzinfo=dt.timezone(dt.timedelta(hours=8))).timestamp()
RECORDS = [
 dict(rrid=710080-i,totalDistance=m,distanceKm=m/1000,validDistance=m if i!=4 else 0,
      totalTime=s,validTime=s if i!=4 else 0,avgStepFreq=164+2*i,calorie=round(m*.056),
      complete=i!=4,startTime=round(1000*(EPOCH-i*2*86400-i*600-(10*3600 if i%2 else 0))),
      unCompleteReason='距离不足' if i==4 else '')
 for i,(m,s) in enumerate([(3120,1077),(2500,896),(2030,743),(5000,1627),(1000,429),(3050,1004),(3200,1131),(2130,718)])
]
# Project a purely fictional map of an island far from any real campus.
W=256*(1<<16)
X=(133.64+180)*W/360
Y=(1-math.asinh(math.tan(math.radians(23.65)))/math.pi)*W/2
def xy(x,y):
    return [round(math.degrees(math.atan(math.sinh(math.pi*(1-2*(Y+y)/W)))),7),round((X+x)*360/W-180,7)]
PATHS=[
    [(-140,99),(-188,99),(-214,87),(-225,68),(-226,-7),(-175,-7),(-170,-61),(-164,-87),(-151,-104),(-125,-111),(41,-111),(41,-51),(101,-51),(123,-45),(158,-80),(190,-80),(205,-70),(206,37),(192,61),(165,80),(129,91),(89,99),(-48,99),(-48,23),(-123,23),(-123,76),(-131,94)],
    [(-27,98),(-48,98),(-48,23),(-123,23),(-123,-50),(-48,-50),(-48,-108),(40,-108),(40,-51),(99,-51),(99,99),(-20,99)],
    [(-174,-12),(-175,-61),(-160,-95),(-131,-108),(42,-108),(42,21),(-123,21),(-123,96),(-181,96),(-211,85),(-225,65),(-225,-7),(-178,-7)]
]
def path(i=0):
    # The last record is an open path on a different fictional campus.
    if i == len(RECORDS)-1: return [xy(x+3500,y-2300) for x,y in PATHS[1][:9]]
    return [xy(x,y) for x,y in PATHS[i%3]]
def fence(label,dx):
    ring=[xy(x+dx,y) for x,y in [(-248,-137),(-248,131),(240,131),(240,-137)]]
    return dict(name=label,id=dx+1,ringGcj=ring,ring=[[la+.006,lo+.0065] for la,lo in ring])
# The first route begins where the athletics field and campus overlap.
small = [xy(x,y) for x,y in [(-225,-14),(-225,121),(-105,121),(-105,-14)]]
FENCES=[dict(name='滨海田径场', id=10,ringGcj=small,ring=[[a+.006,b+.0065] for a,b in small]),
        fence('滨海校区',0),fence('北校区',70)]
POINTS=[dict(index=i,name=name,isFixed=int(i==1),gcjLat=path()[n][0],gcjLng=path()[n][1]) for i,(name,n) in enumerate([('南门',1),('图书馆',8),('东门',16)],1)]

def api(route,q,mode,method):
    if method!='GET':
        if route=='/api/plan' and method=='POST':
            return dict(coords=path(2),fence=FENCES[0],mode='free',issues=[],issueSummary='演示路线',pointCount=len(path(2)),actualLength=2000,avgCadence=160,bucketCount=0,note='离线示例，无真实请求。')
        raise ValueError('离线预览不执行登录、保存或提交。')
    if route=='/api/health': return dict(version=VERSION,ok=True)
    if route=='/api/me':
        if mode=='dashboard': return ME
        raise ValueError('未登录')
    if route=='/api/accounts':
        items=ACCOUNTS if mode=='dashboard' else [dict(a,loggedIn=False,current=False) for a in ACCOUNTS] if mode=='picker' else []
        return dict(accounts=items,count=len(items),ready=sum(a['loggedIn'] for a in items))
    if route=='/api/records': return dict(records=RECORDS)
    if route.startswith('/api/record/'):
        for i,r in enumerate(RECORDS):
            if str(r['rrid'])==route.rsplit('/',1)[1]: return dict(r,track=[dict(gLat=la,gLng=lo) for la,lo in path(i)])
        raise ValueError('记录不存在')
    if route=='/api/fences': return dict(fences=FENCES)
    if route=='/api/points':
        chosen=next((f for f in FENCES if str(f['id'])==q.get('areaId',[''])[0]), FENCES[0])
        ll=list(zip(*chosen['ringGcj']))
        def inside(p):
            return min(ll[0])<=p['gcjLat']<=max(ll[0]) and min(ll[1])<=p['gcjLng']<=max(ll[1])
        return dict(points=[dict(p,insideFence=inside(p)) for p in POINTS],fence=chosen)
    if route=='/api/blockers': return dict(polys=[])
    if route=='/api/semester':
        return dict(summary=dict(sname='2026–2027 学年第一学期',semesterValidDis=36480,semesterDis=38480,semesterValidCount=16,semesterCount=17,validRatio=.948),
                    goal=dict(targetDis=50000,targetCount=20,goalMethod=1,daysLeft=20))
    if route=='/api/egress-ip': return dict(ip='192.0.2.17',ok=True,source='示例',proxy='')
    if route=='/api/device':
        devs=[dict(brand=b,name=f'{b} {j}',model=f'DEMO-{b[:1]}{j}') for b in ['Aria','Breeze','Comet'] for j in (1,2)]
        query=q.get('q',[''])[0].casefold()
        return dict(cpuModel='arm64-v8a', model=devs[0]['model'], catalogHit=devs[0],abiFallback=False,
                    brands=[dict(name=b,count=2) for b in ['Aria','Breeze','Comet']],
                    platforms=[dict(code='DEMO',name='示例平台',soc='arm64')],
                    results=[it for it in devs if it['brand'] in q.get('brand',[it['brand']]) and query in str(it).casefold()])
    if route=='/api/starttimes':return dict(startMs=int(EPOCH*1000),startText='17:30',stopText='17:49',clamped=False)
    if route=='/api/netcheck':return dict(items=[],version=VERSION,hint='离线预览不发出外部请求。')
    raise ValueError('离线预览不执行该请求。')

def tile(z,x,y):
    scale=2**(16-z)
    px=x*256*scale-X
    py=y*256*scale-Y
    size=256*scale
    if z<12: return b'<svg width="256" height="256" xmlns="http://www.w3.org/2000/svg"><rect width="256" height="256" fill="#deebdf"/></svg>'
    art=Path(__file__).with_name('fixture_map.svgpart')
    body=art.read_text() if art.is_file() else '<rect x="-1200" y="-1200" width="2400" height="2400" fill="#fff0d7"/>'
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="{px:.7f} {py:.7f} {size} {size}">{body}</svg>'.encode()

class Preview(BaseHTTPRequestHandler):
    def log_message(self,*a):pass
    def send(self,status,data,mime):
        self.send_response(status)
        self.send_header('Content-Type',mime)
        self.send_header('Content-Length',str(len(data)))
        self.send_header('Cache-Control','no-store')
        self.send_header('Referrer-Policy','same-origin')
        self.send_header('Content-Security-Policy',"default-src 'self'; img-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; font-src 'self' data:; form-action 'self'; base-uri 'self'")
        self.end_headers()
        if self.command!='HEAD':
            try:self.wfile.write(data)
            except (ConnectionResetError,BrokenPipeError):pass
    def serve(self):
        url=urlsplit(self.path)
        route=url.path
        if route.startswith('/api/'):
            status=200
            if self.server.mode=='unlock' and route!='/api/health':
                status=401;data=dict(ok=False,kind='console_auth',error='仅供界面预览。')
            else:
                try:data=dict(ok=True,data=api(route,parse_qs(url.query),self.server.mode,self.command))
                except ValueError as err:data=dict(ok=False,error=str(err))
            return self.send(status,json.dumps(data,ensure_ascii=False).encode(),'application/json; charset=utf-8')
        if self.command in {'GET','HEAD'}:
            match=re.fullmatch(r'/testmap/(\d{1,2})/(\d{1,8})/(\d{1,8})\.svg',route)
            if match: return self.send(200,tile(*map(int,match.groups())),'image/svg+xml')
            path=(ROOT/(route.lstrip('/') or 'index.html')).resolve()
            if path.is_relative_to(ROOT) and path.is_file():
                buf=path.read_bytes()
                if path.suffix=='.js' and b'autonavi.com/appmaptile?' in buf:
                    buf=re.sub(rb"""https://[a-z0-9{}]+\.is\.autonavi\.com/appmaptile\?[^"'\x60\s]+""",b'/testmap/{z}/{x}/{y}.svg',buf)
                    buf=buf.replace('© 高德地图'.encode(),'示意底图'.encode())
                return self.send(200,buf,guess_type(path.name)[0] or 'application/octet-stream')
            if route=='/favicon.ico':return self.send(204,b'','image/x-icon')
        self.send(404,b'Not found','text/plain')
    do_POST=do_PUT=do_DELETE=do_HEAD=do_GET=serve

if __name__=='__main__':
    listeners=[]
    for mode in MODES:
        server=ThreadingHTTPServer(('127.0.0.1',0),Preview)
        server.mode=mode
        listeners.append(server)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        print(mode,'http://127.0.0.1:%d/'%server.server_port,flush=True)
    signal.pause()
