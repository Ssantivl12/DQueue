import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, FlatList, Image, Linking, Platform, Pressable, SafeAreaView, StyleSheet, Text,
  TextInput, useWindowDimensions, View,
} from 'react-native';
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { StatusBar } from 'expo-status-bar';
import Feather from '@expo/vector-icons/Feather';

type Track = {
  id: number; title: string; artist: string; tags: string[]; tempo: number | null;
  loudness: number | null; audio_url: string | null; spotify_uri: string | null;
  source_url: string | null; license: string | null; seconds: number | null;
  ab_loudness?: number | null; onset_rate?: number | null;
};
type Playlist = { title: string; tracks: Omit<Track, 'id'>[]; unavailable?: number };
type Session = {
  id: string; title: string; revision: number; current_id: number | null; tracks: Track[];
  manual_queue: number[]; upcoming: number[]; direction: string;
  history: { id: number; action: string }[];
};
type Connection = {enabled: boolean; connected: boolean};
type Choice = {id: string; name: string};

const API = process.env.EXPO_PUBLIC_API_URL ?? (Platform.OS === 'web'
  ? (globalThis.location?.port === '8081' ? 'http://127.0.0.1:8000' : '')
  : 'http://10.0.2.2:8000');
const STORAGE_KEY = 'dqueue-session';
const POSITION_KEY = 'dqueue-position';
const ink = '#f7f5ff', muted = '#b3b1c0', quiet = '#aaa7bc', line = '#343342';
const accent = '#deef75', surface = '#12121b', raised = '#1c1c29';
const cover = require('./assets/contours.webp');
type Icon = React.ComponentProps<typeof Feather>['name'];

async function request<T>(path: string, body?: unknown, method?: string): Promise<T> {
  const response = await fetch(API + path, {
    method: method ?? (body === undefined ? 'GET' : 'POST'), credentials: 'include',
    ...(body !== undefined && { headers: {'Content-Type':'application/json'}, body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    let detail: unknown;
    try { detail = (await response.json()).detail; } catch {}
    throw new Error(response.status === 409 ? 'La sesión se actualizó. Intenta de nuevo.' :
      typeof detail === 'string' ? detail : 'Revisa los datos o vuelve a intentar.');
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

function button(label: string, onPress: () => void, opts: {
  primary?: boolean; disabled?: boolean; label?: string; active?: boolean; icon?: Icon; iconOnly?: boolean
} = {}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={opts.label ?? label}
    accessibilityState={{disabled: opts.disabled, selected: opts.active}}
    disabled={opts.disabled} onPress={onPress}
    style={({pressed}) => [s.button, opts.iconOnly && s.iconButton, opts.primary && s.primary,
      opts.active && s.selected, pressed && s.pressed,
      opts.disabled && s.disabled]}>
    {opts.icon && <Feather name={opts.icon} size={18} color={opts.primary ? '#1c230b' : ink} />}
    {!opts.iconOnly && <Text style={[s.buttonLabel, opts.primary && s.darkText]}>{label}</Text>}
  </Pressable>;
}

function time(value: number) {
  const secs = Math.floor(value || 0);
  return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
}

export default function App() {
  const {width} = useWindowDimensions();
  const wide = width >= 1024;
  const compact = width < 620;
  const player = useAudioPlayer(null);
  const status = useAudioPlayerStatus(player);
  const [session, setSession] = useState<Session>();
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [panel, setPanel] = useState<'import'|'spotify'|'credits'|null>(null);
  const [input, setInput] = useState('');
  const [connection, setConnection] = useState<Connection>();
  const [choices, setChoices] = useState<Choice[]>();
  const [selectedSpotify, setSelectedSpotify] = useState(false);
  const [showQueue, setShowQueue] = useState(false);
  const lock = useRef(false);
  const started = useRef(false);
  const loadedTrack = useRef<number|null>(null);
  const handled = useRef<string|null>(null);
  const seekOnLoad = useRef<number|null>(null);
  const generation = useRef(0);

  function persist(next: Session) {
    setSession(next);
    if (Platform.OS === 'web' && !next.tracks.some(track => track.spotify_uri)) {
      globalThis.localStorage?.setItem(STORAGE_KEY, next.id);
    }
  }

  async function openPlaylist(playlist: Playlist) {
    const next = await request<Session>('/api/sessions', playlist);
    if (session?.tracks.some(track => track.spotify_uri)) {
      await request(`/api/sessions/${session.id}`, undefined, 'DELETE');
    }
    player.pause();
    loadedTrack.current = null;
    seekOnLoad.current = null;
    handled.current = null;
    setSearch('');
    setPanel(null);
    setNotice(playlist.unavailable ? `Spotify no devolvió ${playlist.unavailable} entradas reproducibles.` : '');
    persist(next);
    setSelectedSpotify(next.tracks.some(track => Boolean(track.spotify_uri)));
  }

  async function run(task: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setMessage('');
    try { await task(); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'La acción falló.'); }
    finally { lock.current = false; setBusy(false); }
  }

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    (async () => {
      try {
        if (Platform.OS === 'web') {
          const identity = globalThis.localStorage?.getItem(STORAGE_KEY);
          if (identity) {
            try { persist(await request<Session>(`/api/sessions/${identity}`)); return; }
            catch { globalThis.localStorage?.removeItem(STORAGE_KEY); }
          }
        }
        await openPlaylist(await request<Playlist>('/api/demo'));
      } catch (error) { setMessage(String(error)); }
      finally { setLoading(false); }
    })();
    request<Connection>('/api/spotify/status').then(setConnection).catch(() => {});
  }, []);

  const byId = useMemo(() => new Map(session?.tracks.map(track => [track.id, track])), [session?.tracks]);
  const passed = useMemo(() => new Set(session?.history.map(event => event.id)), [session?.history]);
  const current = session?.current_id == null ? undefined : byId.get(session.current_id);
  const queue = session ? [...session.manual_queue, ...session.upcoming]
    .map(id => byId.get(id)!).filter(Boolean) : [];
  const available = session ? session.tracks.length - session.history.length : 0;
  const complete = Boolean(session?.history.length && !current && available === 0);
  const coverage = session?.tracks.filter(t => t.tags.length || t.tempo != null ||
    t.loudness != null || t.ab_loudness != null || t.onset_rate != null).length ?? 0;
  const visible = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return (session?.tracks ?? []).filter(t => !query || `${t.title} ${t.artist}`.toLocaleLowerCase().includes(query));
  }, [session?.tracks, search]);

  function playAudio(track: Track) {
    if (!track.audio_url) return;
    if (loadedTrack.current !== track.id) {
      const uri = API ? API + track.audio_url : new URL(track.audio_url, globalThis.location.href).href;
      seekOnLoad.current = null;
      if (Platform.OS === 'web') {
        try {
          const position = JSON.parse(globalThis.localStorage?.getItem(POSITION_KEY) ?? 'null');
          if (position?.session === session?.id && position?.track === track.id &&
              Number.isFinite(position.seconds) && position.seconds > 0 && position.seconds < (track.seconds ?? 32)) {
            seekOnLoad.current = position.seconds;
          }
        } catch {}
      }
      player.replace(uri);
      loadedTrack.current = track.id;
    }
    player.play();
  }

  async function act(kind: string, data: Record<string, unknown> = {}, playNext = false) {
    if (!session) return;
    await run(async () => {
      let next: Session;
      try {
        next = await request(`/api/sessions/${session.id}/actions`, {kind, revision:session.revision, ...data});
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('La sesión se actualizó')) {
          persist(await request(`/api/sessions/${session.id}`));
        }
        throw error;
      }
      persist(next);
      if (next.current_id !== session.current_id || kind === 'restart') {
        generation.current += 1;
        player.pause();
        loadedTrack.current = null;
        seekOnLoad.current = null;
        if (Platform.OS === 'web') globalThis.localStorage?.removeItem(POSITION_KEY);
        const track = next.tracks.find(t => t.id === next.current_id);
        if (playNext && track) playAudio(track);
      }
    });
  }

  useEffect(() => {
    if (!current?.audio_url || !status.didJustFinish || loadedTrack.current !== current.id || busy) return;
    const key = `${session?.id}:${current.id}:${generation.current}`;
    if (handled.current === key) return;
    handled.current = key;
    void act('finish', {id: current.id}, true);
  }, [status.didJustFinish, current?.id, busy]);

  useEffect(() => {
    if (seekOnLoad.current === null || !status.isLoaded || loadedTrack.current !== current?.id) return;
    const seconds = seekOnLoad.current;
    seekOnLoad.current = null;
    void player.seekTo(seconds).catch(() => {
      setNotice('La pista se inició desde el principio.');
    });
  }, [status.isLoaded, status.currentTime, current?.id]);

  function play() {
    if (complete) {
      void act('restart');
    } else if (current?.audio_url) {
      if (status.playing) {
        player.pause();
        if (Platform.OS === 'web') {
          globalThis.localStorage?.setItem(POSITION_KEY, JSON.stringify({
            session:session?.id, track:current.id, seconds:status.currentTime,
          }));
        }
      } else playAudio(current);
    } else if (!current) {
      void act('play', {}, true);
    }
  }

  function sendSpotify() {
    if (!current?.spotify_uri) return;
    const uris = [current, ...queue].map(t => t.spotify_uri).filter(Boolean);
    void run(async () => {
      await request('/api/spotify/play', {uris});
      setNotice('Enviamos el orden visible a tu reproductor de Spotify.');
    });
  }

  function rate(field: 'song'|'placement', rating: 'like'|'dislike') {
    if (!session || !current) return;
    void run(async () => {
      await request(`/api/sessions/${session.id}/ratings`, {occurrence_id:current.id, [field]:rating});
      setNotice('Guardamos tu valoración para la evaluación.');
    });
  }

  function openSpotifyPanel() {
    const next = panel === 'spotify' ? null : 'spotify';
    setPanel(next);
    if (next && connection?.connected) {
      void run(async () => setChoices(await request<Choice[]>('/api/spotify/playlists')));
    }
  }

  function thumbnail(size: number, active = false) {
    return <View style={[s.thumb, {width:size,height:size}, active && s.thumbActive]}>
      <Image source={cover} style={s.thumbImage} accessibilityIgnoresInvertColors />
    </View>;
  }

  const library = <View style={s.library}>
    <View style={s.libraryHeading}><Feather name="layers" color={muted} size={19} />
      <Text accessibilityRole="header" style={s.libraryTitle}>Biblioteca</Text>
    </View>
    <Pressable
      accessibilityRole="button" accessibilityLabel="Catálogo de prueba"
      accessibilityState={{selected:session?.title === 'Contrastes', disabled:busy || loading}}
      disabled={busy || loading}
      onPress={() => {
        if (session?.title !== 'Contrastes') void run(async () => openPlaylist(await request<Playlist>('/api/demo')));
        else { setSearch(''); setShowQueue(false); setPanel(null); }
      }}
      style={s.librarySelection}>
      {thumbnail(42)}
      <View style={s.flex}>
        <Text style={s.trackTitle} numberOfLines={1}>Contrastes</Text>
        <Text style={s.secondary}>Catálogo de prueba</Text>
      </View>
    </Pressable>
    <View style={s.libraryActions}>
      {button('Importar playlist', () => setPanel(panel === 'import' ? null : 'import'), {icon:'upload'})}
      {button('Spotify', openSpotifyPanel, {icon:'headphones'})}
    </View>
    <View style={s.libraryBottom}>
      {button('Créditos', () => setPanel(panel === 'credits' ? null : 'credits'), {icon:'info'})}
    </View>
  </View>;

  const queuePanel = <View style={s.queuePanel}>
    <View style={s.titleRow}>
      <Text accessibilityRole="header" style={s.h2}>Cola</Text>
      <Feather name="list" size={18} color={muted} />
    </View>
    <Text style={s.secondary}>{available} por escuchar</Text>
    {current && <View style={s.nowCard}>
      {thumbnail(50, true)}
      <View style={s.flex}>
        <Text style={s.playingLabel}>{status.playing ? 'En reproducción' : 'Pista actual'}</Text>
        <Text style={s.trackTitle} numberOfLines={1}>{current.title}</Text>
      </View>
    </View>}
    {queue.length > 0 ? <Text style={s.queueHeading}>A continuación</Text>
      : <Text style={s.empty}>{complete ? 'Terminaste esta pasada.' : 'Reproduce una pista para ver qué sigue.'}</Text>}
    {queue.map((item, index) => <View key={item.id} style={s.queueRow}>
      <Text style={s.index}>{String(index + 1).padStart(2,'0')}</Text>
      <View style={s.flex}>
        <Text style={s.trackTitle} numberOfLines={1}>{item.title}</Text>
        <Text style={s.secondary} numberOfLines={1}>{session?.manual_queue.includes(item.id) ? 'Añadida por ti' : item.artist}</Text>
      </View>
    </View>)}
  </View>;

  const header = <View style={s.intro}>
    {(!showQueue || wide) && <>
      <View style={[s.hero,compact && s.heroCompact]}>
        <View style={s.heroText}>
          <Text style={s.heroLabel}>{session?.title === 'Contrastes' ? 'Playlist de prueba' : 'Playlist'}</Text>
          <Text style={[s.title,compact && s.titleCompact]} numberOfLines={3} accessibilityRole="header">
            {session?.title ?? 'Tu playlist'}
          </Text>
          <Text style={s.meta}>{session ? `${session.tracks.length} pistas · ${coverage} con datos musicales` : ''}</Text>
          <View style={s.heroActions}>
            {button(complete ? 'Otra pasada' : status.playing ? 'Pausar' : 'Reproducir', current?.spotify_uri ? sendSpotify : play,
              {icon:status.playing ? 'pause':'play',primary:true,disabled:busy || !session ||
                Boolean(current && !current.audio_url && (!current.spotify_uri || !connection?.connected))})}
          </View>
        </View>
        <Image source={cover} style={[s.heroImage,compact && s.heroImageCompact]} resizeMode="cover" />
      </View>
      {!wide && <View style={s.actions}>
        {button('Importar', () => setPanel(panel === 'import' ? null : 'import'), {icon:'upload'})}
        {button('Spotify', openSpotifyPanel, {icon:'headphones'})}
        {button('Créditos', () => setPanel(panel === 'credits' ? null : 'credits'), {icon:'info'})}
        {session?.title !== 'Contrastes' && button('Contrastes', () => void run(async () =>
          openPlaylist(await request<Playlist>('/api/demo'))), {icon:'disc'})}
      </View>}
    </>}
    {panel === 'import' && <View style={s.box}>
      <Text style={s.h2}>Importar playlist</Text>
      <TextInput accessibilityLabel="JSON de la playlist" style={[s.input, s.multiline]} value={input}
        onChangeText={setInput} multiline autoCapitalize="none" placeholder='Pega el JSON de la playlist'
        placeholderTextColor={muted}/>
      {button('Abrir playlist', () => void run(async () => {
        let playlist: Playlist;
        try { playlist = JSON.parse(input); } catch { throw new Error('El texto no es JSON válido.'); }
        await openPlaylist(playlist); setInput('');
      }), {primary:true, disabled:busy || !input.trim()})}
    </View>}
    {panel === 'spotify' && <View style={s.box}>
      <Text style={s.h2}>Playlists de Spotify</Text>
      {!connection?.enabled ? <Text style={s.secondary}>Configura Spotify según el README y abre la app web local.</Text>
        : !connection.connected ? button('Conectar Spotify', () => {
          globalThis.location.assign(new URL('/api/spotify/connect', globalThis.location.href).href);
        }, {primary:true}) : <>
          {choices?.map(choice => <View key={choice.id}>{button(choice.name, () => void run(async () => {
            await openPlaylist(await request<Playlist>(`/api/spotify/playlists/${choice.id}`));
          }), {disabled:busy})}</View>)}
          {button('Desconectar', () => void run(async () => {
            if (selectedSpotify) await openPlaylist(await request<Playlist>('/api/demo'));
            await request('/api/spotify/disconnect', {});
            setConnection({enabled:true, connected:false}); setChoices(undefined);
          }), {disabled:busy})}
        </>}
    </View>}
    {panel === 'credits' && <View style={s.box}>
      <Text style={s.trackTitle}>Kevin MacLeod · Incompetech</Text>
      <Text style={s.secondary}>Extractos de 32 s recortados y recodificados, CC BY 4.0</Text>
      <View style={s.actions}>
        {button('Catálogo original', () => void Linking.openURL('https://incompetech.com/music/royalty-free/music.html'))}
        {button('Licencia', () => void Linking.openURL('https://creativecommons.org/licenses/by/4.0/'))}
      </View>
    </View>}
    {wide || !showQueue ? <View style={s.sectionHeading}>
      <Text accessibilityRole="header" style={s.h2}>Pistas</Text>
      <View style={s.search}><Feather name="search" size={17} color={muted} />
        <TextInput accessibilityLabel="Buscar pistas" value={search} onChangeText={setSearch}
          placeholder="Buscar en la playlist" placeholderTextColor={muted} style={s.searchInput} />
      </View>
    </View> : queuePanel}
  </View>;

  const [showFeedback, setShowFeedback] = useState(false);
  const duration = status.duration || current?.seconds || 0;
  const progress = duration > 0 && loadedTrack.current === current?.id ?
    Math.min(100, Math.max(0, (status.currentTime / duration) * 100)) : 0;

  return <SafeAreaView style={s.safe}>
    <StatusBar style="light" />
    <View style={s.top}>
      <View style={s.brandMark}><Feather name="activity" size={21} color="#1b210b" /></View>
      <Text style={s.brand}>DQueue</Text>
      <View style={s.flex} />
      {!wide && button(showQueue ? 'Ver playlist' : 'Ver cola', () => {
        setShowQueue(!showQueue); setPanel(null);
      }, {icon:showQueue ? 'layers' : 'list'})}
    </View>
    {message ? <Text accessibilityRole="alert" style={s.error}>{message}</Text> : null}
    {notice ? <Text accessibilityLiveRegion="polite" style={s.notice}>{notice}</Text> : null}
    <View style={s.content}>
      {wide && library}
      {loading ? <View style={s.loading}><ActivityIndicator color={accent} accessibilityLabel="Cargando playlist" /></View> :
        <FlatList data={wide || !showQueue ? visible : []} keyExtractor={t => String(t.id)}
          keyboardShouldPersistTaps="handled" ListHeaderComponent={header}
          ListEmptyComponent={wide || !showQueue ? <Text style={s.empty}>No hay pistas para mostrar</Text> : undefined}
          contentContainerStyle={[s.list, compact && s.listCompact]} style={s.flex}
          renderItem={({item}) => {
            const active = item.id === current?.id, done = passed.has(item.id);
            const queued = session?.manual_queue.includes(item.id);
            return <View style={[s.row, active && s.rowActive]}>
              <Pressable accessibilityRole="button" accessibilityLabel={`Reproducir ${item.title}`}
                accessibilityState={{disabled:busy || done, selected:active}} disabled={busy || done}
                style={({pressed}) => [s.trackAction, pressed && !done && s.hover]}
                onPress={() => active ? play() : void act('play', {id:item.id}, true)}>
                <View style={s.trackIndex}>{active ? <Feather name="activity" size={16} color={accent} />
                  : <Text style={s.index}>{String(item.id).padStart(2,'0')}</Text>}</View>
                <View style={s.flex}>
                  <Text style={[s.trackTitle,active && s.activeText]} numberOfLines={1}>{item.title}</Text>
                  <Text style={s.secondary} numberOfLines={1}>{item.artist}{done ? ' · Ya pasó' : ''}</Text>
                </View>
                {!compact && item.tempo != null && <Text style={s.tempo}>{Math.round(item.tempo)} BPM</Text>}
              </Pressable>
              {button(queued ? 'En cola' : 'Añadir', () => void act('queue', {id:item.id}),
                {icon:queued ? 'check':'plus',iconOnly:true,label:`Añadir ${item.title} a la cola`,
                  disabled:busy || done || active || queued})}
            </View>;
          }} />}
      {wide && !loading && <FlatList data={[]} renderItem={() => null} style={s.sidebar}
        ListHeaderComponent={queuePanel} />}
    </View>
    <View style={s.footer}>
      <View style={[s.footerMain, compact && s.footerCompact]}>
        {current && !compact && thumbnail(48)}
        <View style={s.footerText}>
          <Text style={s.trackTitle} numberOfLines={1}>{current?.title ?? (complete ? 'Playlist recorrida' : 'Sin pista activa')}</Text>
          <Text style={s.secondary} numberOfLines={1}>{current?.artist ?? ''}</Text>
        </View>
        <View style={s.transport}>
          {current?.spotify_uri ? (connection?.connected ?
            button('Reproducir en Spotify', sendSpotify, {icon:'play',primary:true,disabled:busy}) :
            button('Abrir en Spotify', () => void Linking.openURL(`https://open.spotify.com/track/${current.spotify_uri!.slice(14)}`), {icon:'external-link'}))
            : button(complete ? 'Otra pasada' : status.playing ? 'Pausar' : 'Reproducir', play,
              {icon:complete ? 'repeat' : status.playing ? 'pause' : 'play',iconOnly:true,primary:true,
               disabled:loading || busy || !session || Boolean(current && !current.audio_url)})}
          {button(current?.spotify_uri ? 'Siguiente en DQueue' : 'Siguiente',
            () => current && void act('skip', {id:current.id}, true), {icon:'skip-forward',iconOnly:true,disabled:busy || !current})}
        </View>
        {current?.audio_url && <View style={[s.timeline, compact && s.timelineCompact]}>
          <Text style={s.timestamp}>{time(status.currentTime)}</Text>
          <View style={s.progressTrack}><View style={[s.progress, {width:`${progress}%`}]} /></View>
          <Text style={s.timestamp}>{time(duration)}</Text>
        </View>}
      </View>
      {current && <View style={s.footerOptions}>
        {[['seguir','Seguir'], ['calma','Más calma'], ['energia','Más energía']].map(([id,label]) =>
          <View key={id}>{button(label, () => void act('direction', {direction:id}),
            {active:session?.direction===id, disabled:busy})}</View>)}
        {!selectedSpotify && button('Valorar', () => setShowFeedback(!showFeedback),
          {active:showFeedback,icon:'message-circle',disabled:busy})}
      </View>}
      {current && !selectedSpotify && showFeedback && <View style={s.footerOptions}>
        {button('Me gusta la pista', () => rate('song','like'), {disabled:busy})}
        {button('Encajó', () => rate('placement','like'), {disabled:busy || !session?.history.length})}
        {button('No encajó', () => rate('placement','dislike'), {disabled:busy || !session?.history.length})}
      </View>}
    </View>
  </SafeAreaView>;
}

const s = StyleSheet.create({
  safe:{flex:1,backgroundColor:surface},
  flex:{flex:1,minWidth:0},
  top:{paddingHorizontal:24,minHeight:64,paddingVertical:8,flexDirection:'row',alignItems:'center',gap:10,
    borderBottomWidth:1,borderColor:line},
  brandMark:{width:32,height:32,borderRadius:8,alignItems:'center',justifyContent:'center',backgroundColor:accent},
  brand:{fontSize:25,fontWeight:'800',letterSpacing:-.8,color:ink},
  content:{flex:1,minHeight:0,flexDirection:'row'},
  loading:{flex:1,alignItems:'center',justifyContent:'center'},
  list:{paddingHorizontal:24,paddingBottom:24},
  listCompact:{paddingHorizontal:16},
  library:{width:198,padding:16,backgroundColor:'#161620',borderRightWidth:1,borderColor:line},
  libraryHeading:{flexDirection:'row',alignItems:'center',gap:12,marginBottom:20},
  libraryTitle:{color:ink,fontSize:16,fontWeight:'700'},
  librarySelection:{flexDirection:'row',alignItems:'center',gap:8,padding:8,borderRadius:10,backgroundColor:raised},
  libraryActions:{gap:4,marginTop:16},
  libraryBottom:{marginTop:'auto'},
  sidebar:{width:284,flexGrow:0,borderLeftWidth:1,borderColor:line,backgroundColor:'#161620'},
  intro:{paddingTop:20,paddingBottom:8,gap:12},
  hero:{minHeight:250,flexDirection:'row',backgroundColor:'#312f73',overflow:'hidden',borderRadius:18},
  heroCompact:{minHeight:204,borderRadius:14},
  heroText:{flex:1,minWidth:0,alignItems:'flex-start',justifyContent:'center',padding:24,gap:8,zIndex:1},
  heroImage:{width:'36%',height:'100%',position:'absolute',right:0,top:0},
  heroImageCompact:{width:'31%'},
  heroLabel:{fontSize:13,fontWeight:'600',color:'#eceaff'},
  title:{maxWidth:'62%',fontSize:54,lineHeight:59,fontWeight:'800',letterSpacing:-2,color:ink},
  titleCompact:{maxWidth:'77%',fontSize:38,lineHeight:43,letterSpacing:-1.4},
  meta:{color:'#e1ddff',fontSize:13,maxWidth:'66%'},
  heroActions:{flexDirection:'row',marginTop:8},
  titleRow:{flexDirection:'row',justifyContent:'space-between',alignItems:'center'},
  h2:{fontSize:22,fontWeight:'700',color:ink,letterSpacing:-.4},
  sectionHeading:{flexDirection:'row',flexWrap:'wrap',alignItems:'center',justifyContent:'space-between',gap:8,marginTop:8},
  actions:{flexDirection:'row',flexWrap:'wrap',gap:6},
  box:{padding:16,borderWidth:1,borderColor:line,borderRadius:12,backgroundColor:raised,gap:8,alignItems:'flex-start'},
  input:{alignSelf:'stretch',minHeight:44,borderWidth:1,borderColor:line,paddingHorizontal:12,paddingVertical:8,
    borderRadius:8,color:ink,backgroundColor:surface,fontSize:14,minWidth:134},
  multiline:{minHeight:94,textAlignVertical:'top'},
  search:{flexDirection:'row',alignItems:'center',paddingHorizontal:12,gap:8,borderRadius:8,backgroundColor:raised},
  searchInput:{minHeight:42,width:150,color:ink,fontSize:13},
  button:{minHeight:40,justifyContent:'center',alignItems:'center',paddingHorizontal:12,paddingVertical:7,
    borderRadius:8,flexDirection:'row',gap:8,backgroundColor:raised},
  iconButton:{width:40,paddingHorizontal:0},
  primary:{backgroundColor:accent,borderRadius:20},
  pressed:{opacity:.76},
  hover:{backgroundColor:'#292839'},
  selected:{backgroundColor:'#383749'},
  disabled:{opacity:.42},
  buttonLabel:{fontSize:13,fontWeight:'600',color:ink},
  darkText:{color:'#1c230b'},
  row:{minHeight:56,flexDirection:'row',alignItems:'center',gap:8,borderBottomWidth:1,borderColor:'#272635',
    paddingRight:4,borderRadius:8},
  rowActive:{backgroundColor:'#292839'},
  trackAction:{flex:1,minWidth:0,flexDirection:'row',alignItems:'center',gap:10,minHeight:56,paddingVertical:6,
    paddingHorizontal:8,borderRadius:8},
  trackIndex:{width:28,alignItems:'center'},
  index:{color:quiet,fontSize:12,fontWeight:'600',fontVariant:['tabular-nums']},
  tempo:{color:muted,fontSize:12,fontVariant:['tabular-nums']},
  trackTitle:{fontSize:14,color:ink,fontWeight:'600'},
  activeText:{color:accent},
  secondary:{fontSize:12,color:muted,marginTop:3},
  queuePanel:{padding:16},
  queueHeading:{color:ink,fontSize:14,fontWeight:'700',marginTop:20,marginBottom:8},
  queueRow:{borderTopWidth:1,borderColor:line,flexDirection:'row',alignItems:'center',paddingVertical:10,gap:12},
  thumb:{borderRadius:8,overflow:'hidden',backgroundColor:'#312f73'},
  thumbActive:{borderColor:accent,borderWidth:1},
  thumbImage:{width:'100%',height:'100%'},
  nowCard:{padding:10,backgroundColor:raised,borderRadius:10,flexDirection:'row',gap:10,alignItems:'center',marginTop:16},
  playingLabel:{fontSize:11,color:accent,fontWeight:'600',marginBottom:3},
  empty:{color:muted,fontSize:13,marginVertical:16,lineHeight:20},
  footer:{backgroundColor:'#1c1b29',borderTopWidth:1,borderColor:line,paddingHorizontal:16,paddingVertical:8,gap:8},
  footerMain:{flexDirection:'row',alignItems:'center',gap:12},
  footerCompact:{gap:8,flexWrap:'wrap'},
  footerText:{flex:1,minWidth:110},
  transport:{flexDirection:'row',gap:4,alignItems:'center'},
  timeline:{flex:1,alignItems:'center',gap:8,flexDirection:'row',maxWidth:460},
  timelineCompact:{flexBasis:'100%'},
  timestamp:{fontSize:11,color:muted,fontVariant:['tabular-nums']},
  progressTrack:{height:4,borderRadius:2,backgroundColor:'#454458',flex:1,overflow:'hidden'},
  progress:{height:4,backgroundColor:accent},
  footerOptions:{flexDirection:'row',flexWrap:'wrap',gap:6},
  error:{backgroundColor:'#4a262b',color:'#ffd7de',paddingHorizontal:20,paddingVertical:8},
  notice:{backgroundColor:'#272936',color:ink,paddingHorizontal:20,paddingVertical:6},
});
