export const hosted = globalThis.location?.origin==='https://dqueue.salguerosantiago.dev';
export const inApk = !hosted && /\bDQueueAndroid\/1\b/.test(globalThis.navigator?.userAgent ?? '');
export const redirectUri = hosted ? 'https://dqueue.salguerosantiago.dev/web/' : 'dev.dqueue.app.spotify://callback';
const base = 'https://dqueue.salguerosantiago.dev/api/mobile/';
const vault = (globalThis as any).DQueueVault as {takeLogin():string; read():string; save(value:string):boolean;wifi():boolean};
type Identity = {owner:string; name:string; refresh?:string};
type Session = {library?:string;access:string; sync:string; expires:number;canReadPlayer:boolean};
let active:Identity|undefined;
let tokens:Session|undefined;
let renewing:Promise<Session>|undefined;
let clientId:string|undefined;
let closed = false;
const lifetime = new AbortController();

// Only the short-lived PKCE challenge survives the redirect in this tab.
const webKey='dqueue-web-pkce';
const changeKey='dqueue-web-change';
function endSession() {
  if (hosted && active) sessionStorage.removeItem('dqueue-device-'+active.owner);
  closed=true;
  lifetime.abort();
  tokens=active=undefined;
}
if (hosted) {
  sessionStorage.removeItem('dqueue-web-auth');
  sessionStorage.removeItem('dqueue-web-auth-streaming');
  window.addEventListener('storage',event=>{
    if (event.key===changeKey && active) {
      endSession();
      location.replace('/web/');
    }
  });
  window.addEventListener('pageshow',event=>{
    if (event.persisted) location.replace('/web/');
  });
}
function readLogin() {
  return hosted ? sessionStorage.getItem(webKey) : vault.read();
}
if (inApk || hosted) {
  localStorage.removeItem('spotify-pkce');
  localStorage.removeItem('spotify-client-id');
  localStorage.removeItem('sync-origin');
  try {
    const saved = inApk && JSON.parse(readLogin() || 'null');
    if (saved && /^[0-9a-f]{64}$/.test(saved.owner) && saved.refresh) active = saved;
  } catch {}
}
export const identity = () => active && {owner:active.owner, name:active.name};

export const version = '0.16.1';
export function mobileSync() {
  return !!active && localStorage.getItem('dqueue-mobile-sync-'+active.owner)==='yes';
}
export function setMobileSync(enabled:boolean) {
  if (!active || closed) throw new Error('Sesión cerrada.');
  localStorage.setItem('dqueue-mobile-sync-'+active.owner,enabled?'yes':'no');
  window.dispatchEvent(new Event('dqueue-network'));
}
export function canSync() {
  return !!active && !closed && navigator.onLine && (hosted || (!document.hidden && (mobileSync() || vault?.wifi?.()===true)));
}
export function waitReason() {
  return !navigator.onLine ? 'Sin conexión' : document.hidden ? 'En pausa' : 'Esperando Wi-Fi';
}
export function watchNetwork(listener:()=>void) {
  let previous=canSync();
  function update(){
    const allowed=canSync();
    if (previous===allowed) return;
    previous=allowed;
    listener();
  }
  window.addEventListener('dqueue-network',update);
  window.addEventListener('online',update);
  window.addEventListener('offline',update);
  document.addEventListener('visibilitychange',update);
  return ()=>{
    window.removeEventListener('dqueue-network',update);
    window.removeEventListener('online',update);
    window.removeEventListener('offline',update);
    document.removeEventListener('visibilitychange',update);
  };
}
export const website = 'https://dqueue.salguerosantiago.dev/';
export const takeLogin = () => vault.takeLogin();
export function waitingForLogin() {
  if (!inApk || active) return false;
  try {
    const pending=JSON.parse(vault.read() || 'null');
    return !!pending?.verifier && pending.expires>Date.now();
  } catch { return false; }
}

export async function latestVersion():Promise<string> {
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),10000);
  try {
    const response=await fetch(website+'version.json',{credentials:'omit',redirect:'error',cache:'no-store',signal:controller.signal});
    if (!response.ok) throw new Error();
    const info=await response.json();
    if (!Number.isSafeInteger(info.code) || !/^\d+\.\d+\.\d+$/.test(info.version)) throw new Error();
    return info.code>23 ? info.version : version;
  } finally { clearTimeout(timeout); }
}

export type LoginState='checking'|'connected'|'unverified'|'expired';
let loginState:LoginState='checking';
let observe:((state:LoginState)=>void)|undefined;
function report(next:LoginState) {
  loginState=next;
  observe?.(next);
}
export function watchLogin(listener:(state:LoginState)=>void) {
  observe=listener;
  listener(loginState);
  return ()=>{observe=undefined;};
}

function save(value: object|null) {
  if (hosted) {
    if (value) sessionStorage.setItem(webKey,JSON.stringify(value));
    else sessionStorage.removeItem(webKey);
    return;
  }
  if (!vault?.save(value ? JSON.stringify(value) : ''))
    throw new Error('Android no pudo guardar la sesión de forma segura.');
}

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function fetchService(service:'Spotify'|'DQueue', url:string, options:RequestInit) {
  try {
    return await fetch(url,options);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new Error(navigator.onLine
      ? 'No se pudo contactar con '+service+'. Vuelve a intentarlo.'
      : 'Sin conexión. Conservamos tus datos y tu cola.');
  }
}

async function request(path:string, options:RequestInit, sync=false) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  if (closed) throw new Error('Sesión cerrada.');
  lifetime.signal.addEventListener('abort',stop);
  const release=sync ? watchNetwork(()=>{if (!canSync()) stop();}) : undefined;
  const timeout = setTimeout(stop,20000);
  try {
    const webAuth=hosted && (path==='session' || path==='logout');
    const headers=new Headers(options.headers);
    if (webAuth) headers.set('X-DQueue-Web','1');
    return await fetchService('DQueue',base+path, {...options, headers,
      credentials:webAuth?'same-origin':'omit', redirect:'error',
      cache:'no-store', signal:controller.signal});
  } finally {
    clearTimeout(timeout);
    lifetime.signal.removeEventListener('abort', stop);
    release?.();
  }
}

async function spotifyClientId() {
  if (clientId) return clientId;
  const response = await request('config',{});
  if (!response.ok) throw new Error('No se pudo conectar con DQueue.');
  const {client_id} = await response.json();
  if (!/^[a-zA-Z0-9]{32}$/.test(client_id)) throw new Error('Configuración de Spotify inválida.');
  return clientId=client_id as string;
}

export async function authorize(popup?:Window) {
  if (hosted && active) {location.reload();return;}
  if (active) throw new Error('Cierra la sesión actual primero.');
  const client_id=await spotifyClientId();
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(64)));
  const state = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  save({verifier, state, expires: Date.now()+600000});
  const query = new URLSearchParams({
    client_id, response_type:'code', redirect_uri:redirectUri, state, show_dialog:hosted?'false':'true',
    code_challenge_method:'S256', code_challenge:base64url(new Uint8Array(digest)),
    scope:'playlist-read-private playlist-read-collaborative user-library-read user-modify-playback-state'+
      ' user-read-playback-state'+(hosted ? ' streaming user-read-email user-read-private' : ''),
  });
  const url='https://accounts.spotify.com/authorize?' + query;
  if (!popup) {location.assign(url);return;}
  const channel=new BroadcastChannel('dqueue-login-'+state);
  try {
    popup.sessionStorage.setItem('dqueue-popup',state);
    popup.opener=null;
    const result=await new Promise<string>((resolve,reject)=>{
      const timeout=setTimeout(()=>{clearInterval(check);reject(new Error('Vuelve a conectar Spotify.'));},600000);
      const check=setInterval(()=>{
        if (popup.closed) { clearInterval(check);clearTimeout(timeout);reject(new Error('Se cerró la ventana de Spotify.')); }
      },1000);
      channel.onmessage=event=>{
        clearInterval(check);clearTimeout(timeout);
        resolve(event.data);
      };
      try {popup.location.replace(url);} catch(error) {clearInterval(check);clearTimeout(timeout);reject(error);}
    });
    await finishLogin(result);
  } finally {channel.close();popup.close();}
}

export async function connectWeb() {
  if (active) return startWeb();
  const popup=typeof BroadcastChannel==='undefined' ? null :
    window.open('about:blank','_blank','popup,width=520,height=760');
  try {await authorize(popup ?? undefined);}
  catch(error) {popup?.close();throw error;}
  return identity();
}

class NoWebSession extends Error {}
async function exchange(body:Record<string,string>, expected?:string):Promise<Session> {
  const response = await request('session',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(body)});
  if (!response.ok) {
    if (hosted && !body.code && !expected && response.status===401) throw new NoWebSession();
    if (expected) report(response.status===401 || response.status===403 ? 'expired':'unverified');
    throw new Error(response.status===403 ?
    'Spotify no autorizó la cuenta. Revisa User Management de DQueue.' :
    response.status===401 ? 'Vuelve a iniciar sesión en Spotify.' : 'No pudimos verificar Spotify. Intenta de nuevo.');
  }
  const result = await response.json();
  if (hosted && expected && result.owner!==expected) report('expired');
  if (closed || !/^[a-f0-9]{64}$/.test(result.owner) || (expected && result.owner!==expected)
      || (!hosted && !result.refresh_token) || !result.access_token || !result.sync_token)
    throw new Error('La cuenta no coincide. Vuelve a iniciar sesión.');
  const next:Identity = {owner:result.owner, name:String(result.name).slice(0,100)};
  if (!hosted) {
    next.refresh=result.refresh_token;
    save(next);
  }
  active = next;
  report('connected');
  return tokens = {library:result.library_key,access:result.access_token, sync:result.sync_token,
    expires:Date.now()+result.expires_in*1000,canReadPlayer:result.can_read_player===true};
}

export async function finishLogin(query:string) {
  const params = new URLSearchParams(query);
  const pending = JSON.parse(readLogin() || 'null');
  if (active || !pending?.verifier || pending.state !== params.get('state') || pending.expires<=Date.now())
    throw new Error('El inicio de sesión caducó o no coincide. Inténtalo de nuevo.');
  save(null);
  const code = params.get('code');
  if (!code || params.has('error')) throw new Error('Se canceló el acceso a Spotify.');
  await exchange({code,code_verifier:pending.verifier,...(hosted && {platform:'web'})});
  if (hosted) localStorage.setItem(changeKey,crypto.randomUUID());
}

export async function startWeb() {
  const query=location.search;
  if (query) history.replaceState(null,'','/web/');
  const popup=sessionStorage.getItem('dqueue-popup');
  if (popup && new URLSearchParams(query).get('state')===popup) {
    sessionStorage.removeItem('dqueue-popup');
    const channel=new BroadcastChannel('dqueue-login-'+popup);
    channel.postMessage(query);
    channel.close();
    return;
  }
  const params=new URLSearchParams(query);
  if (active) await session();
  else if (params.has('code') || params.has('error')) await finishLogin(query);
  else {
    try {await exchange({platform:'web'});}
    catch (error) {if (!(error instanceof NoWebSession)) throw error;}
  }
  return identity();
}

async function session() {
  if (!active || closed) throw new Error('Conecta Spotify para continuar.');
  if (tokens && tokens.expires>Date.now()+30000) return tokens;
  if (!renewing) renewing = exchange(hosted ? {platform:'web'} : {refresh_token:active.refresh!},active.owner)
    .catch(error=>{
      if (loginState!=='expired') report('unverified');
      else if (hosted && !closed) {endSession();location.replace('/web/');}
      throw error;
    })
    .finally(()=>{renewing=undefined;});
  return renewing;
}

export async function disconnect() {
  if (hosted) {
    try {
      const response=await request('logout',{method:'POST'});
      if (!response.ok) throw new Error();
    } catch {
      throw new Error('No se pudo cerrar la sesión. Comprueba la conexión y vuelve a intentarlo.');
    }
  }
  save(null);
  const prior = tokens;
  endSession();
  if (hosted) localStorage.setItem(changeKey,crypto.randomUUID());
  else if (prior) void fetch(base+'logout',{method:'POST',headers:{Authorization:'Bearer '+prior.sync},
    credentials:'omit',redirect:'error',keepalive:true}).catch(()=>{});
}

export async function libraryKey() {
  const key=(await session()).library;
  if (!key || !/^[0-9a-f]{64}$/.test(key)) throw new Error('Caché no disponible.');
  return crypto.subtle.importKey('raw',Uint8Array.from(key.match(/../g)!,b=>parseInt(b,16)),
    'AES-GCM',false,['encrypt','decrypt']);
}

export const library = (owner:string,key:string,update?:object) => relay(owner,'library',{key,mapped:true,...update});
export const upload = (owner:string,events:unknown[]) => relay(owner,'events',{events});
export const queueState = (owner:string,body:object,explicit=false) =>
  relay(owner,'queue',body,()=>true,explicit);
export const research = (owner:string,after:number,gaps:unknown[],valid:()=>boolean,context='') =>
  relay(owner,'research',{pool:'recordings-v1',emotion:true,after,gaps,context},valid);
export const feelings = (owner:string,after:number,observations:unknown[],coverage?:object) => relay(owner,'feelings',{after,observations,coverage});

export function subscribe(owner:string, wake:(queueOnly:boolean)=>void) {
  let stream:AbortController|undefined, retry:ReturnType<typeof setTimeout>, delay=1500, stopped=false;
  const activeNow=()=>!stopped && active?.owner===owner && canSync();
  async function connect() {
    if (!activeNow() || stream) return;
    const controller=new AbortController();
    stream=controller;
    let watchdog:ReturnType<typeof setTimeout>|undefined;
    const arm=()=>{clearTimeout(watchdog);watchdog=setTimeout(()=>controller.abort(),90000);};
    try {
      arm();
      const current=await session();
      if (!activeNow() || controller.signal.aborted) return;
      const response=await fetch(base+'changes',{headers:{Authorization:'Bearer '+current.sync,Accept:'text/event-stream'},
        signal:controller.signal,credentials:'omit',redirect:'error',cache:'no-store'});
      if (response.status===401 && tokens===current) tokens=undefined;
      if (!response.ok || !response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) return;
      const reader=response.body.getReader(),decoder=new TextDecoder();
      let buffer='', queueOnly=false;
      while (activeNow() && !controller.signal.aborted) {
        const result=await reader.read();
        if (result.done) break;
        arm();
        buffer+=decoder.decode(result.value,{stream:true});
        const lines=buffer.split('\n');
        buffer=lines.pop()!;
        if (buffer.length>2048) break;
        for (const line of lines) {
          if (line.trim()==='event: queue') queueOnly=true;
          if (/^data: (refresh|ready)$/.test(line.trim()) && activeNow()) {
            wake(queueOnly);delay=1500;
          }
          if (!line.trim()) queueOnly=false;
        }
      }
    } catch {}
    finally {
      clearTimeout(watchdog);
      controller.abort();
      if (stream===controller) {
        stream=undefined;
        if (activeNow()) {retry=setTimeout(connect,delay);delay=Math.min(delay*2,120000);}
      }
    }
  }
  function reconcile() {
    clearTimeout(retry);
    if (!activeNow()) {stream?.abort(); stream=undefined;return;}
    void connect();
  }
  lifetime.signal.addEventListener('abort',reconcile);
  const release=watchNetwork(reconcile);
  reconcile();
  return ()=>{
    stopped=true;
    reconcile();
    lifetime.signal.removeEventListener('abort',reconcile);
    release();
  };
}

async function relay(owner:string, endpoint:string, body:object,valid=()=>true,explicit=false) {
  for (let i=0;i<2;i++) {
    if (!explicit && !canSync()) throw new Error(waitReason());
    if (active?.owner!==owner || closed) throw new Error('Sesión cerrada.');
    const current = await session();
    if ((!explicit && !canSync()) || active?.owner!==owner || !valid()) throw new Error('Envío cancelado.');
    const response = await request(endpoint,{method:'POST',headers:{'Content-Type':'application/json',
      Authorization:'Bearer '+current.sync},body:JSON.stringify(body)},!explicit);
    if (response.status===401 && !i) {
      if (tokens===current) tokens=undefined;
      continue;
    }
    if (!response.ok) throw new Error('HTTP '+response.status);
    return response.json();
  }
}

export class SpotifyError extends Error {
  constructor(readonly status:number, message:string, readonly retryAfter=0,
    readonly noActiveDevice=false, readonly quota=false) { super(message); }
}

type Pause={until:number;quota:boolean};
let ratePause:Pause|undefined;
const quotaPauses=new Map<string,Pause>();

function limited(pause:Pause) {
  const wait=Math.max(1,Math.ceil((pause.until-performance.now())/1000));
  return new SpotifyError(429,pause.quota
    ? 'Spotify agotó la cuota de esta función. Vuelve a intentar en '+wait+' s.'
    : 'Spotify limitó las solicitudes. Vuelve a intentar en '+wait+' s.',wait,false,pause.quota);
}

function checkSpotifyLimit(endpoint:string) {
  const now=performance.now();
  const quota=quotaPauses.get(endpoint);
  if (quota && quota.until>now) throw limited(quota);
  if (quota) quotaPauses.delete(endpoint);
  if (ratePause && ratePause.until>now) throw limited(ratePause);
}

async function spotify(path:string, method='GET', body?:unknown, signal=lifetime.signal, retry=true):Promise<any> {
  const endpoint=method+' '+path.split('?')[0].replace(/^playlists\/[^/]+\/items$/,'playlists/:id/items');
  if (method==='GET' && !canSync()) throw new Error(waitReason());
  checkSpotifyLimit(endpoint);
  const current = await session();
  if (method==='GET' && !canSync()) throw new Error(waitReason());
  checkSpotifyLimit(endpoint);
  const response = await fetchService('Spotify','https://api.spotify.com/v1/' + path, {
    method, credentials:'omit', redirect:'error', cache:'no-store', signal,
    headers:{Authorization:'Bearer ' + current.access, ...(body !== undefined && {'Content-Type':'application/json'})},
    body:JSON.stringify(body),
  });
  if (!response.ok) {
    if (response.status===429) {
      const details=(await response.json().catch(()=>null))?.error;
      const retryAfter=Number(response.headers.get('Retry-After') || NaN);
      const quota=details?.reason==='QUOTA_EXCEEDED';
      const advertised=Number.isFinite(retryAfter) && retryAfter>0;
      if (advertised || quota) {
        const pause={until:performance.now()+(advertised ? retryAfter : 15*60)*1000,quota};
        if (quota) quotaPauses.set(endpoint,pause);
        else if (!ratePause || pause.until>ratePause.until) ratePause=pause;
        throw limited(pause);
      }
      throw new SpotifyError(429,'Spotify limitó las solicitudes. Espera un momento y vuelve a intentar.');
    }
    if (response.status===401) {
      if (tokens===current) tokens=undefined;
      if (method==='GET' && retry) return spotify(path,method,body,signal,false);
      report('expired');
    }
    const playerCommand=path.startsWith('me/player/') && method!=='GET';
    const details=response.status===404 && playerCommand
      ? (await response.json().catch(()=>null))?.error : undefined;
    const noActiveDevice=details?.reason==='NO_ACTIVE_DEVICE' ||
      (typeof details?.message==='string' && /\bno active device(?: found)?\b/i.test(details.message));
    const errors: Record<number,string> = {
      401:'Desconecta Spotify y vuelve a iniciar sesión.',
      403:'Spotify denegó el acceso. Revisa tu cuenta, permisos y Premium.',
      404:noActiveDevice ? 'No hay una reproducción activa. Pulsa Reproducir en DQueue.'
        : 'Spotify no encontró el recurso solicitado.',
    };
    throw new SpotifyError(response.status,errors[response.status] ?? 'Spotify no pudo completar la solicitud.',0,noActiveDevice);
  }
  if (tokens===current) report('connected');
  if (method === 'GET' && response.status!==204) return response.json();
}

const trackFields='id,uri,type,name,is_local,duration_ms,is_playable,restrictions(reason),'+
  'external_ids(isrc),artists(name),album(name,images(url)),linked_from(id,uri)';

async function scanPage(id:string, offset:number, signal:AbortSignal) {
  const path = id==='saved' ? 'me/tracks' : id==='lists' ? 'me/playlists' :
    /^[a-zA-Z0-9]{22}$/.test(id) ? 'playlists/'+id+'/items' : null;
  if (!path) throw new Error('Playlist inválida.');
  const tracks=path.startsWith('playlists/');
  const query=new URLSearchParams({limit:tracks?'100':'50',offset:String(offset)});
  if (tracks) query.set('fields','next,offset,total,items(added_at,is_local,item('+trackFields+'),track('+trackFields+'))');
  const ctl=new AbortController();
  const stop=()=>ctl.abort();
  if (signal.aborted || closed) stop();
  signal.addEventListener('abort',stop);
  lifetime.signal.addEventListener('abort',stop);
  const timer=setTimeout(stop,30000);
  const release=watchNetwork(()=>{if (!canSync()) stop();});
  try {return await spotify(path+'?'+query,'GET',undefined,ctl.signal);}
  finally {
    clearTimeout(timer);
    release();
    signal.removeEventListener('abort',stop);
    lifetime.signal.removeEventListener('abort',stop);
  }
}

export async function readSpotifyPages(id:string, signal:AbortSignal, consume:(row:any)=>void,
  progress:(text:string)=>void, more?:()=>void, stop?:(items:any[],total?:number)=>boolean) {
  let offset=0, total:number|undefined;
  for (;;) {
    signal.throwIfAborted();
    const page=await scanPage(id,offset,signal).catch(async error=>{
      if (!(error instanceof SpotifyError) || error.status!==429 || error.quota ||
          !(error.retryAfter>0 && error.retryAfter<=60) || signal.aborted) throw error;
      progress('Pausa de Spotify · '+error.retryAfter+' s');
      await new Promise<void>(resolve=>{
        const finish=()=>{clearTimeout(timer);signal.removeEventListener('abort',finish);resolve();};
        const timer=setTimeout(finish,error.retryAfter*1000);
        signal.addEventListener('abort',finish,{once:true});
      });
      signal.throwIfAborted();
      return scanPage(id,offset,signal);
    });
    if (!Array.isArray(page?.items) || (page.offset!=null && page.offset!==offset))
      return 'Respuesta incompleta';
    if (offset===0) total=page.total;
    if (total!==page.total) return 'La lista cambió durante la lectura';
    for (const row of page.items) consume(row);
    offset+=page.items.length;
    progress(offset+(total!=null?' de '+total:'')+' entradas');
    if (page.next===null) return total==null || offset===total ? undefined : 'Faltan entradas';
    if (typeof page.next!=='string' || !page.items.length || (total!=null && offset>=total))
      return 'Paginación incompleta';
    let next:string|null;
    try {next=new URL(page.next).searchParams.get('offset');}
    catch {return 'Paginación interrumpida';}
    if (next===null || Number(next)!==offset) return 'Paginación interrumpida';
    if (offset===page.items.length && stop?.(page.items,total)) return;
    more?.();
  }
}

export type SpotifyList={id:string;name:string;snapshot?:string};
type ListsResult={items:SpotifyList[];invalid:number;problem?:string};
type ListRead={controller:AbortController;listeners:Set<(text:string)=>void>;result:Promise<ListsResult>};
let listRead:ListRead|undefined;

async function readLists(signal:AbortSignal,progress:(text:string)=>void):Promise<ListsResult> {
  const seen=new Set<string>(),items:SpotifyList[]=[];
  let invalid=0;
  const problem=await readSpotifyPages('lists',signal,row=>{
    if (!/^[a-zA-Z0-9]{22}$/.test(row?.id) || seen.has(row.id)) {invalid++;return;}
    seen.add(row.id);
    items.push({id:row.id,name:String(row.name || 'Sin título').slice(0,200),
      snapshot:typeof row.snapshot_id==='string' ? row.snapshot_id : undefined});
  },progress);
  return {items,invalid,problem};
}

export async function readPlaylists(signal=lifetime.signal,progress:(text:string)=>void=()=>{}):Promise<ListsResult> {
  signal.throwIfAborted();
  lifetime.signal.throwIfAborted();
  if (!listRead || listRead.controller.signal.aborted) {
    const controller=new AbortController(),listeners=new Set<(text:string)=>void>();
    const result=readLists(controller.signal,text=>listeners.forEach(listener=>listener(text))).finally(()=>{
      if (listRead?.controller===controller) listRead=undefined;
    });
    listRead={controller,listeners,result};
  }
  const job=listRead;
  return new Promise((resolve,reject)=>{
    const notify=(text:string)=>progress(text);
    function cleanup() {
      signal.removeEventListener('abort',cancel);
      job.listeners.delete(notify);
      if (!job.listeners.size && listRead===job) job.controller.abort();
    }
    function cancel() {cleanup();reject(signal.reason);}
    job.listeners.add(notify);
    signal.addEventListener('abort',cancel,{once:true});
    void job.result.then(value=>{cleanup();resolve(value);},error=>{cleanup();reject(error);});
  });
}

export async function playlists(signal=lifetime.signal) {
  const {items,problem}=await readPlaylists(signal);
  if (problem) throw new Error(problem);
  return items;
}

const playbackFailure:Record<string,string>={
  install:'Instala Spotify en este teléfono para reproducir desde DQueue.',
  login:'Inicia sesión en Spotify en este teléfono con la misma cuenta que usas en DQueue.',
  authorize:'La autorización de Spotify para reproducir se canceló o fue denegada.',
  registration:'Spotify no aceptó el registro de DQueue para reproducir en Android.',
  premium:'Necesitas Spotify Premium para elegir canciones desde DQueue.',
  timeout:'Spotify tardó en responder. Vuelve a pulsar reproducir.',
};

async function playOnPhone(uris:string[]):Promise<'phone'|'partial'> {
  const bridge=(window as Window & {DQueueSpotify?:{
    play(id:string,clientId:string,uris:string):void;
    cancel(id:string):void;
  }}).DQueueSpotify;
  if (!bridge) throw new Error('Actualiza DQueue para iniciar Spotify desde este teléfono.');
  const clientId=await spotifyClientId();
  if (!active || closed) throw new Error('Sesión cerrada.');
  return new Promise((resolve,reject)=>{
    const id=crypto.randomUUID();
    function cleanup() {
      clearTimeout(timer);
      window.removeEventListener('dqueue-spotify',done);
      lifetime.signal.removeEventListener('abort',cancel);
    }
    function fail(message:string) {
      cleanup();
      reject(new Error(message));
    }
    function cancel() {
      bridge?.cancel(id);
      fail('Sesión cerrada.');
    }
    function done(event:Event) {
      const result=(event as CustomEvent<{id:string;status:string}>).detail;
      if (result?.id!==id) return;
      if (result.status==='ok' || result.status==='partial') {
        cleanup();
        resolve(result.status==='ok' ? 'phone' : 'partial');
      } else fail(playbackFailure[result.status] ?? 'No se pudo iniciar Spotify en este teléfono.');
    }
    const timer=setTimeout(()=>{
      bridge.cancel(id);
      fail(playbackFailure.timeout);
    },65000);
    window.addEventListener('dqueue-spotify',done);
    lifetime.signal.addEventListener('abort',cancel);
    try {bridge.play(id,clientId,JSON.stringify(uris));}
    catch {fail('No se pudo iniciar Spotify en este teléfono.');}
  });
}

export async function play(uris:string[],resume=false):Promise<'device'|'phone'|'partial'> {
  try {
    await startPlayback(resume ? undefined : uris);
    return 'device';
  } catch (error) {
    if (inApk && error instanceof SpotifyError && error.noActiveDevice) return playOnPhone(uris);
    throw error;
  }
}

// Read on an explicit edit only. Do not poll, store the player's state, or
// start a paused or unrelated device just to replace its pending selection.
export async function playingNow(timeoutMs=3500) {
  if (!inApk || !canSync() || !(await session()).canReadPlayer) return;
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),timeoutMs);
  try {
    const state=await spotify('me/player','GET',undefined,controller.signal);
    if (state?.item?.type!=='track' || typeof state.item.uri!=='string') return;
    return {uri:state.item.uri as string,playing:state.is_playing===true,
      device:state.device?.id as string|undefined,ms:state.progress_ms as number,
      duration:state.item.duration_ms as number,at:performance.now()};
  } finally {clearTimeout(timeout);}
}

export async function replaceUpcoming(uris:string[],state:Awaited<ReturnType<typeof playingNow>>) {
  if (!state?.playing || !state.device || state.uri!==uris[0] || !canSync() ||
      !Number.isSafeInteger(state.ms) || state.ms<0 || !Number.isSafeInteger(state.duration)) return false;
  const elapsed=Math.round(performance.now()-state.at);
  if (elapsed>3000 || state.ms+elapsed+3000>=state.duration) return false;
  await spotify('me/player/play?device_id='+encodeURIComponent(state.device),'PUT',
    {uris,position_ms:state.ms+elapsed});
  return true;
}

function startPlayback(uris?:string[],device?:string) {
  const target=device ? '?device_id='+encodeURIComponent(device) : '';
  return spotify('me/player/play'+target,'PUT',uris ? {uris} : undefined);
}

export const webPlayerToken = async () => (await session()).access;
export async function playInBrowser(uri:string,device:string) {
  try {
    await startPlayback([uri],device);
  } catch (error) {
    if (error instanceof SpotifyError && error.status===404)
      throw new Error('Spotify perdió la conexión con esta pestaña. Vuelve a pulsar reproducir.');
    throw error;
  }
}
export function control(action: 'pause'|'next'|'previous'|'queue', uri: string) {
  const suffix = action === 'queue' ? '?uri=' + encodeURIComponent(uri) : '';
  return spotify('me/player/' + action + suffix, action==='pause' ? 'PUT' : 'POST');
}
