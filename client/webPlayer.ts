// The SDK lives in the browser. Only this tab's ready event supplies a playback target.
type State = {
  paused:boolean; position:number; duration:number;
  track_window:{current_track:{uri:string};previous_tracks:{uri:string}[];next_tracks?:{uri:string}[]};
};
type Player = {
  connect():Promise<boolean>;
  disconnect():void;
  activateElement():Promise<void>;
  getCurrentState():Promise<State|null>;
  pause():Promise<void>;
  resume():Promise<void>;
  nextTrack():Promise<void>;
  seek(position:number):Promise<void>;
  setVolume(value:number):Promise<void>;
  getVolume():Promise<number>;
  addListener(event:'ready',listener:(event:{device_id:string})=>void):void;
  addListener(event:'player_state_changed',listener:(state:State|null)=>void):void;
  addListener(event:string,listener:()=>void):void;
};
type SDK = {Player:new(options:{
  name:string;getOAuthToken:(send:(token:string)=>void)=>void;
})=>Player};
const browser=globalThis as typeof globalThis & {
  Spotify?:SDK;onSpotifyWebPlaybackSDKReady?:()=>void;
};
let loading:Promise<SDK>|undefined;

function loadSDK() {
  if (browser.Spotify?.Player) return Promise.resolve(browser.Spotify);
  if (!loading) loading=new Promise<SDK>((resolve,reject)=>{
    const script=document.createElement('script');
    const fail=()=>{
      clearTimeout(timer);
      script.remove();
      loading=undefined;
      reject(new Error('No se pudo cargar el reproductor de Spotify. Comprueba la conexión y los bloqueadores del navegador.'));
    };
    const timer=setTimeout(fail,15000);
    browser.onSpotifyWebPlaybackSDKReady=()=>{
      clearTimeout(timer);
      if (browser.Spotify?.Player) resolve(browser.Spotify);
      else fail();
    };
    script.src='https://sdk.scdn.co/spotify-player.js';
    script.onerror=fail;
    document.head.appendChild(script);
  });
  return loading;
}

const reconnect='No se pudo conectar el reproductor de esta pestaña. Vuelve a pulsar reproducir.';
const authorize='Desconecta y vuelve a conectar Spotify para autorizar la reproducción en DQueue.';
const autoplay='El navegador bloqueó el audio. Permite el sonido en esta pestaña y pulsa reproducir.';
export type Clock={uri:string;position:number;duration:number;paused:boolean;at:number};

export function webPlayer(token:()=>Promise<string>,start:(uri:string,device:string)=>Promise<void>,
  playing:(value:boolean)=>void,finished:(advancedTo?:string,transition?:boolean)=>void,error:(message:string)=>void,
  progress:(clock?:Clock)=>void,volumeChanged:(level:number)=>void,
  enqueue?:(uri:string,device:string)=>Promise<unknown>) {
  let player:Player|undefined, ready:Promise<string>|undefined, closed=false;
  let rejectReady:((reason:Error)=>void)|undefined;
  let expected='', last:{position:number;time:number;duration:number}|undefined;
  let queued:string|undefined;
  let confirmed=false, ownPlayback=false;
  let volume:number|undefined;
  let endCheck:ReturnType<typeof setTimeout>|undefined;

  // SDK callbacks can be delayed or missing. The clock only triggers a
  // local state check; never advance on elapsed time alone.
  function checkEnd(delay:number, retries=2) {
    clearTimeout(endCheck);
    const target=player, sample=last;
    if (!target || !sample || !sample.duration) return;
    endCheck=setTimeout(async()=>{
      const active=()=>target===player && last===sample && confirmed && !closed;
      if (!active()) return;
      const state=await Promise.race([target.getCurrentState().catch(()=>null),
        new Promise<null>(resolve=>setTimeout(()=>resolve(null),1000))]);
      if (!active()) return;
      if (state) changed(state);
      else if (retries) checkEnd(1500,retries-1);
    },delay);
  }

  function reset(reason:string) {
    clearTimeout(endCheck);
    rejectReady?.(new Error(reason));
    rejectReady=ready=undefined;
    const old=player;
    player=undefined;
    expected='';
    queued=undefined;
    confirmed=ownPlayback=false;
    progress();
    last=undefined;
    old?.disconnect();
    playing(false);
  }

  function changed(state:State|null) {
    if (!state) {
      last=undefined;
      confirmed=ownPlayback=false;
      playing(false);
      progress();
      return;
    }
    const uri=state.track_window.current_track?.uri;
    const elapsed=last ? last.position+performance.now()-last.time : 0;
    const nearEnd=!!last && last.duration>0 && elapsed>=last.duration-1500;
    if (uri!==expected || !expected) {
      // Only a local SDK event can signal Spotify advancing outside our selection.
      // Never use its next_tracks as candidates or control another Connect device.
      if (!state.paused && ownPlayback && (confirmed || !expected)) {
        // A confirmed queued track may already be playing during the
        // five-second handoff window. Do not pause it and lose the end.
        if (last && uri && uri===queued && last.duration>0 && elapsed>=last.duration-5500) {
          queued=undefined;
          expected=uri;
          last=undefined;
          changed(state);
          finished(uri,true);
          return;
        }
        last=undefined;
        expected='';
        ownPlayback=confirmed=false;
        playing(false);
        progress();
        void player?.pause().catch(()=>error(reconnect)).finally(()=>{if (nearEnd && !closed && !expected) finished(undefined,true);});
      }
      return;
    }
    confirmed=ownPlayback=true;
    // A provider loop can rewind the same URI without ever reporting pause.
    // Explicit seeks reset last before the SDK can emit their new position.
    if (!state.paused && nearEnd && last && last.duration>5000 &&
        state.position<Math.min(last.duration/2,10000) &&
        state.position<=Math.max(1000,elapsed-last.duration+1500)) {
      last=undefined;
      expected='';
      confirmed=ownPlayback=false;
      progress();
      playing(false);
      void player?.pause().catch(()=>error(reconnect)).finally(()=>{
        if (!closed && !expected) finished(undefined,true);
      });
      return;
    }
    progress({uri:expected,position:state.position,duration:state.duration,paused:state.paused,at:performance.now()});
    if (!state.paused) {
      last={position:state.position,time:performance.now(),duration:state.duration};
      checkEnd(Math.max(1000,state.duration-state.position+750));
      playing(true);
      return;
    }
    playing(false);
    clearTimeout(endCheck);
    // Spotify can report the end at the duration or rewind a completed single track to zero.
    // Do not advance on a normal pause, an initial paused state or a duplicate end event.
    const end=last && state.duration>0 && (state.position>=state.duration ||
      (state.position===0 && (state.track_window.previous_tracks?.at(-1)?.uri===expected ||
        last.position+performance.now()-last.time>=state.duration-1000)));
    last=undefined;
    if (end) {expected='';confirmed=false;finished();}
  }

  function connect() {
    if (closed) return Promise.reject(new Error('Sesión cerrada.'));
    if (ready) return ready;
    ready=loadSDK().then(sdk=>new Promise<string>((resolve,reject)=>{
      if (closed) return reject(new Error('Sesión cerrada.'));
      const instance=player=new sdk.Player({name:'DQueue Web',getOAuthToken:send=>{
        void token().then(value=>{if (instance===player) send(value);}).catch(()=>fail(authorize));
      }});
      const timeout=setTimeout(()=>fail(reconnect),15000);
      rejectReady=reason=>{clearTimeout(timeout);reject(reason);};
      function fail(message:string) {
        if (instance!==player) return;
        reset(message);
        error(message);
      }
      instance.addListener('ready',({device_id})=>{
        if (instance!==player) return;
        if (!device_id) return fail(reconnect);
        clearTimeout(timeout);
        rejectReady=undefined;
        if (volume!==undefined) void instance.setVolume(volume).catch(()=>{});
        else void instance.getVolume().then(v=>{
          if (instance===player && volume===undefined) volumeChanged(v);
        }).catch(()=>{});
        resolve(device_id);
      });
      instance.addListener('not_ready',()=>fail(reconnect));
      instance.addListener('initialization_error',()=>fail('Activa la reproducción de contenido protegido en el navegador y recarga DQueue.'));
      instance.addListener('authentication_error',()=>fail(authorize));
      instance.addListener('account_error',()=>fail('Necesitas Spotify Premium para reproducir en DQueue.'));
      function interrupted(message:string) {
        if (instance!==player) return;
        last=undefined;
        playing(false);
        error(message);
      }
      instance.addListener('autoplay_failed',()=>interrupted(autoplay));
      instance.addListener('playback_error',()=>interrupted('Spotify no pudo reproducir esta pista. Prueba otra canción.'));
      instance.addListener('player_state_changed',state=>{if (instance===player) changed(state);});
      void instance.connect().then(ok=>{if (!ok) fail(reconnect);}).catch(()=>fail(reconnect));
    })).catch(reason=>{if (!player) ready=undefined;throw reason;});
    return ready;
  }

  void connect().catch(reason=>{if (!closed) error(reason.message);});
  return {
    // Must run in the click/keyboard handler before the first asynchronous queue claim.
    activate() {
      if (player) void player.activateElement().catch(()=>error(autoplay));
      else void connect().catch(()=>{});
    },
    async play(uri:string,skip=false) {
      const device=await connect();
      const target=player;
      if (!target) throw new Error(reconnect);
      // A late skip may pick the very track already submitted. Consume it once
      // only if the SDK reports it at the front of this device's queue.
      let advance=false;
      if (skip && queued===uri && confirmed) {
        const current=expected;
        const state=await Promise.race([target.getCurrentState().catch(()=>null),
          new Promise<null>(resolve=>setTimeout(()=>resolve(null),250))]);
        if (target!==player) throw new Error(reconnect);
        if (expected===uri && confirmed) return;
        advance=expected===current && state?.track_window.current_track.uri===current &&
          state.track_window.next_tracks?.[0]?.uri===uri;
      }
      expected=uri;
      queued=undefined;
      confirmed=false;
      progress();
      playing(false);
      last=undefined;
      try {
        if (advance) await target.nextTrack();
        else await start(uri,device);
      }
      catch (reason) {
        if (target===player) reset(reconnect);
        throw reason;
      }
      if (target!==player) throw new Error(reconnect);
    },
    async queueNext(current:string,next:string) {
      if (!enqueue || !player || !last || !confirmed || expected!==current || queued) return;
      const target=player;
      // Treat an ambiguous response like a possible insertion. Repeating a POST
      // could append the same track twice to Spotify's queue.
      queued=next;
      const device=await connect();
      if (target!==player || expected!==current || queued!==next) return;
      await enqueue(next,device);
    },
    async pause() {
      last=undefined;
      if (expected) await player?.pause();
    },
    async seek(uri:string,ms:number) {
      const target=player;
      if (!target || !confirmed || expected!==uri) return;
      const wasPlaying=!!last;
      if (wasPlaying && last) last={...last,position:ms,time:performance.now()};
      await target.seek(ms);
      if (target===player && expected===uri) {
        const state=await target.getCurrentState();
        if (target===player && expected===uri && state?.track_window.current_track.uri===uri) changed(state);
      }
    },
    async volume(level:number) {
      if (!player) throw new Error(reconnect);
      await player.setVolume(level);
      volume=level;
    },
    async sample() {
      const target=player, uri=expected;
      if (!target || !uri || !confirmed) return;
      // A stalled SDK must not hold up the next track.
      const state=await Promise.race([target.getCurrentState(),
        new Promise<null>(resolve=>setTimeout(()=>resolve(null),250))]);
      if (target===player && uri===expected && state?.track_window.current_track?.uri===uri)
        return {uri,ms:state.position,duration:state.duration};
    },
    async toggle(uri:string) {
      const target=player;
      const state=target && expected===uri && await target.getCurrentState();
      if (!target || target!==player || !state || state.track_window.current_track?.uri!==uri) return false;
      if (state.paused) await target.resume();
      else {last=undefined;await target.pause();}
      return state.paused ? 'resume' : 'pause';
    },
    close() {closed=true;reset('Sesión cerrada.');},
  };
}
