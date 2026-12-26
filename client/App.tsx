import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, FlatList, Image, Linking, Modal, Platform, Pressable, SafeAreaView, ScrollView, StyleSheet, Text,
  TextInput, useWindowDimensions, View,
} from 'react-native';
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { StatusBar } from 'expo-status-bar';
import Feather from '@expo/vector-icons/Feather';
import * as mobile from './androidSpotify';
import { inApk } from './androidSpotify';
import {bindDrawerSwipe,usePhoneNavigation} from './phoneNavigation';
import {ArtEditor,PlaylistArt} from './playlistArt';
import * as phone from './phoneStore';
import {measureLibrary, watchLibrary, updateLibrary, openMusic, type Report} from './libraryCoverage';
import {feelings,type Choice as FeelingChoice,type Dimensions,type Profile} from './emotion';
import * as engine from './phoneQueue';

export type Track = {
  link?:'missing'|'unavailable'|'unknown'|'labeled'|'features';
  emotion?:Profile;privateKey?:string;recordingKey?:string; recording_id?:string|null; label?:string; ambiences?:string[]; localEnergy?:number;
  id: number; title: string; artist: string; tags: string[]; tempo: number | null;
  loudness: number | null; audio_url: string | null; spotify_uri: string | null;
  source_url: string | null; license: string | null; seconds: number | null;
  ab_loudness?: number | null; onset_rate?: number | null; styles?: string[];
};
export type Playlist = { title: string; tracks: Omit<Track, 'id'>[]; unavailable?: number };
export type Session = {
  anchor?:number; rejected?:number; skips?:number; automatic?:number; reviews?:PassReview[];
  votes?: Record<string,{sum:number;count:number}>;
  id: string; title: string; revision: number; pass_number: number; current_id: number | null; tracks: Track[];
  manual_queue: number[]; upcoming: number[]; direction: string; direction_supported?: boolean | null;
  history: { id: number; action: string }[];
};
type Neighbors = {
  ambiences: string[];
  occurrence_id: number; energy_label: string | null; energy_estimate: number | null;
  neighbors: {id: number; distance: number}[];
};
type Connection = {enabled: boolean; connected: boolean};
type Choice = {id: string; name: string;snapshot?:string};
const favorites:Choice={id:'saved',name:'Mis me gusta'};
type CatalogStatus = {
  pipeline?: {stage:string; status:string; scope:string};
  downloads?: {bytes:number; total:number; complete:number; files:number};
  archive_bytes?: Record<string,number>;
  processed_mood_shards?: number;
  recordings_with_features?: number;
  genre_research?: {recordings_matched_to_acousticbrainz:number};
  unambiguous_isrc_codes?: number;
};

const API = inApk ? '' : process.env.EXPO_PUBLIC_API_URL ?? (Platform.OS === 'web'
  ? (globalThis.location?.port === '8081' ? 'http://127.0.0.1:8000' : '')
  : 'http://10.0.2.2:8000');
const STORAGE_KEY = 'dqueue-session';
const POSITION_KEY = 'dqueue-position';
const PERIOD_KEY = 'dqueue-use-period';

function period() {
  return ['madrugada', 'mañana', 'tarde', 'noche'][Math.floor(new Date().getHours()/6)];
}
const ink = '#f8f8ff', muted = '#b4bfd7', quiet = '#95abca', line = '#233050';
const accent = '#ff8149', aqua='#5ae4fa', surface = '#090918', raised = '#131c36';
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

function CatalogPanel() {
  const [state,setState] = useState<CatalogStatus>();
  const [failed,setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function update() {
      try {
        const data = await request<CatalogStatus>('/api/catalog/stats');
        if (active) {setState(data);setFailed(false);}
      } catch {
        if (active) setFailed(true);
      } finally {
        if (active) timer = setTimeout(update,15000);
      }
    }
    void update();
    return () => {active = false; clearTimeout(timer);};
  },[]);
  const pipeline = state?.pipeline;
  const download = state?.downloads;
  const bytes = download?.bytes ?? Object.values(state?.archive_bytes ?? {}).reduce((a,b)=>a+b,0);
  const percent = download?.total ? Math.min(100, 100*bytes/download.total) : null;
  const gb = (n:number) => (n/1e9).toLocaleString('es-ES',{minimumFractionDigits:2, maximumFractionDigits:2});
  const stages:Record<string,string> = {
    references:'Preparando Jamendo y DEAM',verify_sample:'Verificando la muestra',
    mood_sample:'Procesando la muestra',verify_genre:'Verificando estilos', genres:'Cruzando estilos',
    verify_acoustic:'Descargando y verificando rasgos acústicos',acoustic:'Procesando rasgos acústicos',
    genre_cross:'Cruzando grabaciones y estilos',verify_identity:'Descargando y verificando MusicBrainz',
    identity:'Construyendo el índice de grabaciones',verify_high:'Verificando predicciones de ánimo',
    aggregate_moods:'Agrupando predicciones de ánimo',final_cross:'Cruzando las tablas finales',
    validate:'Comprobando resultados',published:'Catálogo preparado',
  };
  return <View style={s.box}>
    <Text accessibilityRole="header" style={s.h2}>Datos musicales</Text>
    {failed && <Text style={s.error}>No se pudo actualizar. Reintentando…</Text>}
    {!state && !failed && <ActivityIndicator color={accent}/>}
    {state && <>
      <Text style={s.trackTitle}>{pipeline?.status === 'failed' ? 'Proceso interrumpido' :
        pipeline ? stages[pipeline.stage] ?? 'Procesando predicciones de ánimo' : 'Catálogo local'}</Text>
      {bytes > 0 && <Text style={s.secondary}>Descarga · {gb(bytes)}{download ? ' de '+gb(download.total) : ''} GB
        {percent != null ? ' · '+percent.toFixed(1)+' %' : ''}</Text>}
      {percent != null && <View style={[s.meter,{flex:0,width:'100%'}]} accessibilityRole="progressbar"
          accessibilityLabel="Descarga de archivos" accessibilityValue={{min:0,max:100,now:Math.floor(percent)}}>
        <View style={[s.progress,{width:`${percent}%`}]}/>
      </View>}
      {download && <Text style={s.secondary}>{download.complete} de {download.files} archivos grandes recibidos</Text>}
      <Text style={s.secondary}>{(state.recordings_with_features ?? 0).toLocaleString('es-ES')} grabaciones en el catálogo
        {' · '}{(state.genre_research?.recordings_matched_to_acousticbrainz ?? 0).toLocaleString('es-ES')} con estilos</Text>
      {pipeline?.scope === 'full' && <Text style={s.secondary}>{state.processed_mood_shards ?? 0} de 30 lotes de ánimo procesados</Text>}
      {state.unambiguous_isrc_codes != null && <Text style={s.secondary}>{state.unambiguous_isrc_codes.toLocaleString('es-ES')} códigos ISRC sin ambigüedad</Text>}
      <Text style={s.hint}>Se actualiza cada 15 segundos. El porcentaje indica la descarga. El cruce y la validación pueden continuar después.</Text>
    </>}
  </View>;
}

function button(label: string, onPress: () => void, opts: {
  primary?: boolean; disabled?: boolean; label?: string; active?: boolean; icon?: Icon; iconOnly?: boolean; panel?:boolean; player?:boolean
} = {}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={opts.label ?? label}
    aria-pressed={opts.active} accessibilityState={{disabled: opts.disabled, selected: opts.active}}
    disabled={opts.disabled} onPress={onPress}
    style={({pressed}) => [s.button, opts.player && s.playerButton, opts.panel && s.panelButton, opts.iconOnly && s.iconButton,
      opts.primary && s.primary, opts.panel && opts.primary && s.panelPrimary,
      opts.active && s.selected, (opts.panel || opts.player) && opts.active && s.menuActive, pressed && s.pressed,
      opts.disabled && s.disabled]}>
    {opts.icon && <Feather name={opts.icon} size={18} color={opts.primary ? '#170d11' : ink} />}
    {!opts.iconOnly && <Text style={[s.buttonLabel, opts.panel && s.panelLabel, opts.primary && s.darkText]}>{label}</Text>}
  </Pressable>;
}

function panelButton(label:string,onPress:()=>void,options:Parameters<typeof button>[2]={}) {
  return button(label,onPress,{...options,panel:true});
}

function playerButton(label:string,onPress:()=>void,options:Parameters<typeof button>[2]={}) {
  return button(label,onPress,{...options,player:inApk});
}

function Details({title,text}:{title:string;text:string}) {
  const [open,setOpen]=useState(false);
  return <>
    <Pressable accessibilityRole="button" accessibilityLabel={title} aria-expanded={open} onPress={()=>setOpen(!open)}
      style={({pressed})=>[s.syncLine,s.disclosure,pressed && s.pressed]}>
      <Text style={[s.trackTitle,s.flex,s.activeText]}>{title}</Text>
      <Feather name={open?'chevron-up':'chevron-down'} size={18} color={aqua}/>
    </Pressable>
    {open && <Text style={s.hint}>{text}</Text>}
  </>;
}

function FeelingEditor({track,save,busy}:{track:Track;save:(choice:FeelingChoice)=>void;busy:boolean}) {
  const [v,setV]=useState<number>();
  const [a,setA]=useState<number>();
  const [tags,setTags]=useState<string[]>([]);
  const [editing,setEditing]=useState(false);
  const [reset,setReset]=useState(false);
  const profile=track.emotion;
  if (!profile) return null;
  const score=(n?:number)=>n==null ? '—' : Math.round(n*100);
  function summary(title:string,values:Dimensions) {
    const labels=Object.entries(values.scores ?? {}).filter(([,p])=>p>=.5)
      .sort((x,y)=>y[1]-x[1]).slice(0,4).map(([key,p])=>
        (feelings.find(([id])=>id===key)?.[1] ?? key.replace(/_/g,' '))+' '+score(p));
    return <View style={{gap:3}}>
      <Text style={s.trackTitle}>{title}</Text>
      <Text style={s.hint}>Valencia {score(values.valence)} · Activación {score(values.arousal)}</Text>
      {!!labels.length && <Text style={s.secondary}>{labels.join(' · ')}</Text>}
    </View>;
  }
  const axis=(title:string,left:string,right:string,value:number|undefined,set:(n:number)=>void)=>
    <View style={{gap:5}}>
      <Text style={s.hint}>{title} · {left} a {right}</Text>
      <View style={s.actions}>{[0,1,2,3,4].map(n=><View key={n} style={{flex:1,minWidth:48}}>
        {panelButton(String(n+1),()=>set(n),{active:value===n,label:title+' '+(n+1),disabled:busy})}
      </View>)}</View>
    </View>;
  return <View style={{gap:10}}>
    {summary(track.spotify_uri?'Base común estimada':'Estimación local',profile.base)}
    {profile.count>0 && summary('Mi interpretación · '+profile.count+(profile.count===1?' respuesta':' respuestas'),profile.mine)}
    <Text style={s.hint}>Agrado y energía de 0 a 100. Un guion indica que faltan datos.</Text>
    {!editing ? panelButton('Cómo me hace sentir',()=>setEditing(true),{icon:'heart',disabled:busy}) : <>
      {axis('Valencia','desagradable','agradable',v,setV)}
      {axis('Activación','en calma','con energía',a,setA)}
      <Text style={s.hint}>Emociones opcionales · Puedes elegir varias</Text>
      <View style={s.actions}>{feelings.map(([key,name])=><View key={key}>
        {panelButton(name,()=>setTags(old=>old.includes(key)?old.filter(t=>t!==key):[...old,key]),
          {active:tags.includes(key),disabled:busy})}
      </View>)}</View>
      <Text style={s.hint}>Tus respuestas son privadas y ajustan tu cola.</Text>
      <View style={s.actions}>
        {panelButton('Guardar sensación',()=>{if(v!=null && a!=null)save({valence:v,arousal:a,tags});},
          {primary:true,disabled:busy || v==null || a==null})}
        {panelButton('Cancelar',()=>setEditing(false),{disabled:busy})}
      </View>
    </>}
    {profile.count>0 && !editing && (reset ? <View style={s.actions}>
      {panelButton('Borrar mis respuestas',()=>save({reset:true}),{disabled:busy})}
      {panelButton('Cancelar',()=>setReset(false),{disabled:busy})}
    </View> : panelButton('Restablecer esta canción',()=>setReset(true),{disabled:busy}))}
  </View>;
}

function CoveragePanel({busy,run,research}:{research:string;busy:boolean;run:(task:()=>Promise<void>)=>Promise<void>}) {
  const [report,setReport]=useState<Report>();
  const [last,setLast]=useState<phone.Counts>();
  useEffect(()=>{void phone.lastCounts().then(setLast).catch(()=>{});},[research]);
  const [status,setStatus]=useState('');
  const [days,setDays]=useState(7);
  const [tab,setTab]=useState<'sources'|'gaps'|'labels'|'partial'>('sources');
  const [page,setPage]=useState(0);
  const controller=useRef<AbortController|null>(null);
  useEffect(()=>()=>controller.current?.abort(),[]);
  function start() {
    void run(async()=>{
      const control=new AbortController();
      controller.current=control;
      setReport(undefined); setPage(0); setTab('sources');
      try { setReport(await measureLibrary(control.signal,setStatus)); }
      finally { controller.current=null; setStatus(''); }
    });
  }
  useEffect(()=>{
    window.addEventListener('dqueue-coverage',start);
    return ()=>window.removeEventListener('dqueue-coverage',start);
  });
  const due=report?.missing.filter(t=>t.days>=days) ?? [];
  const review=tab==='gaps' ? due : (tab==='partial' ? report?.partial : report?.unlabeled) ?? [];
  const count=tab==='sources' ? report?.breakdown.length ?? 0 : review.length;
  const begin=page*10, end=Math.min(count,begin+10);
  function ratio(n:number) {
    const total=report?.total ?? 0;
    return total ? n+' de '+total+' · '+(Math.floor(1000*n/total)/10).toLocaleString('es')+' %' : 'Sin muestra';
  }
  return <>
    <View style={s.box}>
      <Text accessibilityRole="header" style={s.h2}>Cobertura de tu música</Text>
      <Text style={s.hint}>Guardadas y playlists sin repetir canciones. Medir de nuevo requiere conexión.</Text>
      <Text style={s.trackTitle}>{research}</Text>
      {!report && !status && last && <Text style={s.hint}>
        Última medición guardada · {new Date(last.measured).toLocaleString('es')}{'\n'}
        {last.total} únicas · {last.acoustic} con acústica · {last.full} con las tres medidas · {last.labels} con ánimo
      </Text>}
      {status ? <>
        <Text style={s.trackTitle} accessibilityLiveRegion="polite">{status}</Text>
        {panelButton('Cancelar lectura',()=>controller.current?.abort(),{icon:'x'})}
      </> : panelButton(report ? 'Volver a medir' : 'Iniciar medición',start,{primary:true,disabled:busy,icon:'bar-chart-2'})}
    </View>
    {report && <>
      <View style={s.box}>
        <Text style={s.h2}>{report.complete ? 'Lectura completa' : 'Lectura parcial'}</Text>
        {!report.complete && <Text style={s.hint}>Los porcentajes solo incluyen lo leído. {report.stopped}</Text>}
        {report.listProblem && <Text style={s.hint}>Índice de playlists · {report.listProblem}</Text>}
        {report.invalidLists>0 && <Text style={s.hint}>{report.invalidLists} playlists sin identificar o repetidas</Text>}
        <Text style={s.hint}>{report.breakdown.slice(1).filter(t=>!t.problem).length} de {report.breakdown.length-1} playlists leídas · Guardadas {report.breakdown[0].problem ? 'incompletas' : 'leídas'}</Text>
        <Text style={s.h2}>{report.total} canciones únicas</Text>
        <Text style={s.trackTitle}>Con ánimo · {ratio(report.labels)}</Text>
        <Text style={s.trackTitle}>Con datos acústicos · {ratio(report.acoustic)}</Text>
        <Text style={s.hint}>Con las tres medidas · {ratio(report.full)}</Text>
        <Text style={s.hint}>{report.duplicates} repeticiones · {report.noCode} sin ISRC válido</Text>
        <Text style={s.hint}>{report.skipped} entradas excluidas</Text>
        <Details title="¿Cómo se calcula?" text="Unimos por ISRC o, si falta, por ID de Spotify. Dos ediciones pueden contar por separado. Excluimos archivos locales, episodios y pistas sin identificar. Contamos como acústica cualquier medida de tempo, sonoridad o frecuencia de ataques."/>
        {!!report.warning && <Text style={s.error}>{report.warning}</Text>}
      </View>
      <View style={s.box}>
        <View style={s.actions}>
          {panelButton('Por lista',()=>{setTab('sources');setPage(0);},{active:tab==='sources'})}
          {panelButton('Sin acústica · '+report.missing.length,()=>{setTab('gaps');setPage(0);},{active:tab==='gaps'})}
          {!!report.partial.length && panelButton('Acústica parcial · '+report.partial.length,()=>{setTab('partial');setPage(0);},{active:tab==='partial'})}
          {panelButton('Sin ánimo · '+report.unlabeled.length,()=>{setTab('labels');setPage(0);},{active:tab==='labels'})}
        </View>
        {tab==='gaps' && <>
          <Text style={s.hint}>Revisión manual desde la primera detección en este teléfono. La antigüedad se actualiza al medir.</Text>
          <View style={s.actions}>{[0,7,30].map(n=><View key={n}>{panelButton(n ? n+' días' : 'Todas',
            ()=>{setDays(n);setPage(0);},{active:days===n})}</View>)}</View>
          <Text style={s.trackTitle}>{due.length} para revisar</Text>
        </>}
        {tab==='sources' ? <>
          <Text style={s.hint}>Cada lista cuenta sus propias canciones únicas. El total general elimina también las repeticiones entre listas.</Text>
          {report.breakdown.slice(begin,end).map((row,i)=><View key={i}>
            <Text style={s.trackTitle}>{row.name}</Text>
            {!!row.problem && <Text style={s.hint}>{row.problem}</Text>}
            {(!row.problem || row.total>0) && <Text style={s.secondary}>{row.total} únicas · {row.acoustic} con acústica · {row.labels} con ánimo</Text>}
          </View>)}
        </> : review.slice(begin,end).map(t=><View key={t.code ?? t.id}>
          <Text style={s.trackTitle}>{t.name}</Text>
          <Text selectable style={s.hint}>Referencia · {t.ref.slice(0,12)}</Text>
          <Text selectable style={s.secondary}>{t.code ?? 'Sin ISRC válido'} · {tab==='gaps'
            ? (t.days ? t.days+' días' : 'Hoy') : t.features+' de 3 medidas'}</Text>
        </View>)}
        {count>10 && <View style={s.actions}>
          {panelButton('Anterior',()=>setPage(page-1),{disabled:!page})}
          {panelButton('Siguiente',()=>setPage(page+1),{disabled:end===count})}
          <Text style={s.hint}>{begin+1}–{end} de {count}</Text>
        </View>}
      </View>
    </>}
  </>;
}

export type PassReview = {
  pass_number: number; satisfaction: number; effort: number; corrections: number | null;
  automatic: number; corrections_per_ten: number | null;
};
type Summary = {
  current: {pass_number:number; selections:number; automatic:number; skipped:number; redirected:number};
  reviews: PassReview[];
  coverage: {total:number; with_recording_id:number; with_comparable_peer:number; with_styles:number;
    with_energy_estimate:number; comparable_pairs:number; possible_pairs:number};
};

function SessionSheet({session, close, saved}: {
  session: Session; close: () => void; saved: (next?:Session) => void;
}) {
  const path = `/api/sessions/${session.id}/review`;
  const [summary,setSummary] = useState<Summary>();
  const [satisfaction,setSatisfaction] = useState(0);
  const [effort,setEffort] = useState(0);
  const [corrections,setCorrections] = useState('');
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const initialized = useRef(false);
  useEffect(() => {
    let active = true;
    (inApk ? Promise.resolve(phone.summary(session)) : request<Summary>(path)).then(data => {
      if (!active) return;
      if (data.current.pass_number !== session.pass_number) {
        setError('La pasada cambió. Actualiza la sesión.');
        return;
      }
      setSummary(data);
      const last = data.reviews.find(r => r.pass_number === session.pass_number);
      if (!initialized.current && last) {
        setSatisfaction(last.satisfaction);
        setEffort(last.effort);
        setCorrections(last.corrections?.toString() ?? '');
      }
      initialized.current = true;
    }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [path,session.pass_number,session.revision]);

  async function save() {
    setBusy(true);
    try {
      if (inApk) {
        const automatic = session.automatic ?? 0;
        const review = {pass_number:session.pass_number,satisfaction,effort,automatic,
          corrections:corrections === '' ? null : Number(corrections),
          corrections_per_ten:corrections && automatic ? Math.round(Number(corrections)*100/automatic)/10 : null};
        const next = {...session,revision:session.revision+1,
          reviews:[...(session.reviews ?? []).filter(r=>r.pass_number!==session.pass_number),review]};
        await phone.save(next,'review',undefined,undefined,review);
        saved(next);
        return;
      }
      await request(path, {pass_number:session.pass_number, satisfaction, effort,
        corrections:corrections === '' ? null : Number(corrections)});
      saved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar.');
    } finally { setBusy(false); }
  }

  function scale(name:string, hint:string, value:number, change:(n:number) => void) {
    return <View style={{gap:6}}>
      <Text style={s.trackTitle}>{name}</Text>
      <Text style={s.hint}>{hint}</Text>
      <View style={s.footerOptions}>{[1,2,3,4,5].map(n =>
        <View key={n}>{panelButton(String(n), () => change(n),
          {active:value === n, label:`${name} ${n}`, disabled:busy})}</View>)}</View>
    </View>;
  }
  const stats = summary?.current;
  const data = summary?.coverage;
  const invalid = stats && Number(corrections) > stats.automatic;
  return <Modal transparent animationType="fade" onRequestClose={close}>
    <View style={s.shade}>
      <View style={s.sheet}>
        <View style={s.titleRow}>
          <Text accessibilityRole="header" style={[s.h2,s.flex]}>Mi sesión · Pasada {session.pass_number}</Text>
          {panelButton('Cerrar', close, {icon:'x',iconOnly:true,disabled:busy})}
        </View>
        <ScrollView contentContainerStyle={s.sheetBody} keyboardShouldPersistTaps="handled">
          {error ? <Text accessibilityRole="alert" style={s.error}>{error}</Text> : null}
          {!summary && !error && <ActivityIndicator color={accent}/>}
          {stats && stats.selections > 0 && <>
            <Text style={s.secondary}>{stats.automatic} selecciones automáticas · {stats.skipped} saltos · {stats.redirected} cambios de pista</Text>
            {scale('Satisfacción','1 Muy baja · 5 Muy alta',satisfaction,setSatisfaction)}
            {scale('Esfuerzo','1 Muy poco · 5 Mucho',effort,setEffort)}
            {stats.automatic > 0 && <>
              <Text style={s.trackTitle}>Correcciones opcionales</Text>
              <Text style={s.hint}>¿Cuántas elecciones automáticas tuviste que corregir? Excluye los cambios de ambiente que querías hacer.</Text>
              <TextInput accessibilityLabel="Correcciones" style={s.input} keyboardType="numeric"
                placeholder={`De 0 a ${stats.automatic}`} placeholderTextColor={muted} maxLength={5}
                value={corrections} editable={!busy}
                onChangeText={text => {if (/^\d*$/.test(text)) setCorrections(text);}}/>
              {invalid && <Text style={s.hint}>Máximo {stats.automatic} correcciones.</Text>}
            </>}
            {panelButton('Guardar valoración', () => void save(),
              {primary:true,disabled:busy || !effort || !satisfaction || invalid})}
            <Text style={s.hint}>Puedes editar tu valoración hasta la próxima pasada.</Text>
          </>}
          {summary && summary.reviews.length > 0 && <>
            <Text style={s.trackTitle}>Últimas valoraciones</Text>
            {summary.reviews.slice(-5).reverse().map(r =>
              <Text key={r.pass_number} style={s.secondary}>Pasada {r.pass_number} · Satisfacción {r.satisfaction}/5 · Esfuerzo {r.effort}/5
                {r.corrections_per_ten != null ? ` · ${r.corrections_per_ten} correcciones por 10` : ''}</Text>)}
          </>}
          {data && <>
            <Text style={s.trackTitle}>Datos de la playlist · {data.total} pistas</Text>
            <Text style={s.hint}>{data.with_recording_id} con identificador · {data.with_styles} con estilo · {data.with_energy_estimate} con intensidad estimada</Text>
            <Text style={s.hint}>{data.with_comparable_peer} con datos comparables a otra pista. {data.comparable_pairs} de {data.possible_pairs} pares comparten algún tipo de dato musical antes de tus etiquetas.</Text>
          </>}
        </ScrollView>
      </View>
    </View>
  </Modal>;
}

function time(value: number) {
  const secs = Math.floor(value || 0);
  return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
}

type PhonePage='phone'|'profile'|'files'|'sync'|'coverage'|'updates';

function RefreshBubble({pull,loading}:{pull:number;loading:boolean}) {
  const ready=pull===1;
  return <View pointerEvents="none" style={[s.refreshBubble,{top:loading?12:60*pull-48}]}>
    {loading ? <ActivityIndicator color={aqua} accessibilityLabel="Actualizando biblioteca"/> :
      <svg width="32" height="32" viewBox="0 0 32 32" role="progressbar"
        aria-label={ready?'Soltar para actualizar':'Progreso de actualización'}
        aria-valuenow={Math.round(100*pull)} aria-valuemin={0} aria-valuemax={100}>
        <circle cx="16" cy="16" r="12" stroke={line} strokeWidth="3" fill="none"/>
        <circle cx="16" cy="16" r="12" stroke={ready?accent:aqua} strokeWidth="3" strokeLinecap="round"
          fill="none" strokeDasharray={2*Math.PI*12} strokeDashoffset={(1-pull)*2*Math.PI*12} transform="rotate(-90 16 16)"/>
        <path d={ready?'M10 16l4 4 8-8':'M16 10v12m-5-5 5 5 5-5'} fill="none" stroke={ink}
          strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
      </svg>}
  </View>;
}

export default function App() {
  const {width} = useWindowDimensions();
  const wide = !inApk && width >= 1024;
  const compact = width < 620;
  const player = useAudioPlayer(null,{updateInterval:1000});
  const status = useAudioPlayerStatus(player);
  const [session, setSession] = useState<Session>();
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [onlyUnlabeled,setOnlyUnlabeled] = useState(false);
  const [panel, setPanel] = useState<'import'|'spotify'|'local'|'credits'|'catalog'|PhonePage|null>(inApk ? 'phone' : null);
  const [account,setAccount] = useState(()=>inApk ? mobile.identity() : undefined);
  const [online,setOnline]=useState(()=>!inApk || navigator.onLine);
  const [waiting,setWaiting]=useState(mobile.waitingForLogin);
  const [loginState,setLoginState]=useState<mobile.LoginState>('checking');
  const [checkedAt,setCheckedAt]=useState('');
  const [updateState,setUpdateState]=useState('');
  const [drawer,setDrawer]=useState(false);
  const [refreshing,setRefreshing]=useState(false);
  const guest = useRef(false);
  const [hasLocal,setHasLocal] = useState(false);
  const [filterLists,setFilterLists]=useState('');
  const [shownLists,setShownLists]=useState(30);
  const [opening,setOpening]=useState('');
  const reading=useRef<AbortController|null>(null);
  const [libraryStatus,setLibraryStatus]=useState('Buscando playlists…');
  const [catalogVersion,setCatalogVersion]=useState(0);
  const [research,setResearch]=useState('Comprobando catálogo…');
  const [proposals,setProposals]=useState<boolean>();
  const [allowMobile,setAllowMobile]=useState(false);
  const [syncAllowed,setSyncAllowed]=useState(false);
  const [savedQueue,setSavedQueue]=useState(false);
  const [syncState,setSyncState] = useState('Comprobando…');
  const positionKey = inApk ? 'position-'+account?.owner : POSITION_KEY;
  const [pending,setPending] = useState(0);
  const [removeFiles,setRemoveFiles] = useState(false);
  const blobUrl = useRef('');
  const [input, setInput] = useState('');
  const [connection, setConnection] = useState<Connection>();
  const [choices, setChoices] = useState<Choice[]>();
  const [art,setArt]=useState(new Map<string,number>());
  const [editingArt,setEditingArt]=useState<Choice>();
  const shelfLists=useMemo(()=>[favorites,...(choices ?? [])],[choices]);
  useEffect(()=>{
    if (!inApk || !account) return;
    let current=true;
    phone.playlistArt(shelfLists.map(list=>list.id))
      .then(value=>{if(current) setArt(value);})
      .catch(()=>{if(current) setMessage('No se pudieron cargar los diseños de tus playlists.');});
    return ()=>{current=false;};
  },[account,shelfLists]);
  const [combineSpotify, setCombineSpotify] = useState(false);
  const [showQueue, setShowQueue] = useState(false);
  const [usePeriod, setUsePeriod] = useState(() =>
    !inApk && Platform.OS === 'web' && globalThis.localStorage?.getItem(PERIOD_KEY) === 'yes');
  const [showGraph, setShowGraph] = useState(false);
  const [showFeedback, setShowFeedback] = useState(false);
  const [showSummary, setShowSummary] = useState(false);
  const [lastCheck,setLastCheck]=useState('');
  const [stats,setStats]=useState<Awaited<ReturnType<typeof phone.proposalStats>>>();
  const diagnostics=inApk && (panel==='sync' || panel==='updates') && !drawer && !showGraph && !showSummary && !opening && !message && !notice;
  useLayoutEffect(()=>{
    if (!diagnostics) return;
    const vault=(window as any).DQueueVault;
    const frame=requestAnimationFrame(()=>vault?.diagnostics?.(true));
    return ()=>{cancelAnimationFrame(frame);vault?.diagnostics?.(false);};
  },[diagnostics]);
  useEffect(()=>{
    if (panel!=='sync' || !account || !proposals) return;
    let active=true;
    phone.proposalStats().then(value=>{if(active) setStats(value);}).catch(()=>{if(active) setStats(undefined);});
    return ()=>{active=false;};
  },[panel,account,proposals,research,libraryStatus,lastCheck]);
  const [graph, setGraph] = useState<Neighbors>();
  const [graphError, setGraphError] = useState('');
  const [ambienceDraft, setAmbienceDraft] = useState('');
  const lock = useRef(false);
  const started = useRef(false);
  const loadedTrack = useRef<number|null>(null);
  const playingTrack = useRef<number|null>(null);
  const seekOnLoad = useRef<number|null>(null);
  const spotifyStartedHere = useRef(false);
  const spotifySelection = useRef<string | undefined>(undefined);

  function persist(next: Session) {
    setSession(next);
    if (inApk && account && next.tracks.some(t=>t.spotify_uri)) {
      phone.cache('active-queue',next).then(()=>setSavedQueue(true)).catch(()=>setMessage('No se pudo guardar la cola en el teléfono.'));
    }
    if (!inApk && Platform.OS === 'web' && !next.tracks.some(track => track.spotify_uri)) {
      globalThis.localStorage?.setItem(STORAGE_KEY, next.id);
    }
  }

  async function releaseSession() {
    if (!inApk && session?.tracks.some(track => track.spotify_uri)) {
      await request(`/api/sessions/${session.id}`, undefined, 'DELETE');
    }
  }

  async function openPlaylist(playlist: Playlist,quick=false,signal?:AbortSignal) {
    if (!playlist.tracks.length) throw new Error('Esta biblioteca no tiene pistas disponibles.');
    if (!inApk) await pauseSpotifyPlayback();
    const updates=inApk && account && playlist.tracks.some(t=>t.spotify_uri)
      ? await phone.catalog().catch(()=>undefined) : undefined;
    const next = inApk ? await engine.create(playlist,updates,
      gaps=>phone.queueResearch(gaps).catch(()=>setResearch('No se pudieron guardar los pendientes.'))) : await request<Session>('/api/sessions', playlist);
    if (signal?.aborted) throw new Error('Lectura cancelada.');
    await releaseSession();
    if (quick && inApk) {
      const playing=engine.apply(next,'play',{id:1});
      displaySession(playing,playlist.unavailable);
      await playSelection(playing.tracks[0],playing);
    } else displaySession(next,playlist.unavailable);
  }

  function displaySession(next:Session, unavailable=0) {
    player.pause();
    if (blobUrl.current) URL.revokeObjectURL(blobUrl.current);
    blobUrl.current = '';
    setRemoveFiles(false);
    loadedTrack.current = null;
    seekOnLoad.current = null;
    playingTrack.current = null;
    spotifySelection.current = undefined;
    setShowGraph(false);
    setShowFeedback(false);
    setShowSummary(false);
    setSearch('');
    setOnlyUnlabeled(false);
    setShowQueue(false);
    setPanel(null);
    setNotice(unavailable ? `Hay ${unavailable} entradas sin reproducción disponible.` : '');
    persist(next);
  }

  function chooseAudio() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'audio/*';
    input.multiple = true;
    input.onchange = () => {
      const files = Array.from(input.files ?? []);
      if (!files.length) return;
      void run(async () => {
        try {
          guest.current=!mobile.identity();
          const next = await phone.importFiles(files,n=>setNotice(`Preparando ${n} de ${files.length}`));
          displaySession(next,files.length-next.tracks.length);
          setHasLocal(true);
        } catch (error) { setNotice(''); throw error; }
      });
    };
    input.click();
  }

  async function run(task: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setMessage('');
    if (inApk) setNotice('');
    try { await task(); }
    catch (error) { setMessage(inApk && error instanceof TypeError
      ? panel === 'spotify' || selectedSpotify ? 'Spotify necesita Internet. Puedes escuchar tus archivos sin conexión.'
        : 'No pudimos conectar con DQueue. Comprueba internet y vuelve a intentar.'
      : error instanceof Error ? error.message : 'La acción falló.'); }
    finally { lock.current = false; setBusy(false); setRefreshing(false); }
  }

  useEffect(() => {
    if (!inApk || !account) return;
    let mounted=true;
    const network=()=>{setAllowMobile(mobile.mobileSync());setSyncAllowed(mobile.canSync());};
    network();
    const release=mobile.watchNetwork(network);
    phone.cached<Session>('active-queue').then(value=>{if(mounted && value) setSavedQueue(true);}).catch(()=>{});
    setStats(undefined);setLastCheck('');
    setProposals(undefined);
    phone.proposalConsent().then(value=>{if (mounted) setProposals(value);})
      .catch(()=>{if (mounted) setMessage('No se pudo leer la preferencia de investigación.');});
    phone.resume().then(saved=>{if (mounted) setHasLocal(!!saved);})
      .catch(()=>{if (mounted) setMessage('No se pudo abrir la biblioteca local.');});
    const stop=phone.watchSync((n,status)=>{setPending(n);setSyncState(status);});
    const stopResearch=phone.watchResearch(setResearch,()=>setCatalogVersion(v=>v+1),setLastCheck);
    const stopLibrary=watchLibrary(setLibraryStatus,(items,fresh)=>{
      setChoices(items);
      if (fresh) setCheckedAt(new Date().toLocaleTimeString('es',{hour:'2-digit',minute:'2-digit'}));
    });
    return ()=>{mounted=false;release();stop();stopResearch();stopLibrary();};
  },[account]);

  useEffect(()=>{
    if (!inApk || !account || !catalogVersion || !session?.tracks.some(t=>t.privateKey)) return;
    let current=true;
    const id=session.id;
    Promise.all([phone.catalog(),session.tracks.some(t=>t.spotify_uri) ? engine.index() : Promise.resolve(new Uint8Array())]).then(([updates,bytes])=>{
      if (current) setSession(s=>s?.id===id ? engine.refreshTracks(s,bytes,updates) : s);
    }).catch(()=>{if(current) setResearch('Actualización pendiente al reabrir la lista.');});
    return ()=>{current=false;};
  },[catalogVersion,session?.id,account]);

  async function signOut() {
    player.pause();
    (window as any).DQueueVault?.playback?.('',false,0,0);
    await phone.pruneCache().catch(()=>{});
    if (blobUrl.current) URL.revokeObjectURL(blobUrl.current);
    mobile.disconnect();
    setSession(undefined);
    setConnection(undefined);
    setChoices(undefined);
    setArt(new Map());setEditingArt(undefined);
    setAccount(undefined);
    setHasLocal(false);
    setPanel('phone');
    location.reload();
  }

  function toTop() {
    if (Platform.OS==='web') document.getElementById('phone-scroll')?.scrollTo({top:0});
  }
  function home() {
    setDrawer(false);
    setShowQueue(false); setShowSummary(false); setShowGraph(false);
    setNotice(''); setMessage(''); setRemoveFiles(false);
    setSearch(''); setOnlyUnlabeled(false);
    setPanel(inApk ? 'phone' : null);
    toTop();
  }
  function goBack() {
    if (editingArt) {setEditingArt(undefined);return true;}
    if (drawer) {setDrawer(false);return true;}
    if (showGraph) {setShowGraph(false);return true;}
    if (showSummary) {setShowSummary(false);return true;}
    if (busy) return true;
    if (removeFiles) {setRemoveFiles(false);return true;}
    if (showQueue) {setShowQueue(false);return true;}
    if (panel==='phone') {
      const scroll=document.getElementById('phone-scroll');
      if (scroll && scroll.scrollTop>0) {toTop();return true;}
      return false;
    }
    if (panel===null && search) {setSearch(''); return true;}
    home(); return true;
  }
  async function checkVersion() {
    setUpdateState('checking');
    try { setUpdateState(await mobile.latestVersion()); }
    catch { setUpdateState('failed'); }
  }
  async function loadChoices() {
    if (!mobile.canSync()) throw new Error(mobile.waitReason()+'. Se usará la biblioteca local.');
    const items=await mobile.playlists();
    setChoices(items);
    setCheckedAt(new Date().toLocaleTimeString('es',{hour:'2-digit',minute:'2-digit'}));
    return items;
  }
  function refresh() {
    if (lock.current || !account) return;
    if (!mobile.canSync()) {setMessage(mobile.waitReason()+'. La actualización se retomará automáticamente.');return;}
    setRefreshing(true);
    if (panel==='coverage') {
      window.dispatchEvent(new Event('dqueue-coverage'));
      return;
    }
    void run(async()=>{
      if (!navigator.onLine) throw new Error('Sin conexión. Conservamos tus datos y tu cola.');
      phone.refreshSync();
      updateLibrary?.(await loadChoices());
    });
  }
  const canPull=!!account && (panel==='phone' || panel==='spotify' || panel==='coverage' || (!panel && !showQueue));
  const pull=usePhoneNavigation(refresh,goBack,!canPull || busy || showGraph || showSummary || drawer || !!editingArt);

  useEffect(()=>{
    if (!drawer) return;
    const sheet=document.getElementById('phone-menu');
    const release=sheet && bindDrawerSwipe(sheet,()=>setDrawer(false));
    const escape=(event:KeyboardEvent)=>{if (event.key==='Escape') setDrawer(false);};
    document.addEventListener('keydown',escape);
    document.getElementById('close-menu')?.focus({preventScroll:true});
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches)
      sheet?.animate?.([{transform:'translateX(-100%)'},{transform:'translateX(0)'}],{duration:190,easing:'ease-out'});
    return ()=>{
      release?.();
      document.removeEventListener('keydown',escape);
      document.getElementById('open-menu')?.focus();
    };
  },[drawer]);

  useEffect(()=>{
    if (!inApk) return;
    const update=()=>{setOnline(navigator.onLine);setWaiting(mobile.waitingForLogin());};
    const stop=mobile.watchLogin(setLoginState);
    window.addEventListener('online',update);
    window.addEventListener('offline',update);
    document.addEventListener('visibilitychange',update);
    return ()=>{
      stop();
      window.removeEventListener('online',update);
      window.removeEventListener('offline',update);
      document.removeEventListener('visibilitychange',update);
    };
  },[]);
  useEffect(()=>{
    if (!waiting) return;
    const timer=setTimeout(()=>setWaiting(mobile.waitingForLogin()),600100);
    return ()=>clearTimeout(timer);
  },[waiting]);
  useEffect(()=>{
    if (!inApk || busy) return;
    function onReturn() {
      if (lock.current) return;
      const query=mobile.takeLogin();
      if (!query || mobile.identity()) return;
      void run(async()=>{
        try {await mobile.finishLogin(query);}
        finally {setWaiting(mobile.waitingForLogin());}
        if (guest.current) { location.reload(); return; }
        setAccount(mobile.identity());
        setConnection({enabled:true, connected:true});
        home();
        setNotice('');
      });
    }
    window.addEventListener('dqueue-login',onReturn);
    onReturn();
    return ()=>window.removeEventListener('dqueue-login',onReturn);
  },[busy]);

  useEffect(() => {
    if (inApk) {
      setLoading(false);
      if (account) setConnection({enabled:true,connected:true});
      return;
    }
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
  const queue = session ? [...session.manual_queue, ...session.upcoming].flatMap(id => {
    const track = byId.get(id);
    return track ? [track] : [];
  }) : [];
  const selectedSpotify = Boolean(session?.tracks.some(track => track.spotify_uri));
  const selectedLocal = Boolean(session?.tracks.some(track => track.audio_url && !track.spotify_uri));
  const mixed = selectedSpotify && selectedLocal;
  const linked = useMemo(()=>{
    if (!inApk || !session || !selectedSpotify) return;
    const tracks=session.tracks.filter(t=>t.spotify_uri);
    const labeled=tracks.filter(t=>t.link==='labeled').length;
    return {labeled, pending:tracks.length-labeled, unavailable:tracks.some(t=>t.link==='unavailable')};
  },[session?.tracks,selectedSpotify]);
  const available = session ? session.tracks.length - session.history.length : 0;
  const complete = Boolean(session?.history.length && !current && available === 0);
  const coverage = session?.tracks.filter(t => t.tags.length || t.tempo != null ||
    t.loudness != null || t.ab_loudness != null || t.onset_rate != null || t.styles?.length).length ?? 0;
  const visible = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return (session?.tracks ?? []).filter(t => (!onlyUnlabeled || (t.spotify_uri && t.link!=='labeled'))
      && (!query || `${t.title} ${t.artist}`.toLocaleLowerCase().includes(query)));
  }, [session?.tracks, search, onlyUnlabeled]);

  useEffect(() => {
    setGraph(undefined);
    setGraphError('');
    if (!showGraph || !current || !session) return;
    let stale = false;
    (inApk ? Promise.resolve(engine.neighbors(session,current)) :
      request<Neighbors>(`/api/sessions/${session.id}/neighbors/${current.id}`))
      .then(data => {
        if (!stale) {
          setGraph(data);
          setAmbienceDraft(data.ambiences.join(', '));
        }
      })
      .catch(() => { if (!stale) setGraphError('No se pudieron cargar las conexiones.'); });
    return () => { stale = true; };
  }, [showGraph, session?.id, session?.revision, current?.id, session?.tracks]);

  async function playAudio(track: Track, sessionId = session?.id) {
    if (!track.audio_url) return;
    if (loadedTrack.current !== track.id) {
      const uri = inApk ? await phone.audioUrl(track.id) :
        API ? API + track.audio_url : new URL(track.audio_url, globalThis.location.href).href;
      if (inApk) {
        if (blobUrl.current) URL.revokeObjectURL(blobUrl.current);
        blobUrl.current = uri;
      }
      seekOnLoad.current = null;
      if (Platform.OS === 'web') {
        try {
          const position = JSON.parse(globalThis.localStorage?.getItem(positionKey) ?? 'null');
          if (position?.session === sessionId && position?.track === track.id &&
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

  async function pauseSpotifyPlayback() {
    if (inApk || !spotifyStartedHere.current || !connection?.connected) return;
    await request('/api/spotify/control', {action:'pause'});
    spotifyStartedHere.current = false;
  }

  async function playSelection(track: Track, state: Session) {
    if (track.spotify_uri) {
      if (!connection?.connected) {
        setNotice('Conecta Spotify o abre esta pista en tu reproductor.');
        return;
      }
      player.pause();
      const tracks = new Map(state.tracks.map(item => [item.id, item]));
      const uris = [track.spotify_uri];
      const singleTrack = state.tracks.some(item => !item.spotify_uri);
      if (!singleTrack) {
        for (const id of [...state.manual_queue, ...state.upcoming]) {
          const uri = tracks.get(id)?.spotify_uri;
          if (!uri || uris.length >= 40) break;
          uris.push(uri);
        }
      }
      if (inApk) await mobile.play(uris);
      else await request('/api/spotify/play', {uris});
      spotifyStartedHere.current = true;
      spotifySelection.current = `${state.id}:${track.id}`;
      setNotice(inApk ? 'Selección enviada al dispositivo activo de Spotify.' : singleTrack
        ? 'Pista enviada a Spotify. Usa Siguiente en DQueue para continuar esta cola.'
        : 'Orden enviado a Spotify. Los cambios externos aún no actualizan DQueue.');
    } else if (track.audio_url) {
      await pauseSpotifyPlayback();
      await playAudio(track, state.id);
    }
  }

  function saveFeeling(choice:FeelingChoice) {
    if (!account || !current?.privateKey || !session) return;
    const key=current.privateKey, id=session.id;
    void run(async()=>{
      const stats=await phone.rememberFeeling(key,choice);
      if (mobile.identity()?.owner!==account.owner) return;
      setSession(old=>old?.id===id ? engine.respond(old,key,stats) : old);
    });
  }

  async function act(kind: string, data: Record<string, unknown> = {}, playNext = false) {
    if (!session) return;
    await run(async () => {
      let next: Session;
      if (inApk) {
        next = engine.apply(session,kind,data);
        if (!selectedSpotify) await phone.save(next,kind==='previous'?'play':kind,
          kind==='previous'?next.current_id ?? undefined:Number(data.id) || undefined);
      } else try {
        const update = await request<Omit<Session, 'tracks'> & {tracks?: Track[]}>(
          `/api/sessions/${session.id}/actions?compact=true`, {
          kind, revision:session.revision, ...data,
          ...(!selectedSpotify && current?.audio_url && loadedTrack.current === current.id &&
            ['finish','skip','play','restart'].includes(kind) && status.isLoaded &&
            Number.isFinite(status.currentTime) && status.currentTime >= 0 &&
            {position_seconds:Math.round(status.currentTime * 10) / 10}),
          ...(usePeriod && !selectedSpotify && {period:period()}),
        });
        next = {...update, tracks:update.tracks ?? session.tracks};
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('La sesión se actualizó')) {
          persist(await request(`/api/sessions/${session.id}`));
        }
        throw error;
      }
      persist(next);
      if (kind === 'direction' && next.direction_supported === false) {
        setNotice('No quedan pistas automáticas con datos que indiquen esa intensidad.');
      } else if (kind === 'direction' || kind === 'restart' || kind === 'play') setNotice('');
      if (kind === 'label') setNotice('Intensidad actualizada para la cola automática.');
      if (kind === 'ambience') setNotice('Ambientes actualizados para la cola automática.');
      if (next.current_id !== session.current_id || kind === 'restart') {
        setShowGraph(false);
        playingTrack.current = null;
        player.pause();
        loadedTrack.current = null;
        seekOnLoad.current = null;
        if (Platform.OS === 'web') globalThis.localStorage?.removeItem(positionKey);
        const track = next.tracks.find(t => t.id === next.current_id);
        if (playNext && track) {
          if (kind !== 'play' && current && Boolean(current.spotify_uri) !== Boolean(track.spotify_uri)) {
            if (current.spotify_uri) await pauseSpotifyPlayback();
            setNotice('La siguiente pista usa otro reproductor. Pulsa Reproducir para continuar.');
          } else {
            await playSelection(track, next);
          }
        }
      }
    });
  }

  useEffect(() => {
    if (!current?.audio_url || loadedTrack.current !== current.id) return;
    if (status.playing && !status.didJustFinish) playingTrack.current = current.id;
    if (!status.didJustFinish || playingTrack.current !== current.id || busy) return;
    playingTrack.current = null;
    void act('finish', {id: current.id}, true);
  }, [status.playing, status.didJustFinish, current?.id, busy]);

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
    } else if (current?.spotify_uri && session) {
      void run(() => playSelection(current, session));
    } else if (current?.audio_url) {
      if (status.playing) {
        player.pause();
        if (Platform.OS === 'web' && (!inApk || account)) {
          globalThis.localStorage?.setItem(positionKey, JSON.stringify({
            session:session?.id, track:current.id, seconds:status.currentTime,
          }));
        }
      } else if (session) void run(() => playSelection(current, session));
    } else if (!current) {
      void act('play', {}, true);
    }
  }

  const mediaPosition=useRef(0);
  const mediaState=useRef('');
  useEffect(()=>{
    if (!inApk) return;
    const bridge=(window as any).DQueueVault;
    if (!session || !current?.audio_url) {
      if (mediaState.current) bridge?.playback?.('',false,0,0);
      mediaState.current='';
      return;
    }
    if (loadedTrack.current!==current.id || !status.isLoaded || status.didJustFinish) return;
    const position=Math.max(0,status.currentTime || 0);
    const total=status.duration || current.seconds || 0;
    const state=[session.id,current.id,status.playing,Math.round(total)].join('/');
    const change=Math.abs(position-mediaPosition.current);
    if (state===mediaState.current && change<20) return;
    mediaState.current=state;
    mediaPosition.current=position;
    bridge?.playback?.(current.title || 'Música local',status.playing,Math.round(position*1000),Math.round(total*1000));
    if (account && position>0) {
      try {localStorage.setItem(positionKey,JSON.stringify({session:session.id,track:current.id,seconds:position}));} catch {}
    }
  },[session?.id,current?.id,status.isLoaded,status.playing,status.currentTime,status.duration,status.didJustFinish]);

  useEffect(()=>{
    if (!inApk || !session || !current?.audio_url) return;
    (window as any).dqueueMedia=(action:string,ms:number)=>{
      if (lock.current || loadedTrack.current!==current.id) return;
      if (action==='next') void act('skip',{id:current.id},true);
      else if (action==='previous' && session.history.length && status.currentTime<3) void act('previous',{},true);
      else if (action==='previous' || (action==='seek' && Number.isFinite(ms))) {
        mediaState.current='seek';
        void player.seekTo(action==='previous'?0:Math.min(Math.max(0,ms/1000),status.duration)).catch(()=>{});
      } else if ((action==='play' && !status.playing) || (action==='pause' && status.playing)) play();
    };
    return ()=>{delete (window as any).dqueueMedia;};
  },[session,current,status.playing,status.duration,status.currentTime]);

  function remote(action: 'previous'|'next'|'resume'|'pause'|'queue') {
    if (!current?.spotify_uri) return;
    void run(async () => {
      if (inApk) await mobile.control(action,current.spotify_uri!);
      else await request('/api/spotify/control', {action, ...(action === 'queue' && {uri: current.spotify_uri})});
      if (action === 'pause') spotifyStartedHere.current = false;
      if (action === 'resume') spotifyStartedHere.current = true;
      setNotice('Orden enviada a Spotify. La selección de DQueue se mantiene.');
    });
  }

  function rate(field: 'song'|'placement', rating: 'like'|'dislike') {
    if (!session || !current) return;
    void run(async () => {
      if (inApk) {
        const next = {...session, revision:session.revision+1, votes:{...session.votes}};
        const from = session.history.at(-1)?.id;
        if (field === 'placement' && from) {
          const key = from+'/'+current.id+'/'+session.direction;
          const old = next.votes[key] ?? {sum:0,count:0};
          next.votes[key] = {sum:old.sum+(rating==='like'?1:-1),count:old.count+1};
        }
        await phone.save(next,field,current.id,rating);
        persist(next);
      } else await request(`/api/sessions/${session.id}/ratings`, {
        occurrence_id:current.id, pass_number:session.pass_number, [field]:rating,
      });
      setNotice('Valoración guardada para esta escucha.');
      setShowFeedback(false);
    });
  }

  function openSpotifyPanel() {
    const next = panel === 'spotify' ? null : 'spotify';
    setCombineSpotify(false);
    setFilterLists(''); setShownLists(30);
    setPanel(next);
    if (next && connection?.connected && (!inApk || !choices)) {
      void run(inApk ? async()=>{await loadChoices();} : async () => setChoices(await request<Choice[]>('/api/spotify/playlists')));
    }
  }

  async function loadPlaylist(path: string, combine = false, choice?: Choice,quick=false) {
    if (inApk) {
      const ctl=new AbortController();
      reading.current=ctl;
      try {
        if (quick && !navigator.onLine) throw new Error('Spotify necesita internet para reproducir.');
        const music=await openMusic(choice,setOpening,ctl.signal);
        return await openPlaylist({title:choice?.name ?? 'Canciones que te gustan',...music},quick,ctl.signal);
      } finally { reading.current=null;setOpening(''); }
    }
    const playlist=await request<Playlist>(path);
    if (!combine || !session) return openPlaylist(playlist);
    if (!playlist.tracks.length) throw new Error('Esta biblioteca no tiene pistas disponibles.');
    const tracks = session.tracks.map(({id, ...track}) => track).concat(playlist.tracks);
    if (tracks.length > 10_000) throw new Error('La playlist combinada admite hasta 10 000 pistas.');
    await openPlaylist({...playlist, title:'Biblioteca combinada', tracks});
  }

  function openLocalPanel() {
    setPanel(panel === 'local' ? null : 'local');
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
      {button('Música local', openLocalPanel, {icon:'folder',disabled:busy || loading})}
      {button('Importar playlist', () => setPanel(panel === 'import' ? null : 'import'), {icon:'upload'})}
      {button('Spotify', openSpotifyPanel, {icon:'headphones'})}
    </View>
    <View style={s.libraryBottom}>
      {button('Datos musicales', () => setPanel(panel === 'catalog' ? null : 'catalog'), {icon:'database',active:panel === 'catalog'})}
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

  const verified=online && loginState==='connected';
  const connectionInfo=account && <View style={{gap:5}}>
    <View style={{flexDirection:'row',alignItems:'center',gap:8}}>
      <Feather name={verified?'check-circle':'alert-circle'} size={18} color={verified?aqua:muted}/>
      <Text style={[s.trackTitle,s.flex,verified && s.activeText]} accessibilityLiveRegion="polite">
        {!online ? 'Sin conexión · Cuenta guardada' : verified ? 'Spotify conectado' :
          loginState==='expired' ? 'Vuelve a iniciar sesión' : !syncAllowed ? 'Cuenta guardada · Esperando Wi-Fi' : loginState==='checking' ?
          'Verificando Spotify…' : 'No se pudo verificar Spotify'}
      </Text>
    </View>
    <Text style={s.hint}>{account.name}{choices ? ' · '+choices.length+(choices.length===1?' playlist':' playlists') : ''}{checkedAt ? ' · '+checkedAt : ''}</Text>
    {online && loginState==='expired' && <Text style={s.hint}>Cierra sesión en Perfil y vuelve a conectar Spotify. Tus datos locales se conservan.</Text>}
  </View>;
  const versionPanel=<View style={s.box}>
    <Text accessibilityRole="header" style={s.h2}>Actualizaciones</Text>
    <Text style={s.trackTitle}>DQueue · v{mobile.version}</Text>
    <Text style={s.hint} accessibilityLiveRegion="polite">{updateState==='checking'?'Consultando la web…':
      updateState==='failed'?'No pudimos consultar la versión. Revisa tu conexión.':
      updateState===mobile.version?'Tienes la última versión.':updateState ?
        'Disponible v'+updateState+'. Descarga la APK e instálala encima de la actual.' :
        'Busca una nueva APK para este teléfono.'}</Text>
    {updateState && !['checking','failed',mobile.version].includes(updateState) ?
      panelButton('Descargar actualización',()=>location.assign(mobile.website),{primary:true,icon:'download'}) :
      panelButton('Buscar actualización',()=>void checkVersion(),{primary:true,icon:'download-cloud',disabled:updateState==='checking'})}
  </View>;

  const rows=shelfLists.filter(c=>panel!=='spotify' ||
    (c===favorites?'mis me gusta favoritas canciones que te gustan':c.name.toLocaleLowerCase()).includes(filterLists.trim().toLocaleLowerCase()));
  function playlistRow(choice:Choice) {
    const open=(play=false)=>void run(()=>choice===favorites ? loadPlaylist('/api/spotify/saved',false,undefined,play) :
      loadPlaylist('/api/spotify/playlists/'+choice.id,false,choice,play));
    return <View style={s.musicRow} key={choice.id}>
      <Pressable accessibilityRole="button" accessibilityLabel={choice.name} onPress={()=>open()} disabled={busy}
        style={({pressed})=>[s.openMusic,pressed && s.pressed]}>
        <PlaylistArt design={art.get(choice.id) ?? shelfLists.indexOf(choice)}/>
        <View style={s.flex}><Text style={s.musicTitle} numberOfLines={1}>{choice.name}</Text>
          <Text style={s.secondary}>{choice===favorites?'Guardadas en Spotify':'Abrir playlist'}</Text></View>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={'Personalizar '+choice.name}
        onPress={()=>setEditingArt(choice)} disabled={busy || !art.has(choice.id)}
        style={({pressed})=>[s.menuButton,pressed && s.hover]}>
        <Feather name="edit-2" size={18} color={muted}/>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={'Escuchar '+choice.name} onPress={()=>open(true)}
        disabled={busy} style={({pressed})=>[s.playRound,pressed && s.pressed]}>
        <Feather name="play" size={18} color={accent}/>
      </Pressable>
    </View>;
  }
  const shelf=account && <>
    {panel==='phone' && <View style={s.playHero}>
      <Image source={cover} style={s.paper} resizeMode="cover"/>
      <View style={s.heroCopy}>
        <Text style={s.kicker}>SPOTIFY  /  FAVORITAS</Text>
        <Text style={s.playHeading}>Tu música</Text>
        {button('Reproducir',()=>void run(()=>loadPlaylist('/api/spotify/saved',false,undefined,true)),
          {label:'Reproducir favoritas',icon:'play',primary:true,disabled:busy})}
        <Pressable accessibilityRole="button" accessibilityLabel="Canciones que te gustan" disabled={busy}
          style={s.songsLink} onPress={()=>void run(()=>loadPlaylist('/api/spotify/saved'))}>
          <Text style={s.linkText}>Ver canciones</Text><Feather name="arrow-up-right" size={15} color={aqua}/>
        </Pressable>
      </View>
    </View>}
    {!online && <Text style={s.hint}>Sin conexión · Spotify necesita internet</Text>}
    {savedQueue && panel==='phone' && button('Retomar cola',()=>void run(async()=>{
      const saved=await phone.cached<Session>('active-queue');
      if (!saved) {setSavedQueue(false);throw new Error('Abre la lista para volver a guardarla.');}
      const [bytes,updates]=await Promise.all([engine.index(),phone.catalog()]);
      displaySession(engine.refreshTracks(saved,bytes,updates));
    }),{icon:'list',disabled:busy})}
    {online && !syncAllowed && <Text style={s.hint}>Usando la biblioteca local · Esperando Wi-Fi</Text>}
    {online && syncAllowed && !choices && <View style={s.syncLine}>
      {loginState!=='expired' && <ActivityIndicator size="small" color={aqua}/>}
      <Text style={[s.hint,s.flex]}>{loginState==='expired'?'Vuelve a conectar Spotify desde Perfil.':libraryStatus}</Text>
    </View>}
    <View style={s.sectionHeading}>
      <Text style={s.h2}>Tus playlists</Text>
      {panel==='phone' && button('Ver todas',openSpotifyPanel,{label:'Ver Spotify',icon:'arrow-right',disabled:busy})}
    </View>
    {panel==='spotify' && !!choices?.length && <TextInput style={s.input} placeholder="Buscar una playlist" placeholderTextColor={muted}
      accessibilityLabel="Buscar una playlist" value={filterLists} onChangeText={setFilterLists}/>}
    {rows.length===0 && <Text style={s.hint}>No hay coincidencias.</Text>}
    {!choices && !busy && /interrumpida|pendiente|parcial/i.test(libraryStatus) && button('Reintentar carga',refresh,{icon:'refresh-cw'})}
    <View>{(panel==='phone'?rows.slice(0,5):rows.slice(0,shownLists)).map(playlistRow)}</View>
    {panel==='spotify' && rows.length>shownLists && button('Mostrar más',()=>setShownLists(n=>n+30),{icon:'chevron-down'})}
    <View style={s.actions}>
      {button('Abrir Spotify',()=>location.assign('https://open.spotify.com/'),{icon:'external-link'})}
    </View>
  </>;

  const header = <View style={s.intro}>
    {(!showQueue || wide) && (!inApk || (session && !panel)) && <>
      <View style={[s.hero,compact && s.heroCompact]}>
        <View style={s.heroText}>
          <Text style={s.heroLabel}>{session?.title === 'Contrastes' ? 'Playlist de prueba' : 'Playlist'}</Text>
          <Text style={[s.title,compact && s.titleCompact]} numberOfLines={3} accessibilityRole="header">
            {session?.title ?? 'Tu playlist'}
          </Text>
          <Text style={s.meta}>{linked ? `${linked.labeled} con etiquetas · ${linked.pending} por clasificar`
            : session ? `${session.tracks.length} pistas · ${coverage} con datos musicales` : ''}</Text>
          <View style={s.heroActions}>
            {button(complete ? 'Otra pasada' : status.playing ? 'Pausar' : 'Reproducir', play,
              {icon:status.playing ? 'pause':'play',primary:true,disabled:busy || !session ||
                Boolean(current && !current.audio_url && (!current.spotify_uri || !connection?.connected))})}
          </View>
        </View>
        <Image source={cover} style={[s.heroImage,compact && s.heroImageCompact]} resizeMode="cover" />
      </View>
      {linked?.unavailable && <Text style={s.hint}>No se pudo abrir el catálogo. Tu playlist sigue disponible.</Text>}
      {linked && linked.pending>0 && button(onlyUnlabeled ? 'Ver todas las pistas' : 'Ver pendientes de clasificación',
        ()=>setOnlyUnlabeled(!onlyUnlabeled),{active:onlyUnlabeled,icon:'filter'})}
      {!wide && !inApk && <View style={s.actions}>
        {button('Música local', openLocalPanel, {icon:'folder',disabled:busy || loading})}
        {button('Importar', () => setPanel(panel === 'import' ? null : 'import'), {icon:'upload'})}
        {button('Datos musicales', () => setPanel(panel === 'catalog' ? null : 'catalog'), {icon:'database',active:panel === 'catalog'})}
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
    {panel === 'local' && <View style={s.box}>
      <Text style={s.h2}>Música local</Text>
      <Text style={s.secondary}>Usa la carpeta configurada en DQUEUE_MUSIC_DIR.</Text>
      <View style={s.actions}>
        {button('Abrir archivos', () => void run(() => loadPlaylist('/api/local')),
          {icon:'folder',disabled:busy})}
        {selectedSpotify && !mixed && button('Combinar con esta playlist',
          () => void run(() => loadPlaylist('/api/local', true)), {icon:'plus',disabled:busy})}
      </View>
    </View>}
    {panel === 'coverage' && account && <CoveragePanel busy={busy} run={run} research={research}/>}
    {panel === 'phone' && <>
      {shelf}
      {!account && <View style={s.box}>
        <Text style={s.h2}>{waiting ? 'Esperando a Spotify' : 'Spotify sin conectar'}</Text>
        <Text style={s.hint}>{waiting ? 'Acepta en el navegador y elige abrir DQueue. Si ya volviste y sigue pendiente, intenta conectar otra vez.' :
          'Conecta tu cuenta para abrir tus playlists. Tus valoraciones se guardan por separado.'}</Text>
        {!hasLocal ? button('Conectar Spotify',()=>void run(async()=>{
          if (!navigator.onLine) throw new Error('Necesitas internet para conectar Spotify.');
          await mobile.authorize(); setWaiting(true);
        }),{primary:true,icon:'headphones',disabled:busy}) :
          button('Salir del modo invitado',()=>location.reload(),{disabled:busy})}
        <Text style={s.hint}>El catálogo común recibe huellas y campos faltantes. Tus recuentos de cobertura se sincronizan en privado. Las playlists quedan en el teléfono.</Text>
      </View>}
      {(!account || !online) && button('Archivos locales',()=>setPanel('files'),{icon:'folder',disabled:busy})}
    </>}
    {panel==='files' && <>
      <View style={[s.hero,s.heroCompact]}>
        <Image source={cover} style={[s.heroImage,s.heroImageCompact]} resizeMode="cover"/>
        <View style={s.heroText}>
          <Text style={s.heroLabel}>Cola inteligente · Sin conexión</Text>
          <Text accessibilityRole="header" style={[s.title,s.titleCompact]}>Archivos locales</Text>
          <Text style={s.meta}>Elige canciones de tu teléfono y empieza por cualquiera.</Text>
          {hasLocal ? panelButton('Continuar', () => void run(async () => {
            const saved = await phone.resume();
            if (saved) displaySession(saved);
          }),{primary:true,icon:'play',disabled:busy}) :
          panelButton('Elegir archivos',chooseAudio,{primary:true,icon:'folder',disabled:busy})}
        </View>
      </View>
      <Text style={s.hint}>{account ? 'Copias sin conexión para esta cuenta.' : 'Como invitado, pierdes las copias y valoraciones al salir.'}</Text>
      {hasLocal && <>
        <View style={{gap:8}}>
          {removeFiles ? panelButton('Cancelar',()=>setRemoveFiles(false),{disabled:busy}) : panelButton('Reemplazar lista',chooseAudio,{icon:'folder',disabled:busy})}
          {panelButton(removeFiles ? 'Confirmar borrado' : 'Quitar copias', () => {
            if (!removeFiles) {setRemoveFiles(true); return;}
            void run(async () => {
              await phone.clearFiles();
              if (!selectedSpotify) {
                player.pause(); setSession(undefined);
                if (blobUrl.current) URL.revokeObjectURL(blobUrl.current);
                blobUrl.current = '';
              }
              setHasLocal(false);setRemoveFiles(false);setNotice('Se quitaron las copias locales.');
            });
          },{disabled:busy})}
        </View>
        <Text style={s.hint}>Al reemplazar o quitar la lista se borran las copias. Conservas los originales y los eventos pendientes.</Text>
      </>}
    </>}
    {panel==='profile' && account && <View style={s.box}>
      <Text accessibilityRole="header" style={s.h2}>Perfil</Text>
      {connectionInfo}
      <Text style={s.hint}>Tus archivos y valoraciones son privados. Cierra sesión para cambiar de cuenta.</Text>
      {panelButton('Cerrar sesión',()=>void run(signOut),{icon:'log-out',disabled:busy})}
      <Text style={s.trackTitle}>Propuestas de identificación</Text>
      <Text style={s.hint}>Comparte el ISRC y la duración para identificar canciones pendientes. Cada propuesta pasa por revisión manual.</Text>
      <Text style={s.hint}>Solo en esta cuenta y teléfono. Desactivar cancela lo pendiente. Lo enviado se conserva sin tu cuenta, listas ni valoraciones.</Text>
      {panelButton(proposals ? 'Desactivar propuestas' : 'Activar propuestas',()=>void run(async()=>{
        const enabled=!proposals;
        await phone.setProposalConsent(enabled);
        setProposals(enabled);
        if (enabled) updateLibrary?.();
      }),{icon:proposals?'check-square':'square',disabled:busy || proposals===undefined})}
      {proposals===undefined && <Text style={s.secondary}>Consultando preferencia…</Text>}
    </View>}
    {panel==='updates' && versionPanel}
    {panel === 'sync' && account && <>
      <View style={s.box}>
        <Text accessibilityRole="header" style={s.h2}>Biblioteca de Spotify</Text>
        <Text style={s.hint}>Canciones guardadas y playlists</Text>
        <Text style={s.hint} accessibilityLiveRegion="polite">{libraryStatus.replace(/^(\d+ de \d+) · .*/, 'Revisando lista $1…')}</Text>
        {panelButton('Actualizar biblioteca',()=>void run(async()=>{
          if (!mobile.canSync()) {
            await phone.planScan(Date.now());
            setLibraryStatus(mobile.waitReason()+' · Actualización pendiente');
            return;
          }
          updateLibrary?.(true);
        }),{primary:true,icon:'music',disabled:busy})}
      </View>
      <View style={s.box}>
        <Text accessibilityRole="header" style={s.h2}>Catálogo común</Text>
        <Text style={s.hint}>Datos acústicos y etiquetas de ánimo</Text>
        <Text style={s.trackTitle} accessibilityLiveRegion="polite">{research}</Text>
        {lastCheck && <Text style={s.secondary}>Última consulta · {lastCheck}</Text>}
        {panelButton('Actualizar catálogo',()=>{
          if (!mobile.canSync()) { setResearch(mobile.waitReason()+' · Se actualizará automáticamente');return; }
          setResearch('Actualizando catálogo…');
          phone.syncCatalog();
        },{primary:true,icon:'refresh-cw'})}
        <Text style={s.trackTitle}>Propuestas de identificación</Text>
        <Text style={s.hint} accessibilityLiveRegion="polite">{proposals===undefined?'Consultando preferencia…':!proposals?'Desactivadas en Perfil':!stats?'Leyendo pendientes…':
          'Recibidas para revisión · '+stats.sent+'  /  Por enviar · '+stats.queued}</Text>
        {proposals && stats?.eligible===0 && <Text style={s.hint}>Sin pendientes con ISRC y duración disponibles.</Text>}
      </View>
      <View style={s.box}>
        <Text accessibilityRole="header" style={s.h2}>{allowMobile?'Wi-Fi y datos móviles':'Solo Wi-Fi'}</Text>
        {panelButton(allowMobile?'Usar solo Wi-Fi':'Permitir datos móviles',()=>void run(async()=>{
          mobile.setMobileSync(!allowMobile);
          setAllowMobile(mobile.mobileSync());setSyncAllowed(mobile.canSync());
        }),{icon:allowMobile?'wifi':'smartphone',disabled:busy})}
        <Text style={s.hint}>DQueue sincroniza mientras está abierta. Spotify puede usar datos al reproducir.</Text>
        <Text style={s.trackTitle}>Eventos · {syncState}</Text>
        {pending>=0 && <Text style={s.secondary}>{pending===1?'1 evento pendiente':pending+' eventos pendientes'}</Text>}
        <Details title="¿Qué se envía?" text="El catálogo recibe huellas y campos faltantes. Si activas las propuestas, también recibe el ISRC y la duración. La cobertura y tus valoraciones son privadas. Audios, nombres de archivo y listas se quedan en el teléfono."/>
        <Text style={s.secondary}>DQueue · v{mobile.version}</Text>
      </View>
    </>}
    {panel === 'spotify' && inApk && shelf}
    {panel === 'spotify' && !inApk && <View style={s.box}>
      <Text style={s.h2}>Biblioteca de Spotify</Text>
      {!connection?.enabled ? <Text style={s.secondary}>Configura Spotify según el README y abre la app web local.</Text>
        : !connection.connected ? button('Conectar Spotify', () => {
          globalThis.location.assign(new URL(API + '/api/spotify/connect', globalThis.location.href).href);
        }, {primary:true}) : <>
          {!inApk && selectedLocal && !selectedSpotify && button('Combinar con esta playlist',
            () => setCombineSpotify(!combineSpotify), {icon:'plus',active:combineSpotify,disabled:busy})}
          {button('Canciones que te gustan', () => void run(() => loadPlaylist('/api/spotify/saved', combineSpotify)),
            {icon:'heart',disabled:busy})}
          {choices?.map(choice => <View key={choice.id}>{button(choice.name, () =>
            void run(() => loadPlaylist(`/api/spotify/playlists/${choice.id}`, combineSpotify, choice)),
            {disabled:busy})}</View>)}
          {!inApk && button('Desconectar', () => void run(async () => {
            if (selectedSpotify) await openPlaylist(await request<Playlist>('/api/demo'));
            await request('/api/spotify/disconnect', {});
            setConnection({enabled:true, connected:false}); setChoices(undefined);
          }), {disabled:busy})}
        </>}
    </View>}
    {panel === 'catalog' && <CatalogPanel/>}
    {panel === 'credits' && <View style={s.box}>
      <Text style={s.trackTitle}>Kevin MacLeod · Incompetech</Text>
      <Text style={s.secondary}>Extractos de 32 s recortados y recodificados, CC BY 4.0</Text>
      <View style={s.actions}>
        {button('Catálogo original', () => void Linking.openURL('https://incompetech.com/music/royalty-free/music.html'))}
        {button('Licencia', () => void Linking.openURL('https://creativecommons.org/licenses/by/4.0/'))}
      </View>
    </View>}
    {inApk && panel ? null : wide || !showQueue ? <View style={s.sectionHeading}>
      <Text accessibilityRole="header" style={s.h2}>Pistas</Text>
      <View style={s.search}><Feather name="search" size={17} color={muted} />
        <TextInput accessibilityLabel="Buscar pistas" value={search} onChangeText={setSearch}
          placeholder="Buscar en la playlist" placeholderTextColor={muted} style={s.searchInput} />
      </View>
    </View> : queuePanel}
  </View>;

  const duration = status.duration || current?.seconds || 0;
  const progress = duration > 0 && loadedTrack.current === current?.id ?
    Math.min(100, Math.max(0, (status.currentTime / duration) * 100)) : 0;

  function menuItem(title:string,icon:Icon,page:PhonePage) {
    const active=panel===page;
    return <Pressable accessibilityRole="button" accessibilityLabel={title} aria-current={active?'page':undefined}
      onPress={()=>{home(); setPanel(page);}} style={({pressed})=>[s.menuItem,pressed && s.hover]}>
      <Feather name={icon} color={active?aqua:muted} size={21}/>
      <Text style={[s.menuText,active && s.activeText]}>{title}</Text>
      {page==='sync' && pending>0 && <Text style={s.linkText}>{pending}</Text>}
      <Feather name={active?'check':'chevron-right'} color={active?aqua:muted} size={18}/>
    </Pressable>;
  }

  return <SafeAreaView style={s.safe}>
    <StatusBar style="light" />
    <View style={[s.top,compact && {paddingHorizontal:12,gap:6}]}>
      {inApk && <Pressable nativeID="open-menu" accessibilityLabel="Abrir menú" accessibilityRole="button" disabled={busy}
        aria-expanded={drawer} onPress={()=>setDrawer(true)} style={({pressed})=>[s.menuButton,pressed && s.hover]}>
        <Feather name="menu" size={24} color={ink}/>
      </Pressable>}
      <Pressable accessibilityRole="button" accessibilityLabel="DQueue, inicio" onPress={home}
        disabled={busy} style={{flexDirection:'row',gap:7,alignItems:'center',minHeight:48}}>
        <Image source={require('./assets/dqueue.png')} style={s.brandMark}/>
        <Text style={[s.brand,compact && {fontSize:21}]}>DQueue</Text>
      </Pressable>
      <View style={s.flex} />
      {session && (!inApk || !panel) && !selectedSpotify && button('Mi sesión', () => setShowSummary(true),
        {icon:'bar-chart-2', iconOnly:compact, disabled:busy})}
      {inApk && (session || panel !== 'phone') && button(panel ? 'Volver' : 'Biblioteca', () => {
        if (panel === 'phone' && session) {setPanel(null);setMessage('');setNotice('');}
        else home();
      },{icon:panel ? 'arrow-left':'layers',iconOnly:true,panel:true,disabled:busy})}
      {!wide && (!inApk || (session && !panel)) && button(showQueue ? 'Ver playlist' : 'Ver cola', () => {
        setShowQueue(!showQueue); setPanel(null);
      }, {icon:showQueue ? 'layers' : 'list', iconOnly:inApk})}
    </View>
    {editingArt && account && <ArtEditor name={editingArt.name} original={art.get(editingArt.id)!}
      taken={new Set(art.values())} close={()=>setEditingArt(undefined)}
      save={async design=>{
        const updated=await phone.playlistArt(shelfLists.map(list=>list.id),{id:editingArt.id,design});
        if (mobile.identity()?.owner===account.owner) setArt(updated);
      }}/>}
    {drawer && <Modal transparent visible onRequestClose={()=>setDrawer(false)}>
      <View style={s.drawerShade}>
        <Pressable nativeID="menu-backdrop" accessible={false} tabIndex={-1} style={s.backdrop} onPress={()=>setDrawer(false)}/>
        <View nativeID="phone-menu" style={s.drawer} accessibilityViewIsModal>
          <View style={s.menuHead}>
            <Image source={require('./assets/dqueue.png')} style={s.brandMark}/>
            <Text style={[s.brand,s.flex]}>DQueue</Text>
            <Pressable nativeID="close-menu" accessibilityLabel="Cerrar menú" accessibilityRole="button" style={({pressed})=>[s.menuButton,pressed && s.hover]} onPress={()=>setDrawer(false)}>
              <Feather name="x" size={22} color={ink}/>
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={s.menuBody}>
            {menuItem('Inicio','home','phone')}
            {account && menuItem('Perfil','user','profile')}
            {menuItem('Archivos locales','folder','files')}
            <View style={s.divider}/>
            {account && menuItem('Sincronización','cloud','sync')}
            {account && menuItem('Medir cobertura','bar-chart-2','coverage')}
            {menuItem('Actualizaciones','download-cloud','updates')}
          </ScrollView>
          <Text style={[s.hint,s.menuVersion]}>DQueue · v{mobile.version}</Text>
        </View>
      </View>
    </Modal>}
    {opening && panel && <View style={[s.syncLine,{padding:14,backgroundColor:raised}]}>
      <ActivityIndicator color={aqua}/><Text style={[s.trackTitle,s.flex]} accessibilityLiveRegion="polite">{opening}</Text>
      {button('Cancelar',()=>reading.current?.abort(),{icon:'x',iconOnly:true})}
    </View>}
    {message ? <Text accessibilityRole="alert" style={s.error}>{message}</Text> : null}
    {notice ? <Text accessibilityLiveRegion="polite" style={s.notice}>{notice}</Text> : null}
    <View style={[s.content,inApk && {overflow:'hidden'}]}>
      {inApk && (pull>0 || refreshing) && <RefreshBubble pull={pull} loading={refreshing}/>}
      {wide && library}
      {inApk && panel ? <ScrollView key={panel} nativeID="phone-scroll" style={s.flex} keyboardShouldPersistTaps="handled" contentContainerStyle={s.listCompact}>
        {header}
        {busy && !refreshing && <ActivityIndicator color={accent} accessibilityLabel="Cargando"/>}
      </ScrollView> : loading ? <View style={s.loading}><ActivityIndicator color={accent} accessibilityLabel="Cargando playlist" /></View> :
        <FlatList nativeID="phone-scroll" data={wide || !showQueue ? visible : []} keyExtractor={t => String(t.id)}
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
                  <Text style={s.secondary} numberOfLines={1}>{item.artist}
                    {mixed ? (item.spotify_uri ? ' · Spotify' : ' · Local') : ''}{done ? ' · Ya pasó' : ''}</Text>
                  {inApk && item.spotify_uri && <Text style={s.hint} numberOfLines={1}>
                    {item.link==='labeled' ? engine.labelText(item) :
                      item.link==='features' ? 'Datos acústicos · Sin etiquetas' :
                      item.link==='missing' ? 'Sin ISRC · Por clasificar' :
                      item.link==='unavailable' ? 'Catálogo no disponible' : 'Sin coincidencia · Por clasificar'}
                  </Text>}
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
    {(!inApk || (session && !panel)) && <View style={s.footer}>
      <View style={[s.footerMain, compact && s.footerCompact]}>
        {current && !compact && thumbnail(48)}
        <View style={s.footerText}>
          <Text style={s.trackTitle} numberOfLines={1}>{current?.title ?? (complete ? 'Playlist recorrida' : 'Sin pista activa')}</Text>
          <Text style={s.secondary} numberOfLines={1}>{current?.artist ?? ''}</Text>
        </View>
        <View style={s.transport}>
          {current?.spotify_uri ? (connection?.connected ?
            playerButton('Reproducir en Spotify', play, {icon:'play',primary:true,disabled:busy,iconOnly:inApk}) :
            playerButton('Abrir en Spotify', () => void Linking.openURL(`https://open.spotify.com/track/${current.spotify_uri!.slice(14)}`), {icon:'external-link'}))
            : playerButton(complete ? 'Otra pasada' : status.playing ? 'Pausar' : 'Reproducir', play,
              {icon:complete ? 'repeat' : status.playing ? 'pause' : 'play',iconOnly:true,primary:true,
               disabled:loading || busy || !session || Boolean(current && !current.audio_url)})}
          {playerButton(current?.spotify_uri ? 'Siguiente en DQueue' : 'Siguiente',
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
          <View key={id}>{playerButton(label, () => void act('direction', {direction:id}),
            {active:session?.direction===id, disabled:busy})}</View>)}
        {playerButton('Similares', () => setShowGraph(true), {icon:'share-2',disabled:busy})}
        {!selectedSpotify && playerButton('Valorar', () => setShowFeedback(!showFeedback),
          {active:showFeedback,icon:'message-circle',disabled:busy})}
      </View>}
      {current?.spotify_uri && connection?.connected
        && (!mixed || spotifySelection.current === `${session?.id}:${current.id}`) && <View style={s.footerOptions}>
        <Text style={s.deviceLabel}>Spotify</Text>
        {!mixed && playerButton('Anterior en Spotify', () => remote('previous'), {icon:'skip-back',iconOnly:true,disabled:busy})}
        {playerButton('Pausar Spotify', () => remote('pause'), {icon:'pause',iconOnly:true,disabled:busy})}
        {playerButton('Reanudar Spotify', () => remote('resume'), {icon:'play',iconOnly:true,disabled:busy})}
        {!mixed && playerButton('Siguiente en Spotify', () => remote('next'), {icon:'skip-forward',iconOnly:true,disabled:busy})}
        {!mixed && playerButton('Encolar selección en Spotify', () => remote('queue'), {icon:'plus',disabled:busy,iconOnly:inApk})}
      </View>}
      {current && !selectedSpotify && showFeedback && <View style={s.footerOptions}>
        {playerButton('Me gusta la pista', () => rate('song','like'), {disabled:busy})}
        {playerButton('Encajó', () => rate('placement','like'), {disabled:busy || !session?.history.length})}
        {playerButton('No encajó', () => rate('placement','dislike'), {disabled:busy || !session?.history.length})}
      </View>}
    </View>}
    {showSummary && session && !selectedSpotify &&
      <SessionSheet key={session.id + ':' + session.pass_number} session={session}
        close={() => setShowSummary(false)} saved={(next) => {
          if (next) persist(next);
          setShowSummary(false);
          setNotice('Valoración de la pasada guardada.');
        }}/>}
    {current && showGraph && <Modal transparent animationType="fade" onRequestClose={() => setShowGraph(false)}>
      <View style={s.shade}>
        <View style={s.sheet}>
          <View style={s.titleRow}>
            <Text accessibilityRole="header" style={[s.h2,s.flex]}>Similares en tu playlist</Text>
            {panelButton('Cerrar', () => setShowGraph(false), {icon:'x',iconOnly:true})}
          </View>
          <ScrollView contentContainerStyle={s.sheetBody} keyboardShouldPersistTaps="handled">
            <View style={s.nowCard}>
              <Feather name="activity" size={24} color={accent}/>
              <View style={s.flex}>
                <Text style={[s.trackTitle,s.activeText]}>{current.title}</Text>
                <Text style={s.secondary}>{current.artist}</Text>
                {inApk && current.spotify_uri && <>
                  <Text style={s.secondary}>{engine.labelText(current) || 'Pendiente de clasificación'}</Text>
                  {current.recording_id && <Text style={s.hint}>ISRC · {current.recording_id}</Text>}
                  {current.tempo!=null && <Text style={s.hint}>Tempo · {current.tempo} BPM</Text>}
                  {panelButton('Abrir en Spotify',()=>location.assign('https://open.spotify.com/track/'+current.spotify_uri!.slice(14)),{icon:'external-link'})}
                </>}
                {Boolean(current.styles?.length) && <Text style={s.secondary}>{current.styles?.slice(0, 3).join(' · ')}</Text>}
              </View>
            </View>
            {message ? <Text accessibilityRole="alert" style={s.error}>{message}</Text> : null}
            {inApk && account && current.privateKey &&
              <FeelingEditor key={current.privateKey+'-'+current.emotion?.count} track={current} save={saveFeeling} busy={busy}/>}
            {graphError ? <Text style={s.secondary}>{graphError}</Text> :
              graph?.occurrence_id !== current.id ? <ActivityIndicator color={accent}/> : <>
              {!selectedSpotify && <>
                <Text style={s.trackTitle}>¿Cómo la sientes?</Text>
                <View style={s.footerOptions}>
                  {[['calma','Tranquila'],['energia','Intensa'],['auto','Automática']].map(([id,text]) =>
                    <View key={id}>{panelButton(text, () => void act('label', {id:current.id,energy:id}),
                      {active:(graph.energy_label ?? 'auto') === id, disabled:busy})}</View>)}
                </View>
                <Text accessibilityLiveRegion="polite" style={s.secondary}>
                  {graph.energy_label ? 'Etiqueta personal guardada. Automática la quita.' :
                    graph.energy_estimate == null ? 'Sin datos suficientes para estimar la intensidad.' :
                    graph.energy_estimate > 0.1 ? 'Estimación automática · Intensa' :
                    graph.energy_estimate < -0.1 ? 'Estimación automática · Tranquila' :
                    'Estimación automática · Intermedia'}
                </Text>
                <Text style={s.trackTitle}>Mis ambientes</Text>
                <Text style={s.hint}>Separa con comas las situaciones en que te encaja. Deja el campo vacío para borrar.</Text>
                <TextInput accessibilityLabel="Mis ambientes" style={s.input}
                  placeholder="Fiesta latina, noche con amigos" placeholderTextColor={muted}
                  value={ambienceDraft} onChangeText={setAmbienceDraft} editable={!busy} maxLength={610} />
                {panelButton('Guardar ambientes', () => void act('ambience', {
                  id: current.id, ambiences: ambienceDraft.split(',').map(v => v.trim()).filter(Boolean),
                }), {icon:'check', disabled:busy || ambienceDraft === graph.ambiences.join(', ')})}
              </>}
              <Text style={s.trackTitle}>Cercanía musical</Text>
              <View>
                {graph.neighbors.length === 0 && <Text style={s.secondary}>No hay otras pistas con datos comparables.</Text>}
                {graph.neighbors.map(({id,distance},index) => <View key={id} style={s.queueRow}>
                  <Text style={s.index}>{index+1}</Text>
                  <View style={s.flex}>
                    <Text numberOfLines={1} style={s.trackTitle}>{byId.get(id)?.title}</Text>
                    <Text numberOfLines={1} style={s.secondary}>{byId.get(id)?.artist}</Text>
                  </View>
                  <View style={s.meter}>
                    <View style={[s.progress,{width:`${100*(1-distance)}%`}]}/>
                  </View>
                </View>)}
              </View>
              {!selectedSpotify && !inApk && <>
                {panelButton(usePeriod ? 'Desactivar franja horaria' : 'Usar franja horaria', () => {
                  if (Platform.OS === 'web') globalThis.localStorage?.setItem(PERIOD_KEY, usePeriod ? 'no' : 'yes');
                  setUsePeriod(!usePeriod);
                },{icon:'clock',active:usePeriod})}
                <Text style={s.hint}>Ajusta «Seguir» según la hora de tus escuchas. Al apagarlo, dejamos de registrar y usar estas franjas.</Text>
              </>}
            </>}
          </ScrollView>
        </View>
      </View>
    </Modal>}
  </SafeAreaView>;
}

const s = StyleSheet.create({
  refreshBubble:{position:'absolute',zIndex:10,left:'50%',marginLeft:-23,width:46,height:46,borderRadius:23,
    backgroundColor:raised,borderWidth:1,borderColor:line,alignItems:'center',justifyContent:'center'},
  drawerShade:{flex:1},
  backdrop:{position:'absolute',top:0,left:0,right:0,bottom:0,backgroundColor:'rgba(3,4,13,.7)'},
  drawer:{width:'85%',maxWidth:340,height:'100%',backgroundColor:surface,borderTopRightRadius:24,borderBottomRightRadius:24,
    paddingVertical:12},
  menuHead:{flexDirection:'row',alignItems:'center',gap:10,paddingLeft:20,paddingRight:10,marginBottom:12},
  menuButton:{width:48,height:48,alignItems:'center',justifyContent:'center',borderRadius:24},
  menuBody:{paddingHorizontal:12,gap:4},
  menuItem:{flexDirection:'row',alignItems:'center',minHeight:54,gap:14,paddingVertical:10,paddingHorizontal:14,borderRadius:14},
  menuText:{flex:1,color:ink,fontSize:16,fontWeight:'600'},
  menuActive:{backgroundColor:'#185276'},
  disclosure:{alignSelf:'stretch',minHeight:48},
  divider:{height:1,backgroundColor:line,marginHorizontal:14,marginVertical:10},
  menuVersion:{paddingHorizontal:28,paddingVertical:14},
  syncLine:{flexDirection:'row',alignItems:'center',gap:9,minHeight:28,paddingHorizontal:2},
  playHero:{borderRadius:24,overflow:'hidden',backgroundColor:'#11255c',minHeight:188,justifyContent:'center'},
  paper:{position:'absolute',right:0,top:0,height:'100%',width:'41%',borderTopLeftRadius:96,borderBottomLeftRadius:96},
  heroCopy:{paddingLeft:20,paddingVertical:20,gap:8,alignItems:'flex-start'},
  kicker:{fontSize:10,fontWeight:'800',letterSpacing:1.3,color:aqua},
  playHeading:{fontSize:32,lineHeight:38,fontWeight:'800',letterSpacing:-1.4,color:ink,marginBottom:4},
  songsLink:{minHeight:48,flexDirection:'row',gap:5,alignItems:'center',paddingHorizontal:3},
  linkText:{fontSize:13,fontWeight:'700',color:aqua},
  musicRow:{flexDirection:'row',alignItems:'center',gap:4,borderBottomWidth:1,borderBottomColor:line},
  openMusic:{flexDirection:'row',alignItems:'center',gap:12,flex:1,minWidth:0,paddingVertical:10},
  musicTitle:{color:ink,fontSize:16,fontWeight:'700'},
  playRound:{height:48,width:48,borderRadius:24,backgroundColor:'#1a233e',alignItems:'center',justifyContent:'center'},
  safe:{flex:1,backgroundColor:surface},
  shade:{flex:1,backgroundColor:'rgba(4,4,10,0.78)',alignItems:'center',justifyContent:'center',padding:inApk?8:16},
  sheet:{width:'100%',maxWidth:464,maxHeight:'92%',padding:inApk?12:18,borderRadius:20,borderWidth:1,borderColor:line,backgroundColor:surface},
  sheetBody:{gap:12,paddingBottom:6},
  meter:{height:5,width:'23%',borderRadius:4,backgroundColor:line,overflow:'hidden'},
  deviceLabel:{alignSelf:'center',color:accent,fontWeight:'700',fontSize:12},
  hint:{fontSize:13,color:muted,lineHeight:19},
  flex:{flex:1,minWidth:0},
  top:{paddingHorizontal:24,minHeight:64,paddingVertical:8,flexDirection:'row',alignItems:'center',gap:10,
    borderBottomWidth:1,borderColor:line},
  brandMark:{width:38,height:38,borderRadius:11},
  brand:{fontSize:25,fontWeight:'800',letterSpacing:-.8,color:ink},
  content:{flex:1,minHeight:0,flexDirection:'row'},
  loading:{flex:1,alignItems:'center',justifyContent:'center'},
  list:{paddingHorizontal:24,paddingBottom:24},
  listCompact:{paddingHorizontal:16},
  library:{width:198,padding:16,backgroundColor:'#0d132b',borderRightWidth:1,borderColor:line},
  libraryHeading:{flexDirection:'row',alignItems:'center',gap:12,marginBottom:20},
  libraryTitle:{color:ink,fontSize:16,fontWeight:'700'},
  librarySelection:{flexDirection:'row',alignItems:'center',gap:8,padding:8,borderRadius:10,backgroundColor:raised},
  libraryActions:{gap:4,marginTop:16},
  libraryBottom:{marginTop:'auto'},
  sidebar:{width:284,flexGrow:0,borderLeftWidth:1,borderColor:line,backgroundColor:'#0d132b'},
  intro:{paddingTop:16,paddingBottom:26,gap:12},
  hero:{minHeight:250,flexDirection:'row',backgroundColor:'#11255c',overflow:'hidden',borderRadius:18},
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
  playerButton:{minHeight:48,minWidth:48,paddingHorizontal:9,backgroundColor:'#29324b',borderRadius:13},
  panelButton:{alignSelf:'stretch',minWidth:48,minHeight:48,paddingVertical:10,paddingHorizontal:14,maxWidth:'100%',
    backgroundColor:'#24375b',borderRadius:13},
  panelLabel:{fontSize:14,fontWeight:'700',flexShrink:1,textAlign:'center'},
  panelPrimary:{borderRadius:13},
  iconButton:{width:inApk?48:40,minHeight:inApk?48:40,paddingHorizontal:0,backgroundColor:'transparent'},
  primary:{backgroundColor:accent,borderRadius:20},
  pressed:{opacity:.76},
  hover:{backgroundColor:'#182d54'},
  selected:{backgroundColor:'#1e4984'},
  disabled:{opacity:.42},
  buttonLabel:{fontSize:13,fontWeight:'600',color:ink},
  darkText:{color:'#170d11'},
  row:{minHeight:56,flexDirection:'row',alignItems:'center',gap:8,borderBottomWidth:1,borderColor:'#1d2944',
    paddingRight:4,borderRadius:8},
  rowActive:{backgroundColor:'#182d54'},
  trackAction:{flex:1,minWidth:0,flexDirection:'row',alignItems:'center',gap:10,minHeight:56,paddingVertical:6,
    paddingHorizontal:8,borderRadius:8},
  trackIndex:{width:28,alignItems:'center'},
  index:{color:quiet,fontSize:12,fontWeight:'600',fontVariant:['tabular-nums']},
  tempo:{color:muted,fontSize:12,fontVariant:['tabular-nums']},
  trackTitle:{fontSize:14,color:ink,fontWeight:'600'},
  activeText:{color:aqua},
  secondary:{fontSize:12,color:muted,marginTop:3},
  queuePanel:{padding:16},
  queueHeading:{color:ink,fontSize:14,fontWeight:'700',marginTop:20,marginBottom:8},
  queueRow:{borderTopWidth:1,borderColor:line,flexDirection:'row',alignItems:'center',paddingVertical:10,gap:12},
  thumb:{borderRadius:8,overflow:'hidden',backgroundColor:'#11255c'},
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
