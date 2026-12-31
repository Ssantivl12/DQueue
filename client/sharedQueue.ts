import type {Session} from './App';
import {canSync,identity,inApk,queueLanguage,queueState,watchNetwork} from './androidSpotify';
import {syncSaved} from './libraryCoverage';
import {fingerprints,restorePlan,uid} from './phoneQueue';

export type QueueKey={source:string;order:string};
export type BrowserSelection=QueueKey & {track:number;manual:number[];language?:string};

// Match positions only within the same account, playlist and exact track order.
// A fragment stays out of HTTP requests and survives a first web login via sessionStorage.
export function browserSelection(s:Session,track:number) {
  if (!s.queueKey || !s.tracks[track-1]?.spotify_uri)
    throw new Error('Vuelve a abrir la playlist para reproducir esta pista.');
  const manual=s.manual_queue.filter(id=>id!==track).slice(0,100);
  return [s.queueKey.source,s.queueKey.order,track,...manual].join('.')+(s.language?'.'+s.language:'');
}

export function readSelection():BrowserSelection|undefined {
  const key='dqueue-browser-selection';
  if (location.hash.startsWith('#dq=')) {
    const value=location.hash.slice(4);
    history.replaceState(null,'',location.pathname+location.search);
    sessionStorage.removeItem(key);
    if (/^[0-9a-f]{64}\.[0-9a-f]{64}(\.[1-9]\d{0,5}){1,101}(\.[a-z]{2})?$/.test(value))
      sessionStorage.setItem(key,Date.now()+'.'+value);
  }
  const raw=sessionStorage.getItem(key);
  if (!raw) return;
  const [time,source,order,...positions]=raw.split('.');
  const language=/^[a-z]{2}$/.test(positions.at(-1) ?? '') ? positions.pop() : undefined;
  const [track,...manual]=positions.map(Number);
  if (Date.now()-Number(time)>600000 || new Set(positions).size!==positions.length) {
    sessionStorage.removeItem(key);
    return;
  }
  return {source,order,track,manual,language};
}

export function clearSelection() {
  sessionStorage.removeItem('dqueue-browser-selection');
}
export type Snapshot=QueueKey & Pick<Session,'id'|'revision'|'pass_number'|'current_id'|'direction'|
  'manual_queue'|'upcoming'|'anchor'|'skips'|'rejected'|'automatic'|'shuffle'|'language'> &
  {past:number[];size:number;skipped?:number[];redirected?:number[];finished?:number[]};

export async function sourceKeys(owner:string, ids:string[]) {
  return fingerprints(ids,undefined,'playlist|'+owner);
}

export async function identify(s:Session, owner:string, list:string) {
  const source=(await sourceKeys(owner,[list])).get(list)!;
  const bytes=new TextEncoder().encode(source+'|'+s.tracks.map(t=>t.spotify_uri).join('|'));
  const hash=await crypto.subtle.digest('SHA-256',bytes);
  const order=Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
  s.queueKey={source,order};
}

function snapshot(s:Session):Snapshot {
  const {id,revision,pass_number,current_id,direction,manual_queue,upcoming,anchor,rejected,skips}=s;
  return {...s.queueKey!,id,revision,pass_number,current_id,direction,manual_queue,upcoming,
    anchor,rejected,skips,automatic:s.automatic,shuffle:s.shuffle,size:s.tracks.length,
    language:queueLanguage()?s.language:undefined,
    past:s.history.map(h=>h.id),skipped:s.history.filter(h=>h.action==='skipped').map(h=>h.id),
    redirected:s.history.filter(h=>h.action==='redirected').map(h=>h.id),
    finished:s.history.filter(h=>h.action==='finished').map(h=>h.id)};
}

export function restore(s:Session,q:Snapshot):Session {
  if (s.queueKey?.source!==q.source || s.queueKey.order!==q.order || s.tracks.length!==q.size)
    throw new Error('La playlist cambió. Vuelve a abrirla para iniciar otra cola.');
  const skipped=new Set(q.skipped), redirected=new Set(q.redirected), finished=new Set(q.finished);
  return restorePlan({...s,id:q.id,revision:q.revision,pass_number:q.pass_number,current_id:q.current_id,
    automatic:q.automatic ?? 0,shuffle:q.shuffle ?? undefined,language:q.language ?? undefined,
    reviews:s.id===q.id ? s.reviews : undefined,
    manual_queue:q.manual_queue,upcoming:q.upcoming,direction:q.direction,anchor:q.anchor ?? undefined,
    rejected:q.rejected ?? undefined,skips:q.skips,history:q.past.map(id=>({id,
      action:skipped.has(id)?'skipped':redirected.has(id)?'redirected':finished.has(id)?'finished':'past'}))});
}

// Serialize reads and writes. A stale device must not replace a newer order on reconnect.
export function follow(owner:string,control:(blocked:boolean)=>void,
  receive:(queue:Snapshot|null,conflict:boolean,remote:boolean)=>void) {
  const storage=inApk ? localStorage : sessionStorage;
  const key='dqueue-device-'+owner;
  const device=storage.getItem(key) || uid();
  storage.setItem(key,device);
  let seenSaved:string|undefined;
  let stopped=false,running=false,again=false,version:number|undefined,pending:Snapshot|undefined;
  let timer:ReturnType<typeof setTimeout>;
  const valid=()=>!stopped && identity()?.owner===owner;
  async function refresh() {
    if (!valid() || !canSync()) return;
    if (running) {again=true;return;}
    running=true;
    clearTimeout(timer);
    try {
      do {
        again=false;
        const sending=version===undefined ? undefined : pending;
        const reply=await queueState(owner,{device,base:version ?? 0,queue:sending});
        if (!valid()) return;
        if (!Number.isSafeInteger(reply.version) || reply.version<0) throw new Error();
        control(reply.blocked);
        if (reply.saved && reply.saved!==seenSaved) {
          seenSaved=reply.saved;
          void syncSaved(owner,reply.saved).catch(()=>{seenSaved=undefined;});
        }
        const changed=version!==reply.version;
        version=reply.version;
        const conflict=!!sending && !reply.accepted;
        if (sending===pending || conflict) pending=undefined;
        if (conflict || (changed && !pending)) receive(reply.queue,conflict,!sending || conflict);
      } while (valid() && canSync() && (again || pending));
    } catch {
      if (valid()) timer=setTimeout(refresh,15000);
    } finally {running=false;}
  }
  const release=watchNetwork(refresh);
  void refresh();
  return {
    refresh,
    async claim(take=false) {
      const reply=await queueState(owner,{device,action:take?'take':'claim'},true);
      if (!valid()) throw new Error('Sesión cerrada.');
      control(reply.blocked);
      if (reply.blocked) throw new Error('Toma el control para cambiar la cola o reproducir aquí.');
      if (take || version===undefined) {
        version=reply.version;
        pending=undefined;
        receive(reply.queue,false,take);
      }
    },
    async relinquish() {
      // Android can sign out offline. Reuse its per-account device ID on the next login.
      if (!inApk) storage.removeItem(key);
      if (navigator.onLine) await queueState(owner,{device,action:'release'},true);
    },
    publish(s:Session) {
      if (!s.queueKey || !valid()) return;
      pending=snapshot(s);
      void refresh();
    },
    stop(){stopped=true;clearTimeout(timer);release();},
  };
}
