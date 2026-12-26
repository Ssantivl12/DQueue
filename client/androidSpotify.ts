export const hosted = globalThis.location?.origin==='https://dqueue.salguerosantiago.dev';
export const inApk = !hosted && /\bDQueueAndroid\/1\b/.test(globalThis.navigator?.userAgent ?? '');
export const redirectUri = hosted ? 'https://dqueue.salguerosantiago.dev/web/' : 'dev.dqueue.app.spotify://callback';
const base = 'https://dqueue.salguerosantiago.dev/api/mobile/';
const vault = (globalThis as any).DQueueVault as {takeLogin():string; read():string; save(value:string):boolean;wifi():boolean};
type Identity = {owner:string; name:string; refresh:string};
type Session = {library?:string;access:string; sync:string; expires:number};
let active:Identity|undefined;
let tokens:Session|undefined;
let renewing:Promise<Session>|undefined;
let closed = false;
const lifetime = new AbortController();

// Earlier browser grants lack the SDK permissions and cannot gain them by refreshing.
const webKey='dqueue-web-auth-streaming';
if (hosted) sessionStorage.removeItem('dqueue-web-auth');
function readLogin() {
  return hosted ? sessionStorage.getItem(webKey) : vault.read();
}
if (inApk || hosted) {
  localStorage.removeItem('spotify-pkce');
  localStorage.removeItem('spotify-client-id');
  localStorage.removeItem('sync-origin');
  try {
    const saved = JSON.parse(readLogin() || 'null');
    if (saved && /^[0-9a-f]{64}$/.test(saved.owner) && saved.refresh) active = saved;
  } catch {}
}
export const identity = () => active && {owner:active.owner, name:active.name};

export const version = '0.15.0';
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
    return info.code>19 ? info.version : version;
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

async function request(path:string, options:RequestInit, sync=false) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  if (closed) throw new Error('Sesión cerrada.');
  lifetime.signal.addEventListener('abort',stop);
  const release=sync ? watchNetwork(()=>{if (!canSync()) stop();}) : undefined;
  const timeout = setTimeout(stop,20000);
  try {
    return await fetch(base+path, {...options, credentials:'omit', redirect:'error',
      cache:'no-store', signal:controller.signal});
  } finally {
    clearTimeout(timeout);
    lifetime.signal.removeEventListener('abort', stop);
    release?.();
  }
}

export async function authorize(popup?:Window) {
  if (hosted && active) {location.reload();return;}
  if (active) throw new Error('Cierra la sesión actual primero.');
  const response = await request('config',{});
  if (!response.ok) throw new Error('No se pudo conectar con DQueue.');
  const {client_id} = await response.json();
  if (!/^[a-zA-Z0-9]{32}$/.test(client_id)) throw new Error('Configuración de Spotify inválida.');
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(64)));
  const state = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  save({verifier, state, expires: Date.now()+600000});
  const query = new URLSearchParams({
    client_id, response_type:'code', redirect_uri:redirectUri, state, show_dialog:hosted?'false':'true',
    code_challenge_method:'S256', code_challenge:base64url(new Uint8Array(digest)),
    scope:'playlist-read-private playlist-read-collaborative user-library-read user-modify-playback-state'+
      (hosted ? ' user-read-playback-state streaming user-read-email user-read-private' : ''),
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

async function exchange(body:Record<string,string>, expected?:string):Promise<Session> {
  const response = await request('session',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(body)});
  if (!response.ok) {
    if (expected) report(response.status===401 || response.status===403 ? 'expired':'unverified');
    throw new Error(response.status===403 ?
    'Spotify no autorizó la cuenta. Revisa User Management de DQueue.' :
    response.status===401 ? 'Vuelve a iniciar sesión en Spotify.' : 'No pudimos verificar Spotify. Intenta de nuevo.');
  }
  const result = await response.json();
  if (closed || !/^[a-f0-9]{64}$/.test(result.owner) || (expected && result.owner!==expected)
      || !result.refresh_token || !result.access_token || !result.sync_token)
    throw new Error('La cuenta no coincide. Vuelve a iniciar sesión.');
  const next = {owner:result.owner, name:String(result.name).slice(0,100), refresh:result.refresh_token};
  save(next);
  active = next;
  report('connected');
  return tokens = {library:result.library_key,access:result.access_token, sync:result.sync_token,
    expires:Date.now()+result.expires_in*1000};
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
  if (active) {
    try { await session(); }
    catch (error) {
      if (loginState==='expired') {save(null);active=undefined;}
      throw error;
    }
  } else if (query) await finishLogin(query);
  return identity();
}

async function session() {
  if (!active || closed) throw new Error('Conecta Spotify para continuar.');
  if (tokens && tokens.expires>Date.now()+30000) return tokens;
  if (!renewing) renewing = exchange({refresh_token:active.refresh},active.owner)
    .catch(error=>{ if (loginState!=='expired') report('unverified'); throw error; })
    .finally(()=>{renewing=undefined;});
  return renewing;
}

export function disconnect() {
  save(null);
  closed = true;
  lifetime.abort();
  const prior = tokens;
  tokens = active = undefined;
  if (prior) void fetch(base+'logout',{method:'POST',headers:{Authorization:'Bearer '+prior.sync},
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
export const research = (owner:string,after:number,gaps:unknown[],valid:()=>boolean) => relay(owner,'research',{pool:'recordings-v1',emotion:true,after,gaps},valid);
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
  constructor(readonly status:number, message:string, readonly retryAfter=0) { super(message); }
}

async function spotify(path:string, method='GET', body?:unknown, signal=lifetime.signal, retry=true):Promise<any> {
  if (method==='GET' && !canSync()) throw new Error(waitReason());
  const current = await session();
  if (method==='GET' && !canSync()) throw new Error(waitReason());
  const response = await fetch('https://api.spotify.com/v1/' + path, {
    method, credentials:'omit', redirect:'error', cache:'no-store', signal,
    headers:{Authorization:'Bearer ' + current.access, ...(body !== undefined && {'Content-Type':'application/json'})},
    body:JSON.stringify(body),
  });
  if (!response.ok) {
    if (response.status===401) {
      if (tokens===current) tokens=undefined;
      if (method==='GET' && retry) return spotify(path,method,body,signal,false);
      report('expired');
    }
    const errors: Record<number,string> = {
      401:'Desconecta Spotify y vuelve a iniciar sesión.',
      403:'Spotify denegó el acceso. Revisa tu cuenta, permisos y Premium.',
      404:'Abre Spotify y activa un dispositivo de reproducción. Luego vuelve a DQueue.',
      429:'Spotify limitó las solicitudes. Espera un momento y vuelve a intentar.',
    };
    const wait = Number(response.headers.get('Retry-After'));
    throw new SpotifyError(response.status, response.status===429 && wait>0
      ? 'Spotify limitó las solicitudes. Vuelve a intentar en '+Math.ceil(wait)+' s.'
      : errors[response.status] ?? 'Spotify no pudo completar la solicitud.', wait);
  }
  if (tokens===current) report('connected');
  if (method === 'GET' && response.status!==204) return response.json();
}

export async function scanPage(id:string, offset:number, signal:AbortSignal) {
  const path = id==='saved' ? 'me/tracks' : id==='lists' ? 'me/playlists' :
    /^[a-zA-Z0-9]{22}$/.test(id) ? 'playlists/'+id+'/items' : null;
  if (!path) throw new Error('Playlist inválida.');
  const limit = path.startsWith('me/') ? 50 : 100;
  const ctl=new AbortController();
  const stop=()=>ctl.abort();
  if (signal.aborted || closed) stop();
  signal.addEventListener('abort',stop);
  lifetime.signal.addEventListener('abort',stop);
  const timer=setTimeout(stop,30000);
  const release=watchNetwork(()=>{if (!canSync()) stop();});
  try {return await spotify(path+'?limit='+limit+'&offset='+offset,'GET',undefined,ctl.signal);}
  finally {
    clearTimeout(timer);
    release();
    signal.removeEventListener('abort',stop);
    lifetime.signal.removeEventListener('abort',stop);
  }
}

async function pages<T>(path: string, convert: (row: any) => T | undefined, signal?:AbortSignal) {
  const items: T[] = [];
  let unavailable = 0;
  for (let offset = 0; offset < 10000;) {
    const page = await spotify(path + '?limit=50&offset=' + offset,'GET',undefined,signal);
    for (const row of page.items) {
      const item = convert(row);
      if (item) items.push(item);
      else unavailable++;
    }
    if (!page.next) return {items,unavailable};
    if (!page.items.length) throw new Error('Spotify no completó la biblioteca.');
    offset+=page.items.length;
  }
  throw new Error('La lista supera las 10 000 pistas.');
}

export async function playlists() {
  const controller=new AbortController();
  const stop=()=>controller.abort();
  lifetime.signal.addEventListener('abort',stop);
  const timer=setTimeout(stop,25000);
  const release=watchNetwork(()=>{if (!canSync()) stop();});
  try {
    const result = await pages('me/playlists', row => row && {id:String(row.id), name:String(row.name), snapshot:row.snapshot_id},controller.signal);
    return result.items;
  } catch (error) {
    if (controller.signal.aborted) throw new Error('Spotify tardó demasiado. Vuelve a actualizar.');
    throw error;
  } finally { release();clearTimeout(timer);lifetime.signal.removeEventListener('abort',stop); }
}

export const play = (uris: string[]) => spotify('me/player/play','PUT',{uris});
export const webPlayerToken = async () => (await session()).access;
export async function playInBrowser(uri:string,device:string) {
  try {
    await spotify('me/player/play?device_id='+encodeURIComponent(device),'PUT',{uris:[uri]});
  } catch (error) {
    if (error instanceof SpotifyError && error.status===404)
      throw new Error('Spotify perdió la conexión con esta pestaña. Vuelve a pulsar reproducir.');
    throw error;
  }
}
export function control(action: 'pause'|'resume'|'next'|'previous'|'queue', uri: string) {
  const command = action === 'resume' ? 'play' : action;
  const suffix = action === 'queue' ? '?uri=' + encodeURIComponent(uri) : '';
  return spotify('me/player/' + command + suffix, ['pause','play'].includes(command) ? 'PUT' : 'POST');
}
