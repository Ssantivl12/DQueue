import type {Session,Track,PassReview,SongFit} from './App';
import type {SkipTiming} from './phonePlayback';
import {accumulate,personalize,type Choice,type Evidence,type Observation} from './emotion';
import {create,uid,coverage,validatePatch,validContext,type Catalog,type Gap,fingerprints,normalizeISRC} from './phoneQueue';

import * as mobile from './androidSpotify';

let guestFiles:Blob[]=[];
let guestState:Session|undefined;
const guestFits = new Map<string,Record<number,SongFit>>();
const fitKey = (s:Session) => `song-fit:${s.id}:${s.pass_number}`;
export async function songFits(s:Session):Promise<Record<number,SongFit>> {
  if (!mobile.identity()) return guestFits.get(fitKey(s)) ?? {};
  return (await read((await db()).transaction('state').objectStore('state').get(fitKey(s)))) ?? {};
}
export async function saveSongFit(s:Session, track:number, rating:SongFit|null) {
  if (!mobile.identity()) {
    const fits={...await songFits(s)};
    if (rating) fits[track]=rating; else delete fits[track];
    guestFits.set(fitKey(s),fits);
    return;
  }
  await save(s,'song_fit',track,rating ?? undefined);
}
let boundOwner:string|undefined;
let database: Promise<IDBDatabase> | undefined;
function db() {
  const owner=mobile.identity()?.owner;
  if (!owner || (boundOwner && boundOwner!==owner)) throw new Error('Cuenta incorrecta.');
  boundOwner=owner;
  if (!database) database = new Promise<IDBDatabase>((resolve,reject) => {
    const req = indexedDB.open('dqueue-spotify-'+owner,5);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains('answers')) req.result.createObjectStore('answers',{autoIncrement:true});
      for (const name of ['state','audio','events','shared-catalog','shared-outbox','personal','spotify-cache']) {
        if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name);
      }
    };
    req.onsuccess = () => {
      if (!mobile.hosted) return resolve(req.result);
      // Discard the old disk cache for this web account on first use.
      const tx=req.result.transaction(cacheName,'readwrite');
      tx.objectStore(cacheName).clear();
      done(tx).then(()=>resolve(req.result),reject);
    };
    req.onerror = () => reject(req.error);
  });
  return database;
}

function done(tx:IDBTransaction) {
  return new Promise<void>((resolve,reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(new Error('No se pudo guardar en el teléfono. Comprueba el espacio disponible.'));
  });
}

function read<T>(req: IDBRequest<T>) {
  return new Promise<T>((resolve,reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const cacheName='spotify-cache';
// On the web a closed tab can retrieve complete lists from the encrypted
// server cache. Only Android needs its own offline copy.
const webLists=new Map<string,unknown>();
// Preserve unsent events, answers, proposals and preferences for the same account.
export async function clearWebCache() {
  if (!mobile.hosted) return;
  webLists.clear();
  if (!database) return;
  const store=await database;
  const caches=[cacheName,'personal','shared-catalog'];
  const tx=store.transaction(['state',...caches],'readwrite');
  for (const name of caches) tx.objectStore(name).clear();
  for (const key of ['private-revision','emotion-revision','genre-context','coverage-missing',
                     'last-complete','next-scan']) tx.objectStore('state').delete(key);
  await done(tx);
  store.close();
}

export async function playlistArt(ids:string[],edit?:{id:string;design:number}) {
  const tx=(await db()).transaction('state','readwrite');
  const state=tx.objectStore('state');
  const art:Map<string,number>=(await read(state.get('playlist-art'))) ?? new Map();
  const used=new Set(art.values());
  let changed=false, next=0;
  for (const id of ids) {
    if (art.has(id)) continue;
    while (used.has(next)) next++;
    art.set(id,next);
    used.add(next++);
    changed=true;
  }
  if (edit && art.has(edit.id) && art.get(edit.id)!==edit.design) {
    if (used.has(edit.design)) throw new Error('Otra playlist ya usa ese diseño. Elige uno diferente.');
    art.set(edit.id,edit.design);
    changed=true;
  }
  if (changed) state.put(art,'playlist-art');
  await done(tx);
  return art;
}

export async function cached<T>(key:string):Promise<T|undefined> {
  const store=await db();
  if (mobile.hosted) return webLists.get(key) as T|undefined;
  const entry=await read(store.transaction(cacheName).objectStore(cacheName).get(key));
  if (entry && entry.until>Date.now()) return entry.value;
}

export async function cache(key:string,value:unknown) {
  const store=await db();
  if (mobile.hosted) {
    if (!mobile.identity()) return;
    if (value==null) webLists.delete(key);
    else webLists.set(key,value);
    return;
  }
  const tx=store.transaction(cacheName,'readwrite');
  if (value==null) tx.objectStore(cacheName).delete(key);
  else tx.objectStore(cacheName).put({until:Date.now()+7*86400000,value},key);
  await done(tx);
}

export async function pruneCache(ids?:Set<string>) {
  if (mobile.hosted) {
    for (const key of webLists.keys()) if (!ids?.has(key)) webLists.delete(key);
    return;
  }
  const tx=(await db()).transaction(cacheName,'readwrite');
  const store=tx.objectStore(cacheName);
  if (!ids) store.clear();
  else {
    const cursor=store.openCursor();
    cursor.onsuccess=()=>{
      const row=cursor.result;
      if (!row) return;
      if (row.value.until<=Date.now() || (!ids.has(String(row.key)) && row.key!=='active-queue')) row.delete();
      row.continue();
    };
  }
  await done(tx);
}

export type Counts={total:number;acoustic:number;labels:number;full:number;duplicates:number;
  skipped:number;lists:number;read:number;complete:boolean;measured:number};
export async function saveCounts(summary:Counts) {
  const tx=(await db()).transaction('state','readwrite');
  tx.objectStore('state').put(summary,summary.complete?'complete-counts':'partial-counts');
  if (summary.complete) tx.objectStore('state').put(summary,'last-complete');
  await done(tx);
  syncCatalog();
}

export async function lastCounts():Promise<Counts|undefined> {
  return read((await db()).transaction('state').objectStore('state').get('last-complete'));
}

export async function missingSince():Promise<Map<string,number>> {
  const result = await read<Map<string,number>|undefined>(
    (await db()).transaction('state').objectStore('state').get('coverage-missing'));
  return result ?? new Map();
}

export async function rememberMissing(times:Map<string,number>) {
  const tx = (await db()).transaction('state','readwrite');
  tx.objectStore('state').put(times,'coverage-missing');
  await done(tx);
}

async function pendingEvidence(store:IDBDatabase) {
  const tx=store.transaction(['personal','answers']);
  const [saved,pending]=await Promise.all([read(tx.objectStore('personal').getAll()),
    read<Observation[]>(tx.objectStore('answers').getAll())]);
  const map=new Map<string,Evidence>(saved.map(row=>[row.key,row.stats]));
  for (const vote of pending) {
    const value=accumulate(map.get(vote.key),vote);
    if (value) map.set(vote.key,value); else map.delete(vote.key);
  }
  return map;
}

export async function rememberFeeling(key:string,choice:Choice) {
  const store=await db();
  const tx=store.transaction('answers','readwrite');
  tx.objectStore('answers').add({id:uid(),key,...choice});
  await done(tx);
  syncCatalog();
  return (await pendingEvidence(store)).get(key);
}

async function syncFeelings(store:IDBDatabase,owner:string,current:()=>boolean,changed:()=>void) {
  while (current()) {
    const tx=store.transaction(['state','answers']);
    const [cursor,keys,votes]=await Promise.all([read(tx.objectStore('state').get('private-revision')),
      read(tx.objectStore('answers').getAllKeys(undefined,100)),read<Observation[]>(tx.objectStore('answers').getAll(undefined,100))]);
    let after=cursor ?? 0, sending=votes;
    const changes=new Map<string,Evidence|null>();
    while (current()) {
      const reply=await mobile.feelings(owner,after,sending);
      if (!current()) return;
      if (!Array.isArray(reply?.accepted) || reply.accepted.length!==sending.length ||
          !sending.every((v,i)=>reply.accepted[i]===v.id) || !Array.isArray(reply.changes) ||
          typeof reply.more!=='boolean' || (reply.more && !reply.changes.length)) throw new Error();
      for (const {key,version,stats} of reply.changes) {
        if (!/^[0-9a-f]{64}$/.test(key) || !Number.isSafeInteger(version) || version<=after ||
          (stats!==null && (!Number.isSafeInteger(stats.n) || stats.n<1 || !stats.tags ||
            ![stats.valence,stats.arousal].every(v=>Number.isSafeInteger(v) && v>=0 && v<=4*stats.n)))) throw new Error();
        after=version;
        changes.set(key,stats);
      }
      if (!reply.more) break;
      sending=[];
    }
    if (!current()) return;
    if (votes.length || changes.size) {
      const write=store.transaction(['state','answers','personal'],'readwrite');
      for (const [key,stats] of changes) {
        if (stats) write.objectStore('personal').put({key,stats},key);
        else write.objectStore('personal').delete(key);
      }
      for (const key of keys) write.objectStore('answers').delete(key);
      write.objectStore('state').put(after,'private-revision');
      await done(write);
      if (current()) changed();
    }
    if (votes.length<100) return;
  }
}

export async function catalog():Promise<Catalog> {
  const owner=mobile.identity()?.owner;
  if (!owner) throw new Error('Inicia sesión.');
  const store=await db();
  const rows=await read(store.transaction('shared-catalog').objectStore('shared-catalog').getAll());
  const context=await read(store.transaction('state').objectStore('state').get('genre-context'));
  return {owner,personal:await pendingEvidence(store),patches:new Map(rows.map(r=>[r.key,r.values])),
    context:context?.items};
}

export async function nextScan():Promise<number> {
  return (await read((await db()).transaction('state').objectStore('state').get('next-scan'))) ?? 0;
}

export async function planScan(time:number) {
  const tx=(await db()).transaction('state','readwrite');
  tx.objectStore('state').put(time,'next-scan');
  await done(tx);
}

let wakeResearch:(()=>void)|undefined;
export function syncCatalog() { wakeResearch?.(); }
export function refreshSync() { syncCatalog(); schedule(50); }

type Suggestion={isrc:string;duration_ms:number};
let consentVersion=0;

export async function proposalConsent() {
  return (await read((await db()).transaction('state').objectStore('state').get('send-proposals')))===true;
}

export async function proposalStats() {
  const state=(await db()).transaction('state').objectStore('state');
  const [pending,sent,eligible]=await Promise.all([
    read(state.get('queued-proposals')),read(state.get('sent-proposals')),read(state.get('proposal-count')),
  ]);
  return {queued:Number(pending?.size ?? 0),sent:Number(sent?.size ?? 0),eligible:eligible as number|undefined};
}

export async function setProposalConsent(enabled:boolean) {
  consentVersion++;
  const tx=(await db()).transaction('state','readwrite');
  const state=tx.objectStore('state');
  state.put(enabled,'send-proposals');
  state.delete('proposal-count');
  if (!enabled) state.delete('queued-proposals');
  await done(tx);
  consentVersion++;
  syncCatalog();
}

export async function queueResearch(gaps:Gap[],suggestions?:Map<string,Suggestion>) {
  if (!gaps.length && !suggestions) return;
  const tx=(await db()).transaction(['state','shared-outbox'],'readwrite');
  const state=tx.objectStore('state');
  const known:Map<string,number>=(await read(state.get('shared-known'))) ?? new Map();
  const enabled=suggestions!==undefined && await read(state.get('send-proposals'))===true;
  const queued:Map<string,Suggestion>=(enabled && await read(state.get('queued-proposals'))) || new Map();
  const sent:Map<string,number>=(enabled && await read(state.get('sent-proposals'))) || new Map();
  let added=false;
  for (const gap of gaps) {
    const mask=(known.get(gap.key) ?? 0) | gap.missing;
    const proposal=enabled && suggestions?.get(gap.key);
    if (proposal && sent.get(gap.key)!==proposal.duration_ms && queued.get(gap.key)?.duration_ms!==proposal.duration_ms)
      queued.set(gap.key,proposal);
    else if (known.get(gap.key)===mask) continue;
    tx.objectStore('shared-outbox').put({...gap,missing:mask},gap.key);
    known.set(gap.key,mask);
    added=true;
  }
  if (added) state.put(known,'shared-known');
  if (enabled) state.put(suggestions!.size,'proposal-count');
  if (added && enabled) state.put(queued,'queued-proposals');
  await done(tx);
  if (added) syncCatalog();
}

export function watchResearch(notify:(status:string)=>void, changed:()=>void, checked:(time:string)=>void,
  onSignal?:()=>void) {
  const owner=mobile.identity()!.owner;
  let timer:ReturnType<typeof setTimeout>, active=true, running=false, again=false, backoff=3000;
  const current=()=>active && mobile.identity()?.owner===owner;
  function schedule(wait:number) {
    clearTimeout(timer);
    if (current()) timer=setTimeout(refresh,wait);
  }
  function wake() { if (running) again=true; else schedule(50); }
  async function refresh() {
    if (!current() || running) return;
    running=true;
    let wait=6*3600000;
    try {
      const store=await db();
      if (!mobile.canSync()) { notify(mobile.waitReason()+' · catálogo guardado'); return; }
      notify('Actualizando catálogo…');
      let failed=false;
      for (const name of ['complete-counts','partial-counts']) {
        try {
          const counts=await read<Counts|undefined>(store.transaction('state').objectStore('state').get(name));
          if (!counts || !current()) continue;
          const after=await read(store.transaction('state').objectStore('state').get('private-revision'));
          await mobile.feelings(owner,after ?? 0,[],counts);
          if (!current()) return;
          const tx=store.transaction('state','readwrite');
          const state=tx.objectStore('state');
          const pending=state.get(name);
          pending.onsuccess=()=>{if(pending.result?.measured===counts.measured) state.delete(name);};
          await done(tx);
        } catch {failed=true;}
      }
      try { await syncFeelings(store,owner,current,changed); } catch { failed=true; }
      let contextVersion=(await read(store.transaction('state').objectStore('state').get('genre-context')))?.version ?? '';
      while (current()) {
        const tx=store.transaction(['state','shared-outbox']);
        const version=consentVersion;
        const [cursor,enabled,queued,gaps]=await Promise.all([read(tx.objectStore('state').get('emotion-revision')),
          read(tx.objectStore('state').get('send-proposals')),
          read<Map<string,Suggestion>|undefined>(tx.objectStore('state').get('queued-proposals')),
          read<Gap[]>(tx.objectStore('shared-outbox').getAll(undefined,1000))]);
        const limit=enabled && queued?.size ? 200 : 1000;
        if (gaps.length) notify(queued?.size ? 'Enviando propuestas · '+queued.size+' pendientes' : 'Enviando pendientes…');
        let after=cursor ?? 0;
        const batch=gaps.slice(0,limit).map(gap=>({...gap,proposal:enabled===true ? queued?.get(gap.key) : undefined}));
        const reply=await mobile.research(owner,after,batch,()=>current() && version===consentVersion,contextVersion);
        if (!current()) return;
        if (reply?.accepted!==batch.length || !Array.isArray(reply.changes) || reply.changes.length>500 ||
            typeof reply.more!=='boolean' || (reply.more && !reply.changes.length)) throw new Error();
        for (const change of reply.changes) {
          if (!Number.isSafeInteger(change.revision) || change.revision<=after ||
              !/^[0-9a-f]{64}$/.test(change.key) || !validatePatch(change.values)) throw new Error();
          after=change.revision;
        }
        if (reply.context!==undefined && !validContext(reply.context)) throw new Error();
        if (gaps.length || reply.changes.length || reply.context) {
          const write=store.transaction(['state','shared-catalog','shared-outbox'],'readwrite');
          for (const change of reply.changes) {
            if (Object.keys(change.values).length) write.objectStore('shared-catalog').put(change,change.key);
            else write.objectStore('shared-catalog').delete(change.key);
          }
          const outbox=write.objectStore('shared-outbox');
          const state=write.objectStore('state');
          const pending:Map<string,Suggestion>=(await read(state.get('queued-proposals'))) ?? new Map();
          const sent:Map<string,number>=(await read(state.get('sent-proposals'))) ?? new Map();
          for (const gap of batch) {
            if (pending.has(gap.key)) {
              if (pending.get(gap.key)?.duration_ms!==gap.proposal?.duration_ms) continue;
              pending.delete(gap.key);
              sent.set(gap.key,gap.proposal!.duration_ms);
            }
            const check=outbox.get(gap.key);
            check.onsuccess=()=>{ if (check.result?.missing===gap.missing) outbox.delete(gap.key); };
          }
          if (batch.some(g=>g.proposal)) {
            if (pending.size) state.put(pending,'queued-proposals');
            else state.delete('queued-proposals');
            state.put(sent,'sent-proposals');
          }
          write.objectStore('state').put(after,'emotion-revision');
          if (reply.context) {
            contextVersion=reply.context.version;
            write.objectStore('state').put(reply.context,'genre-context');
          }
          await done(write);
          if (current() && (reply.changes.length || reply.context)) changed();
        }
        if (!reply.more && batch.length<limit) {
          if (failed) throw new Error();
          backoff=3000;
          checked(new Date().toLocaleTimeString('es'));
          notify('Catálogo al día · revisión '+after);
          break;
        }
      }
    } catch (error) {
      const code=error instanceof Error && /^HTTP [0-9]{3}$/.test(error.message) ? error.message : 'Catálogo pendiente';
      if (current()) notify(code+' · reintento automático');
      wait=backoff; backoff=Math.min(backoff*2,300000);
    } finally {
      running=false;
      if (mobile.canSync()) schedule(again ? 100 : wait);
      else notify(mobile.waitReason()+' · catálogo guardado');
      again=false;
    }
  }
  wakeResearch=wake;
  const unsubscribe=mobile.subscribe(owner,queueOnly=>{if (!queueOnly) wake();onSignal?.();});
  const release=mobile.watchNetwork(wake);
  wake();
  return ()=>{
    active=false; clearTimeout(timer); wakeResearch=undefined; unsubscribe();
    release();
  };
}

export async function resume(): Promise<Session|undefined> {
  if (!mobile.identity()) return guestState;
  const store=await db();
  const saved=await read<Session|undefined>(store.transaction('state').objectStore('state').get('local'));
  if (saved) {
    const stats=await pendingEvidence(store);
    const keys=await fingerprints(saved.tracks.filter(t=>!t.privateKey).map(t=>saved.id+'-'+t.id),undefined,mobile.identity()!.owner);
    for (const t of saved.tracks) {
      t.privateKey ??= keys.get(saved.id+'-'+t.id);
      t.emotion=personalize(t.localEnergy==null ? {} : {arousal:(t.localEnergy+1)/2},stats.get(t.privateKey!));
    }
  }
  return saved;
}

export async function audioUrl(id:number) {
  const blob = !mobile.identity() ? guestFiles[id-1] : await read((await db()).transaction('audio').objectStore('audio').get(id));
  if (!blob) throw new Error('Vuelve a importar los archivos para escuchar esta pista.');
  return URL.createObjectURL(blob);
}

async function measure(file:File):Promise<Partial<Track>> {
  if (file.size > 32*1024*1024) return {};
  try {
    const samples = await new OfflineAudioContext(1,1,8000).decodeAudioData(await file.arrayBuffer());
    const data = samples.getChannelData(0);
    let total = 0, last = 0, peaks = 0;
    for (let i=0;i<data.length;i+=400) {
      let sum = 0;
      for (let j=i;j<Math.min(i+400,data.length);j++) sum += data[j]*data[j];
      const level = Math.sqrt(sum/400);
      if (level > 0.025 && level > last*1.6) peaks++;
      total += sum;
      last = level;
    }
    const loudness = Math.max(-80,10*Math.log10(total/data.length));
    const onset_rate = peaks/samples.duration;
    const strength = 0.7*Math.max(-1,Math.min(1,(loudness+20)/14)) + 0.3*(Math.min(1,onset_rate/5)*2-1);
    return {seconds:samples.duration,loudness,onset_rate,localEnergy:strength};
  } catch { return {}; }
}

export async function importFiles(files:File[], progress:(n:number)=>void) {
  if (!files.length || files.length>10000) throw new Error('Elige entre 1 y 10 000 archivos de audio.');
  const tracks: Omit<Track,'id'>[] = [];
  const blobs: Blob[] = [];
  for (const file of files) {
    progress(tracks.length+1);
    if (!file.size || !/\.(mp3|flac|m4a|aac|wav|ogg|opus|webm)$/i.test(file.name)) continue;
    const meta = await measure(file);
    if (!meta.seconds && !document.createElement('audio').canPlayType(file.type)) continue;
    tracks.push({title:file.name.replace(/\.[^.]+$/,''),artist:'En el teléfono', tags:[], tempo:null,
      loudness:null, audio_url:'phone:'+tracks.length,spotify_uri:null,source_url:null,license:null,
      seconds:null, ...meta});
    blobs.push(new Blob([file],{type:file.type}));
  }
  if (!tracks.length) throw new Error('Elige archivos de audio compatibles con tu teléfono.');
  const session = await create({title:'Mi música',tracks});
  if (!mobile.identity()) {
    guestFiles=blobs;
    guestState=session;
    return session;
  }
  const owner=mobile.identity()!.owner;
  const keys=await fingerprints(session.tracks.map(t=>session.id+'-'+t.id),undefined,owner);
  for (const track of session.tracks) {
    track.privateKey=keys.get(session.id+'-'+track.id);
    track.emotion=personalize(track.localEnergy==null ? {} : {arousal:(track.localEnergy+1)/2});
  }
  const tx = (await db()).transaction(['state','audio'],'readwrite');
  const audio = tx.objectStore('audio');
  audio.clear();
  blobs.forEach((blob,i) => audio.put(blob,i+1));
  tx.objectStore('state').put(session,'local');
  await done(tx);
  return session;
}

export async function clearFiles() {
  if (!mobile.identity()) {guestFiles=[];guestState=undefined;return;}
  const tx = (await db()).transaction(['state','audio'],'readwrite');
  tx.objectStore('audio').clear();
  tx.objectStore('state').delete('local');
  await done(tx);
}

export type Outcome='applied'|'sent'|'partial'|'failed';
export type AttemptDetails={phase:'intent'|'result';attempt:string;requested_direction?:string;
  end_signal?:'player'|'transition';
  requested_energy?:string;requested_ambiences?:string[];
  position_ms?:number;duration_ms?:number;volume?:number;repeat_mode?:'off'|'all'|'one'};

export async function save(s:Session, kind:string, target?:number, rating?:string, review?:PassReview,
  previous?:number|null, outcome:Outcome='applied', details?:AttemptDetails|SkipTiming) {
  const remote=!!s.tracks[0]?.spotify_uri;
  const owner=mobile.identity()?.owner;
  if (!owner) {if (!remote) guestState=s;return;}
  if (kind==='language' && !mobile.queueLanguage()) {
    if (!remote) {
      const tx=(await db()).transaction('state','readwrite');
      tx.objectStore('state').put(s,'local');
      await done(tx);
    }
    return;
  }
  const id = uid();
  const occurred_at=Date.now();
  const track = s.tracks[(target ?? 0)-1];
  const planned=[...s.manual_queue.slice(0,8),...s.upcoming].slice(0,8);
  const extended=mobile.listeningDetails();
  if (kind==='started' && !extended) return;
  // During progressive loading the song can start before catalogue enrichment.
  // Match the exact recording and account namespaces used by phoneQueue.create.
  async function privateKey(item?:Track) {
    if (item?.privateKey || !item?.spotify_uri) return item?.privateKey;
    const ref=normalizeISRC(item.recording_id) ?? item.spotify_uri.slice(14);
    const recording=(await fingerprints([ref])).get(ref)!;
    return (await fingerprints([recording],undefined,owner)).get(recording);
  }
  const [track_key,current_key,...suggested]=await Promise.all([
    privateKey(track),privateKey(s.tracks[(s.current_id ?? 0)-1]),
    ...(extended ? planned.map(i=>privateKey(s.tracks[i-1])) : []),
  ]);
  if (mobile.identity()?.owner!==owner) throw new Error('La cuenta cambió durante la escucha.');
  const duration=Math.round((track?.seconds ?? 0)*1000);
  const event = {id,session:s.id,pass_number:s.pass_number,revision:s.revision,kind,
    surface:remote ? mobile.inApk?'android':'web' : 'local',occurred_at,
    outcome:details && 'phase' in details && details.phase==='intent'?undefined:outcome,algorithm:'phone-v2',
    previous,planned,manual:s.manual_queue.length,
    track:target, current:s.current_id,direction:s.direction,rating,
    language:mobile.queueLanguage() ? s.language : undefined,
    current_key,track_key,
    ...(extended && {source_key:s.queueKey?.source,
      planned_keys:suggested.length && suggested.every(Boolean) ? suggested : undefined,
      track_ms:Number.isSafeInteger(duration) && duration>0 ? duration : undefined}),
    energy:kind === 'label' ? track.label ?? 'auto' : undefined,
    ambiences:kind === 'ambience' ? track.ambiences : undefined,
    satisfaction:review?.satisfaction,effort:review?.effort,corrections:review?.corrections,
    comment:review?.comment,
    automatic:s.automatic ?? 0,...details};
  const tx = (await db()).transaction(remote && kind!=='song_fit' ? ['events'] : ['state','events'],'readwrite');
  if (kind==='song_fit') {
    const state=tx.objectStore('state');
    const fits:Record<number,SongFit>=(await read(state.get(fitKey(s)))) ?? {};
    if (rating) fits[target!]=rating as SongFit; else delete fits[target!];
    state.put(fits,fitKey(s));
  }
  if (!remote && kind!=='song_fit') tx.objectStore('state').put(s,'local');
  tx.objectStore('events').add(event,id);
  await done(tx);
  schedule();
}

export function summary(s:Session) {
  const count = (action:string) => s.history.filter(h=>h.action===action).length;
  let streak=0, longestStreak=0;
  for (const entry of s.history) {
    streak=entry.action==='finished' ? streak+1 : 0;
    longestStreak=Math.max(longestStreak,streak);
  }
  return {coverage:coverage(s),reviews:s.reviews ?? [],current:{pass_number:s.pass_number,
    selections:s.history.length+Number(!!s.current_id),automatic:s.automatic ?? 0,
    completed:count('finished'),streak,longestStreak,
    skipped:count('skipped'),redirected:count('redirected')}};
}

export async function pending() {
  if (!mobile.identity()) return 0;
  return read((await db()).transaction('events').objectStore('events').count());
}

let timer:ReturnType<typeof setTimeout>|undefined;
let syncing = false;
let queued = false;
let delay = 3000;
let onChange:((count:number, status:string)=>void)|undefined;

function schedule(wait=800) {
  if (!onChange || !mobile.identity()) return;
  if (timer) clearTimeout(timer);
  timer=setTimeout(flush, wait);
}

function sendableEvents(store:IDBDatabase, allowComments:boolean, allowLanguage:boolean, allowSongFit:boolean):Promise<any[]> {
  return new Promise((resolve,reject) => {
    const events:any[]=[];
    const request=store.transaction('events').objectStore('events').openCursor();
    let bytes=0;
    request.onerror=()=>reject(request.error);
    request.onsuccess=()=>{
      const cursor=request.result;
      if (!cursor || events.length===100) {resolve(events);return;}
      const event=cursor.value;
      if ((allowComments || event.comment===undefined || event.comment===null) &&
          (allowLanguage || event.kind!=='language') && (allowSongFit || event.kind!=='song_fit')) {
        // A full batch of long multilingual comments can exceed the proxy's 512 KiB limit.
        bytes+=new TextEncoder().encode(JSON.stringify(event)).length+1;
        if (events.length && bytes>500_000) {resolve(events);return;}
        events.push(event);
      }
      cursor.continue();
    };
  });
}

async function flush() {
  const owner=mobile.identity()?.owner;
  if (!owner || !onChange) return;
  if (syncing) { queued=true; return; }
  syncing=true;
  try {
    const store=await db();
    while (mobile.identity()?.owner===owner) {
      const language=mobile.queueLanguage();
      const events=await sendableEvents(store,mobile.reviewComments(),language,mobile.songFit());
      if (!events.length) {
        const count=await pending();
        if (count) {
          onChange?.(count,'Datos guardados, esperando un receptor compatible.');
          return;
        }
        delay=3000;
        onChange?.(0,'Al día');
        return;
      }
      onChange?.(await pending(),mobile.canSync() ? 'Sincronizando…' : mobile.waitReason());
      if (!mobile.canSync()) return;
      const result=await mobile.upload(owner,language ? events : events.map(({language:_,...event})=>event));
      if (!onChange || mobile.identity()?.owner!==owner) return;
      if (!Array.isArray(result?.accepted) || result.accepted.length!==events.length ||
          !events.every((e,i)=>result.accepted[i]===e.id))
        throw new Error('Esperando confirmación.');
      const tx=store.transaction('events','readwrite');
      for (const event of events) tx.objectStore('events').delete(event.id);
      await done(tx);
    }
  } catch (e) {
    const message=e instanceof Error && /sesión|autorizó/.test(e.message) ?
      e.message : 'Guardado en el teléfono. Reintentando…';
    onChange?.(await pending().catch(()=>-1),message);
    if (mobile.canSync()) schedule(delay);
    delay=Math.min(300000,delay*2);
  } finally {
    syncing=false;
    if (queued) {queued=false; schedule();}
  }
}

export function watchSync(listener:(count:number,status:string)=>void) {
  onChange=listener;
  const wake=()=>schedule(50);
  const release=mobile.watchNetwork(wake);
  wake();
  return ()=>{
    onChange=undefined;
    if (timer) clearTimeout(timer);
    release();
  };
}
