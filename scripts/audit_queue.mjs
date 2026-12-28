import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {stripTypeScriptTypes} from 'node:module';
import {spawnSync} from 'node:child_process';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';

// Offline only. Inputs remain local and only aggregate results are printed.
const root=new URL('../',import.meta.url);
const read=(p)=>JSON.parse(readFileSync(new URL(p,root),'utf8'));
const source=readFileSync(new URL('client/phoneQueue.ts',root),'utf8').replace(/\r\n/g,'\n');
const emotion=new URL('client/emotion.ts',root).href;
const apk=new URL('client/apk/out/DQueue-0.15.2.apk',root);
const apkBytes=readFileSync(apk);
assert.equal(createHash('sha256').update(apkBytes).digest('hex'),
  'e3f7ba0e0248d7d957051d671301b13081ebd5302909d2ac1a772e4979a5d0cc', 'Unexpected APK hash.');
const python=String.raw`
import base64, json, re, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    bundles=[n for n in z.namelist() if n.startswith('assets/_expo/') and n.endswith('.js')]
    assert len(bundles)==1
    lines=z.read(bundles[0]).decode('utf-8').splitlines()
    modules=[]
    for number,dependencies in [(290,'291'),(291,'')]:
        suffix=','+str(number)+',['+dependencies+']);'
        matches=[line for line in lines if line.startswith('__d(') and line.endswith(suffix)]
        assert len(matches)==1
        modules.append(matches[0])
    print(json.dumps({'modules':modules,'catalog':base64.b64encode(z.read('assets/catalog.bin')).decode('ascii')}))
`;
const pythonPath=process.platform==='win32'?'.venv/Scripts/python.exe':'.venv/bin/python';
const extracted=spawnSync(fileURLToPath(new URL(pythonPath,root)),
  ['-c',python,fileURLToPath(apk)],
  {encoding:'utf8',maxBuffer:100*1024*1024});
assert.equal(extracted.status,0,'Could not extract the verified APK modules.');
const apkContent=JSON.parse(extracted.stdout);
const sandbox=vm.createContext({}, {codeGeneration:{strings:false,wasm:false}});
vm.runInContext(`
  const modules=new Map();
  function __d(factory,id,deps) { modules.set(id,{factory,deps,exports:{},loaded:false}); }
  ${apkContent.modules.join('\n')}
  function metroRequire(id) {
    const item=modules.get(id);
    if (!item) throw Error('Unexpected module dependency');
    if (!item.loaded) {
      item.loaded=true;
      const module={exports:item.exports};
      item.factory(globalThis,metroRequire,metroRequire,metroRequire,module,item.exports,item.deps);
      item.exports=module.exports;
    }
    return item.exports;
  }
  globalThis.engine=metroRequire(290);
`,sandbox,{timeout:1000});
const old=sandbox.engine;
async function load(text) {
  const js=stripTypeScriptTypes(text.replace("from './emotion'",`from '${emotion}'`),{mode:'strip'});
  return import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
}
const now=await load(source);
const raw=read('data/private/likes-experiment/library.json');
const patches=read('data/private/likes-experiment/published-patches.json');
const context=process.argv.includes('--context') ? read('data/private/genre-context.json') : {};
const index=Buffer.from(apkContent.catalog,'base64');
const catalog={patches:new Map(Object.entries(patches))};
const rows=raw.tracks ?? raw.items ?? raw.songs ?? raw;
const tracks=[];
let patched=0,hitCount=0,additional=0;
for (const outer of rows) {
 const r=outer?.track ?? outer?.item ?? outer;
 const transport=r && Object.hasOwn(r,'spotify_uri') ? r.spotify_uri : r && Object.hasOwn(r,'uri') ? r.uri : r?.id;
 const found=typeof transport==='string' && /^(?:spotify:track:|https:\/\/open\.spotify\.com\/track\/)?([A-Za-z0-9]{22})(?:\?[^#]*)?$/.exec(transport);
 if (!found || !(r?.title ?? r?.name) || r.is_playable===false || r.is_local || (r.type && r.type!=='track')) continue;
 const uri='spotify:track:'+found[1], code=now.normalizeISRC(r.recording_id ?? r.isrc ?? r.code ?? r.external_ids?.isrc);
 const ref=code ?? uri.slice(14), key=createHash('sha256').update('recordings-v1|'+ref).digest('hex');
 const selected=Object.hasOwn(patches,uri) ? uri : Object.hasOwn(patches,ref) ? ref : key;
 const {hit,base}=now.resolveRecording(index,code,selected,catalog);
 const previous=old.resolveRecording(index,code,selected,catalog);
 assert.equal(JSON.stringify({hit,base}),JSON.stringify({hit:previous.hit,base:previous.base}),
   'Recording resolution changed; compare each engine with its own inputs.');
 if (hit) hitCount++; if (Object.hasOwn(patches,selected)) patched++;
 if (!hit && code && context[key]) additional++;
 tracks.push({tempo:null,ab_loudness:null,onset_rate:null,loudness:null,...hit,...r,
   id:tracks.length+1,spotify_uri:uri,recording_id:code,title:r.title ?? r.name,
   artist:r.artist ?? r.artists?.map(a=>typeof a==='string' ? a : a?.name).filter(Boolean).join(', ') ?? 'Desconocido',
   genreContext:code ? context[key] : undefined,tags:hit?.tags ?? [],emotion:{base,mine:base,count:0}});
}
assert.ok(tracks.length>100);
const sampleCount=Number(process.argv[2] ?? 200);
assert.ok(Number.isInteger(sampleCount) && sampleCount>0 && sampleCount<=tracks.length);
const anchors=Array.from({length:sampleCount},(_,i)=>Math.floor(i*tracks.length/sampleCount)+1);
const base={id:'audit',title:'audit',revision:0,pass_number:1,current_id:null,tracks,manual_queue:[],upcoming:[],direction:'seguir',history:[]};
const results={};
for (const [name,engine] of [['publishedApk',old],['current',now]]) {
 const stats={firstSkipChanged:0,secondSkipChanged:0,automaticSkipChanged:0,thirdSkipChanged:0,manualPreserved:0,duplicateOccurrence:0,
   duplicateUriWithin8:0,duplicateIsrcWithin8:0,positions:0};
 for (const id of anchors) {
   let start=engine.apply(base,'play',{id});
   const one=engine.apply(start,'skip',{id});
   if (one.current_id!==start.upcoming[0]) stats.firstSkipChanged++;
   const two=engine.apply(one,'skip',{id:one.current_id});
   if (two.current_id!==one.upcoming[0]) stats.secondSkipChanged++;
   const three=engine.apply(two,'skip',{id:two.current_id});
   if (three.current_id!==two.upcoming[0]) stats.thirdSkipChanged++;
   const accepted=engine.apply(start,'finish',{id});
   const automatic=engine.apply(accepted,'skip',{id:accepted.current_id});
   if (automatic.current_id!==accepted.upcoming[0]) stats.automaticSkipChanged++;
   const manual=start.upcoming.slice(0,2);
   let m=engine.apply(start,'queue',{id:manual[0]}); m=engine.apply(m,'queue',{id:manual[1]});
   m=engine.apply(m,'skip',{id});
   if (m.current_id===manual[0] && m.manual_queue[0]===manual[1]) stats.manualPreserved++;
   const ids=[id,...start.upcoming];
   stats.positions+=ids.length-1;
   if (new Set(ids).size!==ids.length) stats.duplicateOccurrence++;
   for (let j=1;j<ids.length;j++) {
      const curr=tracks[ids[j]-1],previous=ids.slice(Math.max(0,j-8),j).map(k=>tracks[k-1]);
      if (previous.some(t=>t.spotify_uri===curr.spotify_uri)) stats.duplicateUriWithin8++;
      if (curr.recording_id && previous.some(t=>t.recording_id===curr.recording_id)) stats.duplicateIsrcWithin8++;
   }
 }
 stats.reportedCoverage=engine.coverage(base);
 results[name]=stats;
}
console.log(JSON.stringify({entries:tracks.length,anchors:sampleCount,withCatalogOrPatch:hitCount,additional,entriesWithPatches:patched,results},null,2));
