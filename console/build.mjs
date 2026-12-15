// One offline, deterministic build. No npm packages or network required.
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, cpSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { Script } from 'node:vm';
const src = fileURLToPath(new URL('./src/', import.meta.url));
const dist = fileURLToPath(new URL('dist/', import.meta.url));
const read = path => readFileSync(join(src, path), 'utf8').replace(/\r\n/g, '\n');
const styles = ['base', 'shell', 'identity', 'workspace', 'records', 'preferences', 'planner'];
// Classic scripts share only the private closure below. Bootstrap comes last.
const scripts = [
  'lib/client', 'lib/format',
  'features/identity/session', 'features/session/fields',
  'features/session/preview', 'features/records/semester', 'features/session/submit',
  'features/geo/layers', 'features/preferences/network', 'features/preferences/device',
  'features/identity/accounts','features/session/schedule','features/identity/actions',
  'features/geo/map', 'features/geo/coordinates', 'features/geo/drawing',
  'features/geo/exclusions', 'features/records/timeline', 'features/records/trace',
  'features/geo/route-shape', 'features/records/library', 'features/records/route-venue', 'features/records/route-focus',
   'features/geo/toolbar', 'features/workspace','features/records/overview','features/quick-find','features/planner','features/identity/boot'
];
const {version} = JSON.parse(readFileSync(new URL('package.json',import.meta.url),'utf8'));
const rust = readFileSync(new URL('../Cargo.toml',import.meta.url),'utf8');
if (version !== rust.split('[package]')[1].match(/^version = "(.+)"/m)?.[1]) throw new Error('Console and Rust versions must match');
const html = read('index.html').replace(/<!-- section:([a-z-]+) -->/g, (_, part) => read('sections/'+part+'.html')).replaceAll('{{version}}',version);
const ids = Array.from(html.matchAll(/\bid="([^"]+)"/g), match => match[1]);
if (new Set(ids).size !== ids.length) throw new Error('Duplicate ids: ' + ids.filter((id,i)=>ids.indexOf(id)!==i));
if (/<!-- section:/.test(html)) throw new Error('Unresolved section');
const css = styles.map(name => read('styles/'+name+'.css')).join('\n');
const code = '(() => {\n' + scripts.map(path => '// '+path+'\n'+read(path+'.js')).join('\n;\n') + '\n})();\n';
new Script(code, {filename:'windlane.js'});
for(const name of ['assets','vendor','js']) mkdirSync(join(dist,name), {recursive:true});
writeFileSync(join(dist,'index.html'), html);
writeFileSync(join(dist,'assets/console.css'), css);
writeFileSync(join(dist,'js/bundle.js'), code);
cpSync(join(src,'vendor/leaflet'), join(dist,'vendor/leaflet'),{recursive:true});
copyFileSync(join(src,'art/sunrise.png'),join(dist,'assets/sunrise.png'));
console.log('Windlane ·',ids.length,'ids /',scripts.length,'scripts /',styles.length,'stylesheets');
