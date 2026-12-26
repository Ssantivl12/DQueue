import {share,retrieve,sixHours,type LibraryState} from './libraryCache';
import {identity, scanPage, SpotifyError,canSync,waitReason,watchNetwork} from './androidSpotify';
import {fingerprints, index, normalizeISRC, resolveRecording, type Gap} from './phoneQueue';
import {catalog, missingSince, rememberMissing, queueResearch, nextScan, planScan, cache,cached,pruneCache,saveCounts,proposalConsent,proposalStats} from './phoneStore';

export type Omission={title:string;reason:string;url?:string};
type Song = {original?:string;added?:number;art?:string;album?:string;id:string; code:string|null; name:string;title:string;artist:string;uri:string|null; duration?:number};
type Source = {id:string; name:string; songs:Song[]; snapshot?:string; problem?:string};
type Recording = Song & {features:number; labeled:boolean; days:number; ref:string};
export type Report = Awaited<ReturnType<typeof scan>>;

function trackId(track:any):string {
  return /^[a-zA-Z0-9]{22}$/.test(track?.id) ? track.id :
    /^spotify:track:[a-zA-Z0-9]{22}$/.test(track?.uri) ? track.uri.slice(14) : '';
}

function summarize(songs:Recording[]) {
  return {total:songs.length, acoustic:songs.filter(t=>t.features>0).length,
    full:songs.filter(t=>t.features===3).length, labels:songs.filter(t=>t.labeled).length};
}

async function readAll(id:string, signal:AbortSignal, consume:(row:any)=>void, progress:(message:string)=>void,more?:()=>void,stop?:(items:any[],total?:number)=>boolean) {
  let offset=0, total:number|undefined;
  for (;;) {
    if (signal.aborted) throw new Error('Lectura cancelada.');
    const page = await scanPage(id,offset,signal).catch(async error=>{
      if (!(error instanceof SpotifyError) || error.status!==429 ||
          !(error.retryAfter>0 && error.retryAfter<=60) || signal.aborted) throw error;
      progress('Pausa de Spotify · '+Math.ceil(error.retryAfter)+' s');
      await new Promise<void>(resolve=>{
        const finish=()=>{clearTimeout(timer); signal.removeEventListener('abort',finish); resolve();};
        const timer=setTimeout(finish,Math.ceil(error.retryAfter)*1000);
        signal.addEventListener('abort',finish);
      });
      if (signal.aborted) throw error;
      return scanPage(id,offset,signal);
    });
    if (!Array.isArray(page?.items) || (page.offset!=null && page.offset!==offset))
      return 'Respuesta incompleta';
    if (total==null) total=page.total;
    if (total!==page.total) return 'La lista cambió durante la lectura';
    for (const row of page.items) consume(row);
    offset+=page.items.length;
    progress(offset+(total!=null?' de '+total:'')+' entradas');
    if (page.next===null) return total==null || offset===total ? undefined : 'Faltan entradas';
    if (!page.next || !page.items.length || (total!=null && offset>=total)) return 'Paginación incompleta';

    const next = new URL(page.next).searchParams.get('offset');
    if (next===null || Number(next)!==offset) return 'Paginación interrumpida';
    if (offset===page.items.length && stop?.(page.items,total)) return;
    more?.();
  }
}

type Batch=LibraryState & {head?:string;total?:number;songs:Song[];omitted?:Omission[];skipped:number;snapshot?:string;problem?:string};
type List={id:string;name:string;snapshot?:string};
type Preview=(batch:Batch)=>void;
const pending=new Map<string,{result:Promise<Batch>;batch:Batch;listeners:Set<(text:string)=>void>;previews:Set<Preview>}>();
export async function recentChanges(id:string) {
  const batch=await cached<Batch>(id).catch(()=>undefined);
  const owner=identity()?.owner;
  if (!batch && owner && canSync()) {
    const remote=await retrieve<Batch>(owner,id).catch(()=>undefined);
    const history=remote?.batch?.history ?? remote?.map?.history;
    if (history) return {history,pending:false};
  }
  return {history:batch?.history,pending:!batch?.version};
}
export const recentLists=()=>cached<List[]>('lists');
let notifyLists:((lists:List[])=>void)|undefined;
export let updateLibrary:((lists?:List[]|true)=>void)|undefined;

async function tracksFor(id:string,snapshot:string|undefined,signal:AbortSignal,progress:(s:string)=>void,
  reuse=false,preview?:Preview) {
  const owner=identity()?.owner;
  if (!owner || signal.aborted) throw new Error('Lectura cancelada.');
  const key=owner+'|'+id+'|'+(snapshot ?? '');
  const running=pending.get(key);
  if (running) {
    running.listeners.add(progress);
    if (preview) {
      if (running.batch.songs.some(t=>t.uri) && !running.batch.until) preview(running.batch);
      else running.previews.add(preview);
    }
    try {return await running.result;} finally {
      running.listeners.delete(progress);
      if (preview) running.previews.delete(preview);
    }
  }
  const listeners=new Set([progress]);
  const batch:Batch={songs:[],skipped:0,snapshot,omitted:[]};
  const previews=new Set<Preview>(preview ? [preview] : []);
  async function load() {
    const local=await cached<Batch>(id).catch(()=>undefined);
    const remote=await retrieve<Batch>(owner!,id,local).catch(()=>undefined);
    if (signal.aborted || owner!==identity()?.owner) throw new Error('Lectura cancelada.');
    const prior=remote?.batch;
    const now=Date.now();
    if (reuse && prior && (id==='saved' ? (prior.until ?? 0)>now :
        !!snapshot && prior.snapshot===snapshot)) {
      await cache(id,prior).catch(()=>{});
      return prior;
    }
    const probe=reuse && id==='saved' && prior?.history && (prior.full ?? 0)+4*sixHours>now ? prior : undefined;
    let uncertain=false,unchanged=false;
    const seen=new Set<string>();
    const problem=await readAll(id,signal,row=>{
      const t=row?.item ?? row?.track;
      const title=String(t?.name || 'Entrada '+(batch.skipped+batch.songs.length+1)).slice(0,300);
      const skip=(reason:string)=>{batch.skipped++;batch.omitted!.push({title,reason});};
      if (!t) {uncertain=true; return skip('Spotify no devolvió la pista');}
      if (t.is_local || row.is_local || String(t.uri).startsWith('spotify:local:')) return skip('Archivo local');
      if (t.type && t.type!=='track') return skip(t.type==='episode'?'Episodio':'Otro tipo de contenido');
      const track=trackId(t), code=normalizeISRC(t.external_ids?.isrc);
      const original=trackId(t.linked_from) || track;
      if (!track || (id==='saved' && seen.has(original))) uncertain=true;
      seen.add(original);
      if (!track && !code) return skip('Falta el identificador de Spotify');
      const artist=t.artists?.map((a:{name:string})=>a.name).join(', ').slice(0,300) || '';
      const uri=t.is_playable!==false && track ? 'spotify:track:'+track : null;
      if (!uri) {
        const reasons:Record<string,string>={market:'Restricción de región',product:'Restricción de cuenta',explicit:'Filtro de contenido explícito'};
        const reason=!track ? 'Falta el identificador de Spotify' :
          Object.prototype.hasOwnProperty.call(reasons,t.restrictions?.reason) ? reasons[t.restrictions.reason] : 'Spotify marca esta versión como no reproducible';
        batch.omitted!.push({title,reason,url:track?'https://open.spotify.com/track/'+track:undefined});
      }
      const image=t.album?.images?.at(-1)?.url;
      const art=typeof image==='string' && /^https:\/\/i\.scdn\.co\/image\/[a-zA-Z0-9]+$/.test(image) ? image : undefined;
      const album=String(t.album?.name ?? '').slice(0,180);
      const duration=Number.isSafeInteger(t.duration_ms) && t.duration_ms>0 && t.duration_ms<=86400000 ? t.duration_ms : undefined;
      const added=Date.parse(row.added_at);
      batch.songs.push({id:track,original:original!==track ? original : undefined,
        added:Number.isFinite(added)?added:undefined,code,title,artist,uri,duration,album,art,name:title+(artist?' · '+artist:'')});
    },s=>{
      listeners.forEach(fn=>fn(s));
    },()=>{
      if (previews.size && batch.songs.some(t=>t.uri)) {
        previews.forEach(fn=>fn(batch));
        previews.clear();
      }
    },(items,total)=>{
      if (id!=='saved') return false;
      batch.total=total;
      batch.head=JSON.stringify(items.map(row=>{
        const song=row?.item ?? row?.track;
        return [trackId(song),row?.added_at,song?.is_playable,song?.restrictions?.reason];
      }));
      unchanged=!!probe && total!=null && total===probe.total && batch.head===probe.head && !uncertain;
      return unchanged;
    });
    if (signal.aborted || owner!==identity()?.owner) throw new Error('Lectura cancelada.');
    if (unchanged && probe) {
      const hit={...probe,until:Math.min(Date.now()+sixHours,probe.full!+4*sixHours)};
      await cache(id,hit).catch(()=>{});
      return hit;
    }
    batch.problem=problem;
    if (!problem) {
      batch.until=Date.now()+sixHours;
      if (remote && !uncertain) {
        try {
          if (!await share(owner!,id,batch,remote,signal)) {
            const latest=await retrieve<Batch>(owner!,id);
            if (latest?.batch && !signal.aborted && owner===identity()?.owner) {
              await cache(id,latest.batch).catch(()=>{});
              return latest.batch;
            }
            throw new Error('Actualización pendiente.');
          }
        } catch {
          batch.history=prior?.history;
          batch.version=undefined;
          batch.revision=undefined;
        }
      } else batch.history=prior?.history ?? local?.history;
      if (signal.aborted || owner!==identity()?.owner) throw new Error('Lectura cancelada.');
      await cache(id,batch).catch(()=>{});
    }
    return batch;
  }
  const result=load().catch(async error=>{
    if (error instanceof SpotifyError && [403,404].includes(error.status) && owner===identity()?.owner)
      await cache(id,null).catch(()=>{});
    throw error;
  }).finally(()=>pending.delete(key));
  pending.set(key,{result,listeners,batch,previews});
  return result;
}

let updating:string|undefined;
export async function syncSaved(owner:string,revision:string) {
  if (updating || !canSync()) return;
  updating=revision;
  try {
    const hit=await cached<Batch>('saved');
    if (!hit || hit.revision===revision || pending.has(owner+'|saved|')) return;
    const remote=await retrieve<Batch>(owner,'saved');
    if (remote?.batch?.revision===revision && owner===identity()?.owner &&
      (await cached<Batch>('saved'))?.revision===hit.revision) {
      await cache('saved',remote.batch);
    }
  } finally {updating=undefined;}
}

export async function warmSaved(signal:AbortSignal, progress:(text:string)=>void, force=false) {
  const hit=await cached<Batch>('saved').catch(()=>undefined);
  if (!force && (hit?.version || hit?.history) && (hit?.until ?? 0)>Date.now()) return;
  const batch=await tracksFor('saved',undefined,signal,progress,!force);
  if (batch.problem) throw new Error(batch.problem);
}

export async function openMusic(choice:List|undefined,progress:(s:string)=>void,signal:AbortSignal,
  fresh:false|'remote'|'spotify'=false,preview?:(music:ReturnType<typeof toMusic>)=>void) {
  const owner=identity()?.owner;
  const id=choice?.id ?? 'saved';
  progress('Abriendo tu música…');
  const hit=fresh ? undefined : await cached<Batch>(id).catch(()=>undefined);
  let batch=hit;
  if (!hit && !canSync()) throw new Error(waitReason()+'. Esta lista todavía no está guardada. Revisa Sincronización.');
  if (!hit || (canSync() && choice?.snapshot && choice.snapshot!==hit.snapshot)) {
    progress('Cargando desde Spotify…');
    batch=await tracksFor(id,choice?.snapshot,signal,progress,fresh!=='spotify',
      preview ? partial=>preview(toMusic(partial)) : undefined);
  }
  if (!batch || batch.problem) throw new Error('La lista cambió durante la lectura. Actualiza e inténtalo de nuevo.');
  if (signal.aborted || owner!==identity()?.owner) throw new Error('Lectura cancelada.');
  progress('Preparando tu cola…');
  const known=batch.songs.some(t=>!t.code) ? await cached<Map<string,string>>('codes').catch(()=>undefined) : undefined;
  return toMusic(batch,known);
}

function toMusic(batch:Batch,known?:Map<string,string>) {
  const tracks=batch.songs.flatMap(t=>t.uri ? [{
    art:t.art,album:t.album,title:t.title,artist:t.artist || 'Desconocido',recording_id:t.code ?? known?.get(t.id) ?? null,spotify_uri:t.uri,
    tags:[], tempo:null,loudness:null,audio_url:null,source_url:null,license:null,seconds:t.duration ? Math.round(t.duration/1000) : null,
  }]:[]);
  return {tracks,omitted:batch.omitted ?? [],unavailable:batch.skipped+batch.songs.length-tracks.length};
}

async function dateGaps(owner:string, gaps:Recording[], complete:boolean, signal:AbortSignal) {
  const previous=await missingSince();
  const times=complete ? new Map<string,number>() : new Map(previous);
  const now=Date.now();
  const localKeys=await fingerprints(gaps.map(song=>song.code ?? song.id),signal,owner);
  for (const song of gaps) {
    const key=btoa(String.fromCharCode(...localKeys.get(song.code ?? song.id)!.match(/../g)!.map(pair=>parseInt(pair,16))));
    const since=Math.min(previous.get(key) ?? now,now);
    song.days=Math.floor((now-since)/86400000);
    times.set(key,since);
  }
  if (!signal.aborted && identity()?.owner===owner) await rememberMissing(times);
}

async function restoreProposals(signal:AbortSignal) {
  const owner=identity()?.owner;
  if (!owner || !await proposalConsent() || (await proposalStats()).eligible!==undefined) return;
  const lists=await recentLists();
  const ids=['saved',...(lists ?? []).map(list=>list.id)];
  const songs=new Map<string,number>();
  let incomplete=!lists;
  for (const id of ids) {
    if (signal.aborted || identity()?.owner!==owner) return;
    const batch=await cached<Batch>(id);
    if (!batch) { incomplete=true; continue; }
    for (const song of batch.songs) {
      if (song.code && song.duration && !songs.has(song.code)) songs.set(song.code,song.duration);
      if (song.code && !song.duration) incomplete=true;
    }
  }
  if (songs.size) {
    const [keys,bytes,updates]=await Promise.all([fingerprints([...songs.keys()],signal),index(),catalog()]);
    const gaps:Gap[]=[], proposals=new Map<string,{isrc:string;duration_ms:number}>();
    for (const [isrc,duration_ms] of songs) {
      const {gap}=resolveRecording(bytes,isrc,keys.get(isrc),updates);
      if (gap) {
        gaps.push(gap);
        proposals.set(gap.key,{isrc,duration_ms});
      }
    }
    if (!signal.aborted && identity()?.owner===owner) await queueResearch(gaps,proposals);
  }
  if (incomplete && !signal.aborted && identity()?.owner===owner && await proposalConsent()) await planScan(0);
}

async function scan(signal:AbortSignal, progress:(text:string)=>void, incremental:boolean, supplied?:List[]) {
  const owner=identity()?.owner;
  if (!owner) throw new Error('Inicia sesión en Spotify.');
  progress('Abriendo el catálogo local…');
  const ready=index().catch(()=>null);
  const sources:Source[]=[{id:'saved',name:'Canciones que te gustan',songs:[]}];
  const lists=new Set<string>(), codes=new Map<string,string>();
  let retryMs=0, skipped=0, occurrences=0, invalidLists=0;
  let stopped='', listProblem:string|undefined;

  async function collect(id:string, label:string, consume:(row:any)=>void) {
    progress(label+'…');
    try {
      return await readAll(id,signal,consume,message=>progress(label+' · '+message));
    } catch (error) { return problemFor(error); }
  }
  function problemFor(error:unknown) {
      if (signal.aborted) throw new Error('Lectura cancelada.');
      if (error instanceof SpotifyError && [403,404].includes(error.status))
        return error.status===403 ? 'Sin permiso' : 'No disponible';
      if (error instanceof SpotifyError && error.status===429 && Number.isFinite(error.retryAfter))
        retryMs=error.retryAfter*1000;
      stopped=error instanceof SpotifyError ? error.message : 'Lectura interrumpida. Revisa tu conexión.';
      return 'Lectura interrumpida';
  }

  function addList(row:any) {
    if (!/^[a-zA-Z0-9]{22}$/.test(row?.id)) { invalidLists++; return; }
    if (lists.has(row.id)) { invalidLists++; return; }
    lists.add(row.id);
    sources.push({id:row.id,snapshot:typeof row.snapshot_id==='string' ? row.snapshot_id : undefined,name:String(row.name || 'Sin título').slice(0,200),songs:[]});
  }
  if (supplied) for (const row of supplied) addList({...row,snapshot_id:row.snapshot});
  else listProblem=await collect('lists','Buscando playlists',addList);
  const choices=sources.slice(1).map(({id,name,snapshot})=>({id,name,snapshot}));
  if (!signal.aborted && identity()?.owner===owner && !listProblem) {
    notifyLists?.(choices);
    await cache('lists',choices).catch(()=>{});
    await pruneCache(new Set(['lists','saved','codes',...lists])).catch(()=>{});
  }
  const allowShared=!supplied && (incremental || !(await nextScan()));
  let unchanged=0;
  for (const [i,source] of sources.entries()) {
    if (signal.aborted) throw new Error('Lectura cancelada.');
    if (stopped) {source.problem='Sin leer';continue;}
    const label=(i+1)+' de '+sources.length+' · '+source.name;
    progress(label);
    try {
      const hit=incremental && source.snapshot ? await cached<Batch>(source.id).catch(()=>undefined) : undefined;
      const reuse=hit?.version && source.snapshot===hit.snapshot;
      const batch=reuse ? hit : await tracksFor(source.id,source.snapshot,signal,msg=>progress(label+' · '+msg),
        allowShared);
      if (reuse) unchanged++;
      source.songs=batch.songs;
      source.problem=batch.problem;
      skipped+=batch.skipped;
      occurrences+=batch.songs.length;
      for (const t of batch.songs) if (t.id && t.code) codes.set(t.id,t.code);
    } catch(error) {source.problem=problemFor(error);}
  }

  progress('Comprobando grabaciones…');
  const bytes=await ready;
  if (!bytes) throw new Error('No se pudo abrir el catálogo local.');
  const aliases=new Map<string,string>();
  for (const source of sources) for (const t of source.songs) {
    if (!t.code && codes.has(t.id)) aliases.set(t.id,codes.get(t.id)!);
  }
  if (!canSync()) throw new Error(waitReason());
  if (!stopped && !listProblem) await cache('codes',aliases).catch(()=>{});
  const updates=await catalog();
  const keys=await fingerprints(sources.flatMap(s=>s.songs.map(t=>t.code ?? codes.get(t.id) ?? t.id)),signal);
  const requests:Gap[]=[];
  const proposals=new Map<string,{isrc:string;duration_ms:number}>();
  const unique=new Map<string,Recording>();
  const breakdown=sources.map(source=>{
    const local=new Set<Recording>();
    for (const song of source.songs) {
      const code=song.code ?? codes.get(song.id) ?? null;
      const key=code ?? song.id;
      let record=unique.get(key);
      if (!record) {
        const ref=keys.get(key)!;
        const {gap,hit}=resolveRecording(bytes,code,ref,updates);
        if (gap) requests.push(gap);
        const features=hit ? [hit.tempo,hit.ab_loudness,hit.onset_rate].filter(v=>v!=null).length : 0;
        record={...song,code,ref,features,labeled:!!hit?.tags.length,days:0};
        unique.set(key,record);
      }
      if (song.code && song.duration && (record.features<3 || !record.labeled) && !proposals.has(record.ref))
        proposals.set(record.ref,{isrc:song.code,duration_ms:song.duration});
      local.add(record);
    }
    return {name:source.name,problem:source.problem,...summarize([...local])};
  });
  const songs=[...unique.values()];
  const complete=!invalidLists && !listProblem && !breakdown.some(row=>row.problem);
  const missing=songs.filter(t=>!t.features);
  progress('Revisando pendientes…');
  let warning='';
  try { await dateGaps(owner,missing,complete,signal); }
  catch { warning='No se pudo guardar la antigüedad de los pendientes en este teléfono.'; }
  if (signal.aborted || owner!==identity()?.owner) throw new Error('Lectura cancelada.');
  if (songs.length || complete) {
    try {
      const totals=summarize(songs);
      const read=breakdown.slice(1).filter(row=>!row.problem).length;
      await saveCounts({...totals,duplicates:occurrences-songs.length,skipped,lists:lists.size,read,complete,measured:Date.now()});
      await queueResearch(requests,proposals);
    }
    catch { warning+=' No se pudieron guardar los pendientes para sincronizar.'; }
  }
  return {...summarize(songs), duplicates:occurrences-songs.length, skipped,
    noCode:songs.filter(t=>!t.code).length, missing:missing.sort((a,b)=>b.days-a.days),
    partial:songs.filter(t=>t.features>0 && t.features<3),
    unchanged,unlabeled:songs.filter(t=>!t.labeled), complete, stopped, retryMs, warning, listProblem, invalidLists, breakdown};
}


let currentRead:{incremental:boolean;controller:AbortController; result:Promise<Report>; listeners:Set<(text:string)=>void>}|undefined;

export async function measureLibrary(signal:AbortSignal, progress:(text:string)=>void,incremental=false,supplied?:List[]):Promise<Report> {
  if (!canSync()) throw new Error(waitReason()+'. Se actualizará automáticamente al recuperar la conexión permitida.');
  if (!incremental && currentRead?.incremental) {
    currentRead.controller.abort();
    await currentRead.result.catch(()=>{});
  }
  if (signal.aborted) throw new Error('Lectura cancelada.');
  if (!currentRead) {
    const controller=new AbortController(), listeners=new Set<(text:string)=>void>();
    const result=scan(controller.signal,text=>listeners.forEach(fn=>fn(text)),incremental,supplied).then(async report=>{
      const delay=report.stopped || report.warning || report.listProblem ? 15*60000 : 6*3600000;
      if (!controller.signal.aborted) {
        const planned=Date.now()+Math.max(delay,report.retryMs);
        await planScan(planned);
      }
      return report;
    }).finally(()=>{currentRead=undefined;});
    currentRead={incremental,controller,result,listeners};
  }
  const job=currentRead;
  job.listeners.add(progress);
  progress('Revisando la biblioteca…');
  const cancel=()=>job.controller.abort();
  signal.addEventListener('abort',cancel);
  return job.result.finally(()=>{job.listeners.delete(progress); signal.removeEventListener('abort',cancel);});
}

export function watchLibrary(notify:(text:string)=>void,onLists:(lists:List[],fresh:boolean)=>void) {
  const owner=identity()?.owner;
  const stop=new AbortController();
  let timer:ReturnType<typeof setTimeout>,checking=false,retryAt=0;
  const current=()=>!stop.signal.aborted && !!owner && identity()?.owner===owner;
  let fresh=false;
  notifyLists=lists=>{if (current()) {fresh=true;onLists(lists,true);}};
  const localLists=recentLists().catch(()=>undefined);
  localLists.then(lists=>{if (lists && current() && !fresh) onLists(lists,false);});
  function schedule(wait:number) {
    clearTimeout(timer);
    if (current()) timer=setTimeout(()=>check(),Math.min(86400000,Math.max(wait,500)));
  }
  function wake() {
    clearTimeout(timer);
    if (canSync()) timer=setTimeout(()=>check(),250);
    else {
      currentRead?.controller.abort();
      if (current()) notify(waitReason()+' · Se usará la biblioteca local');
    }
  }
  let rescan=false;
  updateLibrary=lists=>{
    if (!lists && checking) { rescan=true;return; }
    void check(!!lists,lists===true?undefined:lists);
  };
  async function check(trigger=false,supplied?:List[]) {
    if (!current() || checking || document.hidden) return;
    if (!canSync()) { notify(waitReason()+' · Se usará la biblioteca local'); return; }
    checking=true;
    let wait=900000;
    try {
      await restoreProposals(stop.signal);
      const due=await nextScan();
      if (!current()) return;
      if (retryAt>Date.now()) {
        wait=retryAt-Date.now();
        notify('Pausa de Spotify · Reintento a las '+new Date(retryAt).toLocaleTimeString('es'));
        return;
      }
      if (!trigger && due>Date.now() && (fresh || await localLists) && (await cached<Batch>('saved'))?.version) {
        wait=due-Date.now();
        notify('Próxima revisión automática · '+new Date(due).toLocaleString('es'));
        return;
      }
      const result=await measureLibrary(stop.signal,text=>{ if(current()) notify(text); },due>0,supplied);
      if (!current()) return;
      retryAt=Date.now()+result.retryMs;
      wait=(await nextScan())-Date.now();
      notify((result.complete?'Biblioteca revisada':'Lectura parcial')+(' · '+result.total+' únicas · '+result.acoustic+' con acústica · '+result.labels+' con ánimo')+
        (result.warning ? ' · '+result.warning : ''));
    } catch {
      if (current()) notify(canSync()?'Revisión pendiente · reintento automático':waitReason()+' · Se usará la biblioteca local');
    } finally {
      checking=false;
      if (rescan && current()) {
        rescan=false;
        schedule(500);
      } else if (canSync()) schedule(wait);
    }
  }
  const release=watchNetwork(wake);
  wake();
  return ()=>{
    notifyLists=undefined;updateLibrary=undefined;
    stop.abort();
    clearTimeout(timer);
    release();
  };
}
