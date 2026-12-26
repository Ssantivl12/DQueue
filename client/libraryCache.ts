import {library,libraryKey,identity,canSync} from './androidSpotify';
import {fingerprints,uid} from './phoneQueue';

export const sixHours=6*3600000;
type Change={key:string;kind:'added'|'removed';detected:number;added?:number;name?:string};
type History={since:number;checked:number;count:number;events:Change[]};
type Mapping={members:Record<string,number>;history:History};
type Rows=LibraryState & {songs:{id:string;original?:string;added?:number;name:string}[]};
export type LibraryState={history?:History;
  version?:number;revision?:string;until?:number;full?:number};
type Previous<T>={key:string;version:number;batch?:T;map?:Mapping};

function associated(key:string,part:string) {
  return new TextEncoder().encode(part+'|'+key);
}

async function decrypt<T>(key:string,part:string,data:string) {
  const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));
  const buffer=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),additionalData:associated(key,part)},
    await libraryKey(),bytes.slice(12));
  const json=await new Response(new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  return JSON.parse(json) as T;
}

async function encrypt(key:string,part:string,value:unknown) {
  const stream=new Blob([JSON.stringify(value)]).stream().pipeThrough(new CompressionStream('gzip'));
  const bytes=await new Response(stream).arrayBuffer();
  if (bytes.byteLength>2200000) return;
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:associated(key,part)},await libraryKey(),bytes);
  const packed=new Uint8Array(iv.length+encrypted.byteLength);
  packed.set(iv);
  packed.set(new Uint8Array(encrypted),iv.length);
  let text='';
  for (let i=0;i<packed.length;i+=8192) text+=String.fromCharCode(...packed.subarray(i,i+8192));
  return btoa(text);
}

// A stable source key spans playlist revisions. Map and metadata are separate
// so losing the temporary rows never resets the comparison baseline.
export async function retrieve<T extends Rows>(owner:string,id:string,local?:T):Promise<Previous<T>|undefined> {
  if (!canSync()) return;
  const key=(await fingerprints([id],undefined,'source-v2|'+owner)).get(id)!;
  const {data,mapping,version}=await library(owner,key,{known:local?.version});
  if (identity()?.owner!==owner || !Number.isSafeInteger(version)) return;
  if (version && local?.history && local.version===version) return {key,version,batch:local};
  const batch=data ? await decrypt<T>(key,'rows',data) : undefined;
  const map=mapping ? await decrypt<Mapping>(key,'map',mapping) : undefined;
  if (version && !batch?.history && !map) return;
  return {key,version,batch,map};
}

async function membership(owner:string,batch:Rows,signal:AbortSignal) {
  const ids=batch.songs.map(t=>t.original || t.id);
  const keys=await fingerprints(ids,signal,'member-v1|'+owner);
  const members:Record<string,number>={},names=new Map<string,string>();
  ids.forEach((id,i)=>{
    const key=keys.get(id)!;
    members[key]=Math.max(members[key] || 0,batch.songs[i].added || 0);
    names.set(key,batch.songs[i].name);
  });
  return {members,names};
}

export async function share<T extends Rows>(owner:string,id:string,batch:T,previous:Previous<T>,signal:AbortSignal) {
  const {key,version,batch:old,map}=previous;
  const prior=old ? await membership(owner,old,signal) : undefined;
  const before=prior?.members ?? map?.members;
  const history=old?.history ?? map?.history;
  const {members,names}=await membership(owner,batch,signal);
  const now=Date.now(),changes:Change[]=[];
  if (before) {
    for (const [key,added] of Object.entries(members)) {
      if (!(key in before)) changes.push({key,kind:'added',detected:now,added:added || undefined});
    }
    for (const key of Object.keys(before)) {
      if (!(key in members)) changes.push({key,kind:'removed',detected:now});
    }
  }
  const events=[...changes,...(history?.events ?? [])].slice(0,100).map(({key,kind,detected,added})=>
    ({key,kind,detected,added}));
  const summary={since:history?.since ?? now,checked:now,count:names.size,events};
  const oldNames=new Map(history?.events.map(e=>[e.key,e.name]));
  batch.history={...summary,events:events.map(e=>({...e,name:names.get(e.key) ??
    (now-e.detected<7*86400000 ? prior?.names.get(e.key) ?? oldNames.get(e.key) : undefined)}))};
  batch.version=version+1;
  batch.full=now;
  if (id==='saved') batch.revision=uid();
  const [mapping,data]=await Promise.all([encrypt(key,'map',{members,history:summary}),encrypt(key,'rows',batch)]);
  if (!mapping || !canSync() || identity()?.owner!==owner || signal.aborted) throw new Error('Mapa pendiente.');
  const result=await library(owner,key,{base:version,mapping,data,saved:batch.revision});
  return result.stored===true;
}
