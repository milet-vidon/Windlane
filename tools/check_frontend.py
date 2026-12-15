"""Verify the compiled console against the upstream snapshot and Windlane controls."""
import json
from html.parser import HTMLParser
from pathlib import Path
from collections import Counter
from urllib.parse import urlsplit
import re
import subprocess

HERE = Path(__file__).resolve().parent
WEB=HERE.parent / "console"
CONTROLS = {'input','select','button','textarea','form'}
DYNAMIC_SRC = re.compile(r"""['"`](/api/[a-zA-Z0-9_./-]+)""")

class Page(HTMLParser):
    def __init__(self,root):
        super().__init__()
        self.root = root
        self.ids = {}
        self.counts = Counter()
        self.assets = set()
        self.select = None
        self.option = None
        self.scripts = []
        self.script = None
        self.feed((root/'index.html').read_text(encoding='utf-8'))
        self.close()

    def finish_option(self):
        if self.option is None: return
        attrs,frags = self.option
        value = attrs.get('value',' '.join(''.join(frags).split()))
        if self.select:
            select = self.ids[self.select]
            select['choices'].append(value)
            if 'selected' in attrs or 'initial' not in select: select['initial']=value
        self.option=None

    def handle_starttag(self,tag,pairs):
        attrs = dict(pairs)
        if tag=='option':
            self.finish_option()
            if self.select: self.option=(attrs,[])
        if tag=='script' and 'src' not in attrs: self.script=[]
        if tag in {'script','link','img','source'}:
            url = attrs.get('href') or attrs.get('src')
            if url and not url.startswith(('data:','#')): self.assets.add(url)
        ident=attrs.get('id')
        if not ident: return
        self.counts[ident]+=1
        data = {'tag':tag}
        if tag in CONTROLS:
            if tag=='input':
                kind=attrs.get('type','text').lower()
                data.update(type=kind,value=attrs.get('value','on' if kind in {'checkbox','radio'} else ''))
                if kind=='number':
                    for k in ['min','max','step']:
                        v=attrs.get(k, '1' if k=='step' else None)
                        data[k]=float(v) if v not in (None,'any') else v
                if kind in {'radio','checkbox'}: data['checked']='checked' in attrs
                data['readonly']='readonly' in attrs
            if tag=='form':
                data['method']=attrs.get('method','get').lower()
            if tag=='select':
                self.finish_option()
                self.select=ident
                data['choices']=[]
                data['multiple']='multiple' in attrs
            data['required']='required' in attrs
            data['disabled']='disabled' in attrs
        self.ids[ident]=data

    def handle_endtag(self,tag):
        if tag in ('option','select'): self.finish_option()
        if tag=='select': self.select=None
        if tag=='script' and self.script is not None:
            self.scripts.append(''.join(self.script)); self.script=None

    def handle_data(self,data):
        if self.option is not None: self.option[1].append(data)
        if self.script is not None: self.script.append(data)

    def app_js(self):
        sources=list(self.scripts)
        for u in self.assets:
            path=urlsplit(u).path
            if '/vendor/' in path or not path.endswith(('.js','.mjs')): continue
            f=self.root/path.lstrip('/')
            if f.is_file(): sources.append(f.read_text(encoding='utf-8'))
        return sources

def compare(base,new):
    fails=[]
    for ident,n in new.counts.items():
        if n!=1: fails.append(f'Duplicate id {ident!r}: {n}')
    for ident,old in base['ids'].items():
        if ident not in new.ids:
            fails.append(f'Missing #{ident} ({old["tag"]})')
            continue
        if old['tag'] not in CONTROLS: continue
        newdata=new.ids[ident]
        # Windlane accepts individual steps up to RunParams.steps (positive i32).
        # Keep the original snapshot intact and check every other attribute as before.
        expected = {**old, 'min': 1, 'max': 2**31 - 1, 'step': 1} if ident == 'rSteps' else old
        for k,v in expected.items():
            if newdata.get(k)!=v: fails.append(f'#{ident}.{k}: {v!r} -> {newdata.get(k)!r}')
    for u in sorted(new.assets):
        url=urlsplit(u)
        if url.netloc or url.scheme:
            fails.append(f'External resource on startup: {u}')
        elif not (new.root/url.path.lstrip('/')).is_file():
            fails.append(f'Missing resource: {u}')
    new_js=new.app_js()
    old_apis=set(base['apis'])
    new_apis=set(DYNAMIC_SRC.findall('\n'.join(new_js)))
    if old_apis-new_apis: fails.append('Missing endpoint literals: '+', '.join(sorted(old_apis-new_apis)))
    for s in new_js:
        result=subprocess.run(['node','--check','--input-type=module','-'],input=s,text=True,encoding='utf-8',capture_output=True)
        if result.returncode: fails.append('Invalid JavaScript: '+result.stderr[:400])
    print(f'Original static IDs: {len(base["ids"])}. New: {len(new.ids)}. Preserved: {len(base["ids"].keys() & new.ids.keys())}.')
    print('Original controls:',dict(Counter(d['tag'] for d in base["ids"].values() if d['tag'] in CONTROLS)))
    print('Option values compared:',sum(len(d.get('choices',[])) for d in base["ids"].values()))
    print(f'Literal API paths: {len(new_apis & old_apis)}/{len(old_apis)} preserved; {len(new.assets)} local resource references; {len(new_js)} application scripts.')
    for err in fails: print('ERROR:',err)
    if not fails: print('OK. Static UI checks passed; functional testing is separate.')
    return bool(fails)

if __name__ == '__main__':
    baseline=json.loads((WEB/'controls-0.1.14.json').read_text(encoding='utf-8'))
    raise SystemExit(compare(baseline, Page(WEB/'dist')))
