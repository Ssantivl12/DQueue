import {affectDistance,baseline,personalize,type Dimensions,type Evidence} from './emotion';
import type {Playlist, Session, Track} from './App';

const axes=['aggressive','happy','party','relaxed','sad'];
const moods = ['acoustic','aggressive','electronic','happy','party','relaxed','sad'];
const titles = ['Acústica','Agresiva','Electrónica','Alegre','Fiesta','Relajada','Triste'];
export function labelText(t:Track) {
  const tags=t.tags.map(tag=>titles[moods.indexOf(tag.replace(/^mood_/,''))] ?? tag.replace(/^mood_/,'').replace(/_/g,' '));
  const context=t.genreContext;
  if (context) tags.push((context.weight<=0.3?'Lanzamiento · ':'Género orientativo · ')+context.genres.join(', '));
  return tags.join(' · ');
}

export function normalizeISRC(value:unknown) {
  if (typeof value!=='string') return null;
  const code=value.trim().toUpperCase();
  if (/^[A-Z]{2}-[A-Z0-9]{3}-\d{2}-\d{5}$/.test(code)) return code.replace(/-/g,'');
  return /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(code) ? code : null;
}
let catalog: Promise<Uint8Array> | undefined;
export let indexReady=false;

export async function index() {
  if (!catalog) catalog = fetch('/catalog.bin').then(async r => {
    if (!r.ok) throw new Error('Falta el catálogo de la APK.');
    const bytes = new Uint8Array(await r.arrayBuffer());
    if (!bytes.length || bytes.length % 21) throw new Error('Catálogo incompleto.');
    indexReady=true;
    return bytes;
  }).catch(error=>{catalog=undefined; throw error;});
  return catalog;
}

function locate(bytes:Uint8Array,isrc:string,width:number) {
  if (!/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(isrc)) return;
  let lo = 0, hi = bytes.length / width;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1, p = mid * width;
    let cmp = 0;
    for (let i=0; i<12 && !cmp; i++) cmp = bytes[p+i] - isrc.charCodeAt(i);
    if (cmp < 0) lo = mid + 1;
    else if (cmp > 0) hi = mid;
    else return p;
  }
}

// Separate, optional index: a missing language must never disable ordinary playback.
let languages:Uint8Array|undefined;
let loadingLanguages:Promise<void>|undefined;
export function loadLanguages() {
  return loadingLanguages ??= fetch('/assets/languages-20261210.bin').then(async response=>{
    if (!response.ok) throw new Error();
    const bytes=new Uint8Array(await response.arrayBuffer());
    if (!bytes.length || bytes.length%14) throw new Error();
    languages=bytes;
  }).catch(()=>{
    loadingLanguages=undefined;
    throw new Error('No se pudo cargar el índice de idiomas. Vuelve a intentarlo.');
  });
}

export function trackLanguage(track:Track,bytes=languages) {
  if (track.language) return track.language;
  const code=bytes && normalizeISRC(track.recording_id);
  if (!bytes || !code) return;
  const p=locate(bytes,code,14);
  if (p===undefined) return;
  const lang=String.fromCharCode(bytes[p+12],bytes[p+13]);
  return /^[a-z]{2}$/.test(lang) ? lang : undefined;
}

export function lookup(bytes: Uint8Array, isrc: string) {
  const p=locate(bytes,isrc,21);
  if (p!==undefined) return {
      scores:Object.fromEntries(axes.flatMap((name,i)=>bytes[p+16+i] ? [[name,(bytes[p+16+i]-1)/254]] : [])) as Record<string,number>,
      tempo:bytes[p+12] || null,
      ab_loudness:bytes[p+13] ? (bytes[p+13]-1)/254 : null,
      onset_rate:bytes[p+14] ? (bytes[p+14]-1)/10 : null,
      tags:moods.filter((_,bit) => bytes[p+15] & (1 << bit)).map(name => 'mood_'+name),
  };
}

export function uid() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2,'0')).join('');
}

export type Patch=Dimensions & {tempo?:number;ab_loudness?:number;onset_rate?:number;tags?:string[]};
export type GenreContext={genres:string[];weight:number};
export type Catalog={patches:Map<string,Patch>;owner:string;personal:Map<string,Evidence>;
  context?:Record<string,GenreContext>};
export function validContext(snapshot:{version:string;items:Record<string,GenreContext>}) {
  return snapshot && typeof snapshot.version==='string' && /^(?:[0-9a-f]{64})?$/.test(snapshot.version)
    && snapshot.items && typeof snapshot.items==='object' && !Array.isArray(snapshot.items)
    && (snapshot.version!=='' || !Object.keys(snapshot.items).length)
    && Object.entries(snapshot.items).every(([key,c])=>/^[0-9a-f]{64}$/.test(key) &&
      c && typeof c.weight==='number' && c.weight>=0.1 && c.weight<=1 &&
      Array.isArray(c.genres) && c.genres.length>0 && c.genres.length<=8 &&
      c.genres.every(g=>typeof g==='string' && !!g.trim() && g.length<=64));
}
export type Gap={key:string;coded:boolean;missing:number};

export function validatePatch(p:Patch) {
  const inRange=(v:number|undefined, min:number,max:number)=>v===undefined ||
    (typeof v==='number' && Number.isFinite(v) && v>=min && v<=max);
  return !!p && typeof p==='object' && !Array.isArray(p) &&
    Object.keys(p).every(k=>['tempo','ab_loudness','onset_rate','tags','scores','valence','arousal'].includes(k)) &&
    inRange(p.valence,0,1) && inRange(p.arousal,0,1) &&
    (p.scores===undefined || (p.scores && typeof p.scores==='object' && !Array.isArray(p.scores) &&
      Object.keys(p.scores).length<=12 && Object.entries(p.scores).every(([k,v])=>
        /^[a-záéíóúüñ][a-záéíóúüñ0-9_]{1,31}$/.test(k) && inRange(v,0,1)))) &&
    inRange(p.tempo,Number.MIN_VALUE,400) && inRange(p.ab_loudness,0,1) && inRange(p.onset_rate,0,100) &&
    (p.tags===undefined || (Array.isArray(p.tags) && p.tags.length>0 && p.tags.length<=12 &&
      p.tags.every(t=>typeof t==='string' && /^[a-záéíóúüñ][a-záéíóúüñ0-9_]{1,31}$/.test(t)) && new Set(p.tags).size===p.tags.length));
}

const hashCache=new Map<string,string>();
export async function fingerprints(refs:string[], signal?:AbortSignal, namespace='recordings-v1') {
  const out=new Map<string,string>(),encoder=new TextEncoder();
  const ids=[...new Set(refs)];
  for (let i=0;i<ids.length;i+=64) {
    if (signal?.aborted) throw new Error('Lectura cancelada.');
    await Promise.all(ids.slice(i,i+64).map(async ref=>{
      const key=namespace+'|'+ref;
      let result=hashCache.get(key);
      if (!result) {
        const hash=await crypto.subtle.digest('SHA-256',encoder.encode(key));
        result=Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
        if (hashCache.size>=40000) hashCache.clear();
        hashCache.set(key,result);
      }
      out.set(ref,result);
    }));
  }
  return out;
}

export function resolveRecording(bytes:Uint8Array,code:string|null,key:string|undefined,catalog?:Catalog) {
  const base=code ? lookup(bytes,code) : undefined;
  const patch=key ? catalog?.patches.get(key) : undefined;
  const missing=(base?.tempo==null ? 1 : 0) | (base?.ab_loudness==null ? 2 : 0) |
    (base?.onset_rate==null ? 4 : 0) | (!base?.tags.length ? 8 : 0);
  const gap=key && missing ? {key,coded:!!code,missing} : undefined;
  const hit=patch ? {
    scores:patch.scores ?? (patch.tags ? {} : base?.scores),valence:patch.valence,arousal:patch.arousal,
    tempo:patch.tempo ?? base?.tempo ?? null, ab_loudness:patch.ab_loudness ?? base?.ab_loudness ?? null,
    onset_rate:patch.onset_rate ?? base?.onset_rate ?? null,
    tags:patch.tags?.map(tag=>'mood_'+tag) ?? base?.tags ?? [],
  } : base;
  const complete=hit?.tempo!=null && hit.ab_loudness!=null && hit.onset_rate!=null && hit.tags.length;
  return {gap:complete ? undefined : gap,hit,base:hit ? baseline(hit) : {}};
}

export async function create(playlist:Playlist,catalog?:Catalog,enqueue?:(gaps:Gap[])=>Promise<void>):Promise<Session> {
  const bytes = playlist.tracks.some(t => t.spotify_uri)
    ? await index().catch(()=>null) : null;
  const ref=(t:Playlist['tracks'][number])=>normalizeISRC(t.recording_id) ?? t.spotify_uri?.slice(14) ?? '';
  const keys=catalog && bytes
    ? await fingerprints(playlist.tracks.filter(t=>t.spotify_uri).map(ref)) : undefined;
  const personalKeys=keys && catalog ? await fingerprints([...keys.values()],undefined,catalog.owner) : undefined;
  const gaps=new Map<string,Gap>();
  const result:Session={
    id:uid(), title:playlist.title, revision:0, pass_number:1, current_id:null,
    tracks:playlist.tracks.map((t,i) => {
      const track={...t,id:i+1};
      if (!track.spotify_uri) return track;
      const code=normalizeISRC(track.recording_id);
      const key=keys?.get(ref(t)), privateKey=key && personalKeys?.get(key);
      const {gap,hit,base}=bytes ? resolveRecording(bytes,code,key,catalog) : {gap:undefined,hit:undefined,base:{}};
      const emotion=personalize(base,privateKey ? catalog?.personal.get(privateKey) : undefined);
      if (gap) gaps.set(gap.key,gap);
      return {...track,recording_id:code,recordingKey:key,privateKey,emotion,...hit,
        genreContext:key && code ? catalog?.context?.[key] : undefined,link:!bytes ? 'unavailable'
        : !hit ? (code?'unknown':'missing') : hit.tags.length ? 'labeled' : 'features'} as Track;
    }),
    manual_queue:[], upcoming:[], direction:'seguir', history:[],
  };
  if (gaps.size && enqueue) await enqueue([...gaps.values()]);
  return result;
}

export function refreshTracks(session:Session,bytes:Uint8Array,catalog:Catalog):Session {
  const tracks=session.tracks.map(t=>{
    if (!t.spotify_uri || !t.recordingKey) return t.privateKey ?
      {...t,emotion:personalize(t.emotion?.base ?? {},catalog.personal.get(t.privateKey))} : t;
    const {hit,base}=resolveRecording(bytes,t.recording_id ?? null,t.recordingKey,catalog);
    const cleared={tags:[],tempo:null,ab_loudness:null,onset_rate:null};
    return {...t,genreContext:t.recording_id ? catalog.context?.[t.recordingKey] : undefined,
      emotion:personalize(base,t.privateKey ? catalog.personal.get(t.privateKey) : undefined),...(hit ?? cleared),link:hit ? (hit.tags.length?'labeled':'features')
      : t.recording_id?'unknown':'missing'} as Track;
  });
  return {...session,tracks};
}

export function respond(session:Session,key:string,stats?:Evidence) {
  const tracks=session.tracks.map(t=>t.privateKey===key
    ? {...t,emotion:personalize(t.emotion?.base ?? {},stats)} : t);
  const next={...session,tracks};
  fill(next);
  return next;
}

export function energy(t:Track): number|null {
  if (t.label) return t.label === 'energia' ? 1 : -1;
  const activation=t.emotion?.mine.arousal;
  if (activation!=null) return 2*activation-1;
  if (t.localEnergy != null) return t.localEnergy;
  const calm = t.tags.includes('mood_relaxed');
  const high = t.tags.includes('mood_aggressive') || t.tags.includes('mood_party');
  if (calm !== high) return high ? 1 : -1;
  if (t.ab_loudness == null || t.onset_rate == null) return null;
  return 0.7*(t.ab_loudness-0.5) + 0.3*(Math.min(t.onset_rate/6,1)-0.5);
}

function measurementMask(t:Track) {
  return (Number(t.emotion?.mine.valence!=null)<<5) | (Number(t.emotion?.mine.arousal!=null)<<6) | Number(!!t.tags.length) | (Number(t.tempo != null)<<1) | (Number(t.loudness != null)<<2)
    | (Number(t.ab_loudness != null)<<3) | (Number(t.onset_rate != null)<<4);
}

function mask(t:Track) {
  return (Number(!!t.genreContext)<<7) | measurementMask(t);
}

function edge(a:Track,b:Track) {
  let cost = 0.7, weight = 0;
  function add(w:number, delta:number) {
    cost += w * (Math.min(1,Math.abs(delta))-0.7);
    weight += w;
  }
  const mood=affectDistance(a.emotion?.mine,b.emotion?.mine);
  if (a.tags.length && b.tags.length) {
    const shared = a.tags.filter(name => b.tags.includes(name)).length;
    // When labels no longer overlap, use the measured distance instead of
    // treating every change of label as the largest possible jump.
    if (shared || mood==null) add(0.62,1-shared/(a.tags.length+b.tags.length-shared));
  }
  if (a.tempo != null && b.tempo != null) add(0.28,(a.tempo-b.tempo)/90);
  if (a.loudness != null && b.loudness != null) add(0.10,(a.loudness-b.loudness)/20);
  else if (a.ab_loudness != null && b.ab_loudness != null) add(0.07,(a.ab_loudness-b.ab_loudness)/0.6);
  if (a.onset_rate != null && b.onset_rate != null) add(Math.min(0.03,1-weight),(a.onset_rate-b.onset_rate)/6);
  if (mood!=null) cost=.65*cost+.35*mood;
  // A documented match is weak evidence. Different taxonomies or missing
  // genres are inconclusive. Never infer mood or energy from this context.
  const x=a.genreContext,y=b.genreContext;
  if (x && y && x.genres.some(g=>y.genres.includes(g))) {
    cost *= 1-(weight || mood!=null ? 0.04 : 0.12)*Math.min(x.weight,y.weight);
  }
  if (a.label || b.label) {
    const x = energy(a), y = energy(b);
    if (x != null && y != null) cost = 0.75*cost+0.125*Math.abs(x-y);
  }
  if (a.ambiences?.length && b.ambiences?.length)
    cost = 0.6*cost + (a.ambiences.some(name => b.ambiences!.includes(name)) ? 0 : 0.4);
  return cost;
}

export function neighbors(s:Session, t:Track) {
  return {occurrence_id:t.id, energy_estimate:energy(t), energy_label:t.label ?? null,
    ambiences:t.ambiences ?? [],
    neighbors:s.tracks.filter(b => b.id !== t.id && ((mask(b) & mask(t)) ||
      (t.ambiences?.length && b.ambiences?.length) ||
      ((t.label || b.label) && energy(t) != null && energy(b) != null)))
      .map(b => ({id:b.id,distance:edge(t,b)})).sort((a,b) => a.distance-b.distance).slice(0,5)};
}

// Keep the order reproducible across devices and independent of Spotify pagination.
function hash(text:string,value=0) {
  for (const c of text) value=(Math.imul(value,31)+c.charCodeAt(0))|0;
  return value;
}

function rank(seed:number,track:Track) {
  let value=hash(track.spotify_uri ?? String(track.id),seed);
  value=Math.imul(value^(value>>>16),0x45d9f3b);
  return (value^(value>>>16))>>>0;
}

function credits(t:Track) {
  return t.artist.toLowerCase().split(', ').filter(a=>a && a!=='desconocido');
}

export function replan(s:Session,tracks=s.tracks) {
  const next={...s,tracks};
  if (s.current_id || s.manual_queue.length) fill(next);
  return next;
}

// Reserve explicit choices first. Two playlist positions can identify the
// same recording even when the provider gives the releases different URIs.
function candidates(s:Session,keep:boolean) {
  const ids=new Set<number>(), uris=new Set<string>(), codes=new Set<string>();
  function reserve(t:Track) {
    const uri=t.spotify_uri, code=normalizeISRC(t.recording_id);
    const duplicate=ids.has(t.id) || (uri && uris.has(uri)) || (code && codes.has(code));
    ids.add(t.id);
    if (uri) uris.add(uri);
    if (code) codes.add(code);
    return !duplicate;
  }
  for (const entry of s.history) reserve(s.tracks[entry.id-1]);
  if (s.current_id) reserve(s.tracks[s.current_id-1]);
  for (const id of s.manual_queue) reserve(s.tracks[id-1]);
  const eligible=(t:Track)=>(!s.language || trackLanguage(t)===s.language) && reserve(t);
  const upcoming=keep ? s.upcoming.filter(id=>eligible(s.tracks[id-1])) : [];
  return {upcoming,remaining:s.tracks.filter(eligible)};
}

export function availableCount(s:Session) {
  return Number(!!s.current_id)+s.manual_queue.length+candidates(s,false).remaining.length;
}

// Older saved queues may contain repeated recordings or a depleted window.
export function restorePlan(s:Session) {
  if (!s.current_id && !s.manual_queue.length) return s;
  const next={...s};
  fill(next,false);
  return next;
}

function fill(s:Session, reset=true, explicitDislike=false) {
  const {upcoming,remaining}=candidates(s,!reset);
  s.upcoming=upcoming;
  const at = (id?:number|null) => id ? s.tracks[id-1] : undefined;
  const anchor = at(s.anchor), rejected = at(s.rejected);
  const anchorPast=anchor && s.history.find(e=>e.id===anchor.id);
  const anchorActive=!!anchor && anchor!==rejected &&
    (!rejected || !anchorPast || anchorPast.action==='finished');
  let last = at(s.upcoming.at(-1) ?? s.manual_queue.at(-1) ?? s.current_id);
  // During a skip the current occurrence has not yet advanced. It is a weak
  // signal to explore alternatives, not the reference for continuity.
  if (last && last.id===rejected?.id && !s.manual_queue.length && !s.upcoming.length) {
    // Older snapshots may have unknown past actions; only a known completion
    // can stand in for an accepted reference after a skip.
    const previous=[...s.history].reverse().find(e=>e.action==='finished');
    last = at(previous?.id) ?? (anchorActive ? anchor : rejected);
  }
  const sign = s.direction === 'seguir' ? 0 : s.direction === 'calma' ? -1 : 1;
  s.direction_supported = sign ? [...remaining,...s.upcoming.map(i=>s.tracks[i-1])]
    .some(t => sign * (energy(t) ?? 0) > 0) : null;
  const local = !s.tracks[0].spotify_uri;
  // An unchanged tie-breaker would replay the old plan on sparse playlists
  // even after repeated corrections. Leave explicit shuffle untouched.
  const explore=rejected && (explicitDislike || (s.skips ?? 0)>=2);
  const spotify=!local;
  // A new session or pass can take a different route. Replanning, resuming
  // and filling another page must not roll the dice again for the same anchor.
  const reference=explore ? rejected : anchor;
  const seed=s.shuffle || (reference && [s.id,s.pass_number,explore?'skip':'play',
    reference.spotify_uri ?? reference.id].join('|'));
  const prefix=seed ? hash(seed+'|') : undefined;
  const ranks=prefix===undefined ? undefined : s.tracks.map(t=>rank(prefix,t));
  const artists=spotify && anchor && !s.shuffle ? s.tracks.map(credits) : undefined;
  const shares=(a:Track,b:Track)=>artists?.[a.id-1].some(name=>artists[b.id-1].includes(name));
  const tied = !s.tracks.some(t=>mask(t) || t.label || t.ambiences?.length);
  const offset = tied ? (rejected ? rejected.id+Math.floor(remaining.length/2)
    : (anchor?.id ?? 0) + s.pass_number-1) : 0;
  const score = (t:Track) => {
    if (spotify && s.shuffle) return 0;
    let cost = last ? edge(last,t) : 0;
    if (anchor && anchorActive && last && last !== anchor)
      cost = 0.75*cost+0.25*edge(anchor,t);
    if (spotify && anchor && last) {
      // Genre context alone must not deprive one collaboration of the artist
      // fallback while another wins solely because its genre is missing.
      if (anchorActive && !(measurementMask(anchor)&measurementMask(t)) && shares(anchor,t))
        cost-=anchor.genreContext ? 0.025 : 0.15;
      if (last!==anchor && shares(last,t)) cost+=0.16;
    }
    if (rejected) cost += (explicitDislike ? 1.2 : Math.min(1.2,0.1+0.55*((s.skips ?? 1)-1)))*(1-edge(rejected,t));
    if (local && last) {
      if (last.artist === t.artist) cost += 0.04;
      const vote = s.votes?.[last.id+'/'+t.id+'/'+s.direction];
      if (vote) cost -= 0.18*vote.sum/(vote.count+2);
    }
    return cost - 0.25*Math.max(0,sign*(energy(t) ?? 0));
  };
  const tie = (t:Track) => ranks?.[t.id-1] ?? (t.id-1-offset%s.tracks.length+s.tracks.length)%s.tracks.length;
  while (remaining.length && s.upcoming.length<8) {
    let best=0, low=Infinity;
    remaining.forEach((t,i) => {
      // Only near matches can trade places. Keep explicit shuffle and the
      // first track of an unanchored playlist under their own ordering rules.
      const variation=ranks && !s.shuffle ? 0.05*ranks[t.id-1]/2**32 : 0;
      const value = score(t)+variation;
      if (value<low || (value === low && tie(t)<tie(remaining[best]))) {low=value;best=i;}
    });
    last = remaining.splice(best,1)[0];
    s.upcoming.push(last.id);
  }
}

export function apply(old:Session, kind:string, data:Record<string,unknown>):Session {
  const s:Session = {...old,revision:old.revision+1,history:[...old.history],
    upcoming:[...old.upcoming],manual_queue:[...old.manual_queue]};
  const id = Number(data.id);
  function advance() {
    const manual = s.manual_queue.shift();
    s.current_id = manual ?? s.upcoming.shift() ?? null;
    if (!manual && s.current_id) s.automatic = (s.automatic ?? 0)+1;
  }
  if (kind === 'restart') {
    return {...s, pass_number:s.pass_number+1, current_id:null, history:[], anchor:undefined,
      ...(s.shuffle && {shuffle:uid()}),
      manual_queue:[], upcoming:[], direction:'seguir', skips:0,rejected:undefined,automatic:0};
  }
  if (kind==='shuffle' && s.web) {
    s.shuffle=s.shuffle ? undefined : uid();
    s.direction='seguir';
  } else if (kind==='unqueue' && s.web) {
    s.manual_queue=s.manual_queue.filter(i=>i!==id);
  } else if (kind === 'previous' && s.current_id && s.history.length) {
    s.manual_queue.unshift(s.current_id);
    s.current_id=s.history.pop()!.id;
    s.anchor=s.current_id;
    s.skips=0; s.rejected=undefined;
  } else if (kind === 'play' || kind === 'queue') {
    if (kind==='play' && id) s.history=s.history.filter(h=>h.id!==id);
    if (id && (!s.tracks[id-1] || s.current_id === id || s.history.some(h=>h.id===id)))
      throw new Error('Esta pista ya pasó.');
    if (kind === 'queue') {
      if (id && !s.manual_queue.includes(id)) s.manual_queue.push(id);
    } else {
      if (id) {
        if (s.current_id) s.history.push({id:s.current_id,action:'redirected'});
        s.manual_queue = s.manual_queue.filter(i => i !== id);
        s.current_id = id;
        if (old.current_id || old.history.length) s.direction = 'seguir';
      } else { fill(s,false); advance(); }
      s.anchor = s.current_id ?? undefined;
      s.skips = 0; s.rejected = undefined;
    }
  } else if (kind === 'skip' || kind === 'finish') {
    if (s.current_id !== id) throw new Error('La pista actual ya cambió.');
    s.history.push({id,action:kind === 'skip' ? 'skipped' : 'finished'});
    s.skips = kind === 'skip' ? (s.skips ?? 0)+1 : 0;
    if (kind==='skip') { s.rejected=id; fill(s,true,data.rating==='dislike'); }
    else if (s.rejected) { s.rejected=undefined; fill(s); }
    else if (!s.manual_queue.length && !s.upcoming.length) fill(s);
    advance(); fill(s,false);
    return s;
  } else if (kind === 'language') {
    const lang=data.language;
    if (lang!==undefined && (typeof lang!=='string' || !/^[a-z]{2}$/.test(lang)))
      throw new Error('Idioma no válido.');
    s.language=lang;
    if (!s.current_id && !s.manual_queue.length) return {...s,upcoming:[]};
  } else if (kind === 'direction') {
    s.shuffle=undefined;
    s.direction = String(data.direction);
    s.rejected = undefined;
    s.skips = 0;
    if (!s.current_id && !s.manual_queue.length) return {...s,upcoming:[]};
  } else if (kind === 'ambience' || kind === 'label') {
    const names = (data.ambiences as string[] ?? []).map(x=>x.toLowerCase());
    if (names.length>12 || names.some(x=>x.length>50)) throw new Error('Usa hasta 12 ambientes de 50 caracteres.');
    s.tracks = s.tracks.map(t => t.id !== id ? t : kind === 'ambience' ? {...t,ambiences:names}
      : {...t,label:data.energy === 'auto' ? undefined : String(data.energy)});
  } else throw new Error('Acción desconocida.');
  fill(s);
  return s;
}

export function coverage(s:Session) {
  const total = s.tracks.length;
  const counts=new Map<number,number>();
  for (const t of s.tracks) { const m=mask(t); counts.set(m,(counts.get(m) ?? 0)+1); }
  let comparable_pairs=0,with_comparable_peer=0;
  for (const [a,count] of counts) {
    let peers=0;
    for (const [b,other] of counts) if (a&b) peers+=other;
    if (a) peers--;
    if (peers>0) with_comparable_peer+=count;
    comparable_pairs+=count*peers;
  }
  return {total, with_recording_id:s.tracks.filter(t => t.recording_id).length, with_styles:s.tracks.filter(t=>t.genreContext).length,
    with_energy_estimate:s.tracks.filter(t => energy(t)!=null).length,
    with_comparable_peer,comparable_pairs:comparable_pairs/2,possible_pairs:total*(total-1)/2};
}
