import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, FlatList, Image, Modal, Platform, Pressable, SafeAreaView, ScrollView, StyleSheet, Text,
  TextInput, useWindowDimensions, View,
} from 'react-native';
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { StatusBar } from 'expo-status-bar';
import Feather from '@expo/vector-icons/Feather';
import * as mobile from './androidSpotify';
import { inApk, hosted } from './androidSpotify';
import * as shared from './sharedQueue';
import {bindDrawerSwipe,usePhoneNavigation} from './phoneNavigation';
import {ArtEditor,PlaylistArt} from './playlistArt';
import * as phone from './phoneStore';
import {measureLibrary, watchLibrary, updateLibrary, openMusic, warmSaved, recentLists, recentChanges, type Omission, type Report} from './libraryCoverage';
import {feelings,type Choice as FeelingChoice,type Dimensions,type Profile} from './emotion';
import * as engine from './phoneQueue';
import {seekPosition,skipTiming,spotifyTiming,type SkipTiming} from './phonePlayback';
import {SignIn,WebLibrary} from './webLibrary';
import {webPlayer,type Clock} from './webPlayer';
import {WebTransport,Timeline,type Repeat} from './webTransport';

export type Track = {
  language?:string;
  genreContext?:engine.GenreContext;
  art?:string;album?:string;
  link?:'missing'|'unavailable'|'unknown'|'labeled'|'features';
  emotion?:Profile;privateKey?:string;recordingKey?:string; recording_id?:string|null; label?:string; ambiences?:string[]; localEnergy?:number;
  id: number; title: string; artist: string; tags: string[]; tempo: number | null;
  loudness: number | null; audio_url: string | null; spotify_uri: string | null;
  source_url: string | null; license: string | null; seconds: number | null;
  ab_loudness?: number | null; onset_rate?: number | null; styles?: string[];
};
export type Playlist = { title: string; tracks: Omit<Track, 'id'>[]; unavailable?: number };
export type Session = {
  language?:string;
  web?:boolean;shuffle?:string;
  queueKey?:shared.QueueKey;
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
const API = inApk ? '' : process.env.EXPO_PUBLIC_API_URL ?? (Platform.OS === 'web'
  ? (globalThis.location?.port === '8081' ? 'http://127.0.0.1:8000' : '')
  : 'http://10.0.2.2:8000');
const ink = '#f8f8ff', muted = '#b4bfd7', quiet = '#95abca', line = '#233050';
const accent = '#ff8149', aqua='#5ae4fa', surface = '#090918', raised = '#131c36';
const cover = require('./assets/contours.webp');
type Icon = React.ComponentProps<typeof Feather>['name'];
const energyModes = {
  seguir: {label:'Seguir', icon:'music', color:ink, background:raised, next:'calma'},
  calma: {label:'Calma', icon:'feather', color:aqua, background:'#103444', next:'energia'},
  energia: {label:'Energía', icon:'zap', color:accent, background:'#402232', next:'seguir'},
} as const;

async function request<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(API + path, {
    method: body === undefined ? 'GET' : 'POST', credentials:'include', cache:'no-store',
    ...(body !== undefined && { headers: {'Content-Type':'application/json'}, body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    let detail: unknown;
    try { detail = (await response.json()).detail; } catch {}
    throw new Error(typeof detail === 'string' ? detail : 'No se pudo completar la solicitud a Spotify.');
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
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

const names=typeof Intl.DisplayNames==='function' ? new Intl.DisplayNames(['es'],{type:'language'}) : undefined;
function languageName(code:string) {
  const name=names?.of(code) ?? ({es:'Español',en:'Inglés'} as Record<string,string>)[code] ?? code.toUpperCase();
  return name.charAt(0).toUpperCase()+name.slice(1);
}

function LanguageSheet({session,close,choose}:{session:Session;close:()=>void;choose:(code?:string)=>void}) {
  const [ready,setReady]=useState(false);
  const [error,setError]=useState('');
  useEffect(()=>{
    engine.loadLanguages().then(()=>setReady(true)).catch(e=>setError(e.message));
  },[]);
  const options=useMemo(()=>{
    const counts=new Map<string,number>();
    if (ready) for (const t of session.tracks) {
      const code=engine.trackLanguage(t);
      if (code) counts.set(code,(counts.get(code) ?? 0)+1);
    }
    return [...counts].sort((a,b)=>b[1]-a[1]);
  },[ready,session.tracks]);
  const known=options.reduce((n,[,count])=>n+count,0);
  return <Modal transparent animationType="fade" onRequestClose={close}>
    <View style={s.shade}><View style={s.sheet}>
      <View style={s.titleRow}>
        <Text accessibilityRole="header" style={[s.h2,s.flex]}>Idioma de las canciones</Text>
        {panelButton('Cerrar',close,{icon:'x',iconOnly:true})}
      </View>
      <ScrollView contentContainerStyle={s.sheetBody}>
        <Text style={s.hint}>Solo para esta cola. Tus elecciones manuales tienen prioridad.</Text>
        {panelButton('Todos los idiomas',()=>choose(),{active:!session.language})}
        {error ? <Text style={s.hint}>{error}</Text> : !ready ?
          <ActivityIndicator color={accent} accessibilityLabel="Consultando idiomas"/> : <>
          <Text style={s.hint}>{known} de {session.tracks.length} pistas con idioma de la letra según MusicBrainz. Al filtrar se omiten las demás.</Text>
          {options.map(([code,count])=><View key={code}>
            {panelButton(languageName(code)+' · '+count,()=>choose(code),{active:session.language===code,label:languageName(code)})}
          </View>)}
        </>}
      </ScrollView>
    </View></View>
  </Modal>;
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

export type SongFit = 'like'|'dislike';
export type PassReview = {
  pass_number: number; satisfaction: number; effort: number; corrections: number | null;
  automatic: number; corrections_per_ten: number | null; comment?:string;
};
type Summary = {
  current: {pass_number:number; selections:number; automatic:number; completed:number; streak:number; longestStreak:number; skipped:number; redirected:number};
  reviews: PassReview[];
  coverage: {total:number; with_recording_id:number; with_comparable_peer:number; with_styles:number;
    with_energy_estimate:number; comparable_pairs:number; possible_pairs:number};
};

function useSongFits(session:Session) {
  const [fits,setFits]=useState<Record<number,SongFit>>();
  const [saving,setSaving]=useState(false);
  const [fitError,setFitError]=useState('');
  useEffect(()=>{
    let active=true;
    phone.songFits(session).then(value=>{if (active) setFits(value);})
      .catch(e=>{if (active) setFitError(e.message);});
    return ()=>{active=false;};
  },[session.id,session.pass_number]);
  async function mark(track:number, value:SongFit) {
    if (!fits || saving) return;
    setSaving(true);
    setFitError('');
    const next=fits[track]===value ? null : value;
    try {
      await phone.saveSongFit(session,track,next);
      setFits(old=>{const updated={...old}; if (next) updated[track]=next; else delete updated[track]; return updated;});
    } catch (e) {setFitError(e instanceof Error ? e.message : 'No se pudo guardar.');}
    finally {setSaving(false);}
  }
  return {fits,saving,fitError,mark};
}

function WebRatings({session,compact,busy,open}:{session:Session;compact:boolean;busy:boolean;open:()=>void}) {
  const {fits,saving,fitError,mark}=useSongFits(session);
  const id=session.current_id;
  const disabled=busy || saving || !fits || !id;
  return <View style={[s.footerOptions,{justifyContent:'center'}]}>
    {button('Encajó',()=>id && void mark(id,'like'),{icon:compact?undefined:'thumbs-up',
      active:!!id && fits?.[id]==='like',disabled})}
    {button('No encajó',()=>id && void mark(id,'dislike'),{icon:compact?undefined:'thumbs-down',
      active:!!id && fits?.[id]==='dislike',disabled})}
    {button('Valorar sesión',open,{icon:compact?undefined:'bar-chart-2',disabled:busy || saving})}
    {!!fitError && <Text accessibilityRole="alert" style={s.error}>{fitError}</Text>}
  </View>;
}

function SessionSheet({session, close, saved}: {
  session: Session; close: () => void; saved: (next?:Session) => void;
}) {
  const [summary,setSummary] = useState<Summary>();
  const [satisfaction,setSatisfaction] = useState(0);
  const [effort,setEffort] = useState(0);
  const [corrections,setCorrections] = useState('');
  const [comment,setComment] = useState('');
  const [historyLimit,setHistoryLimit]=useState(2);
  const {fits,saving,fitError,mark}=useSongFits(session);
  const [savingReview,setSavingReview] = useState(false);
  const busy=savingReview || saving;
  const [error,setError] = useState('');
  const initialized = useRef(false);
  useEffect(() => {
    let active = true;
    Promise.resolve(phone.summary(session)).then(data => {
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
        setComment(last.comment ?? '');
      }
      initialized.current = true;
    }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [session.id,session.pass_number,session.revision]);

  async function save() {
    setSavingReview(true);
    try {
      const automatic = session.automatic ?? 0;
      const review = {pass_number:session.pass_number,satisfaction,effort,automatic,
        corrections:corrections === '' ? null : Number(corrections),
        corrections_per_ten:corrections && automatic ? Math.round(Number(corrections)*100/automatic)/10 : null,
        comment:comment.trim() || (session.reviews?.find(r=>r.pass_number===session.pass_number)?.comment ? '' : undefined)};
      const next = {...session,revision:session.revision+1,
        reviews:[...(session.reviews ?? []).filter(r=>r.pass_number!==session.pass_number),review]};
      await phone.save(next,'review',undefined,undefined,review);
      saved(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar.');
    } finally { setSavingReview(false); }
  }

  function fitRow(id:number, label:string) {
    const track=session.tracks[id-1];
    if (!track) return null;
    return <View key={id} style={{gap:6}}>
      <Text style={s.secondary}>{track.title} · {track.artist} · {label}</Text>
      <View style={s.footerOptions}>
        {panelButton('Encajó',()=>void mark(id,'like'),{active:fits?.[id]==='like',disabled:busy || !fits,label:`Encajó · ${track.title}`})}
        {panelButton('No encajó',()=>void mark(id,'dislike'),{active:fits?.[id]==='dislike',disabled:busy || !fits,label:`No encajó · ${track.title}`})}
      </View>
    </View>;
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
          {error || fitError ? <Text accessibilityRole="alert" style={s.error}>{error || fitError}</Text> : null}
          {!summary && !error && <ActivityIndicator color={accent}/>}
          {stats?.selections===0 && <Text style={s.secondary}>Elige una canción para valorar su encaje y tu sesión.</Text>}
          {stats && stats.selections > 0 && <>
            <Text style={s.secondary}>{stats.completed} completadas · Racha actual {stats.streak} · Mejor racha {stats.longestStreak}</Text>
            <Text style={s.secondary}>{stats.automatic} selecciones automáticas · {stats.skipped} saltos · {stats.redirected} cambios de pista</Text>
            <Text style={s.trackTitle}>¿Cómo encajó cada canción?</Text>
            <Text style={s.hint}>Se guarda al tocar. Toca de nuevo para quitar la marca sin cambiar la cola.</Text>
            {session.current_id != null && fitRow(session.current_id,'Actual')}
            {session.history.slice(-historyLimit).reverse().map(({id,action})=>{
              const label=action==='finished'?'Completada':action==='skipped'?'Saltada':
                action==='redirected'?'Cambio manual':'Final sin confirmar';
              return fitRow(id,label);
            })}
            {historyLimit<session.history.length &&
              panelButton('Ver más canciones',()=>setHistoryLimit(n=>n+20))}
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
            <Text style={s.trackTitle}>Comentario opcional</Text>
            <Text style={s.hint}>Cuenta qué ocurrió durante esta escucha. Es un comentario para revisar más adelante. No cambia la cola.</Text>
            <TextInput accessibilityLabel="Comentario" style={s.input} multiline maxLength={2000}
              placeholder="¿Qué funcionó o falló?" placeholderTextColor={muted}
              value={comment} editable={!busy} onChangeText={setComment}/>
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
            <Text style={s.hint}>{data.with_comparable_peer} con datos comparables a otra pista. {data.comparable_pairs} de {data.possible_pairs} pares comparten alguna señal comparable.</Text>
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
  const {width,height} = useWindowDimensions();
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
  const [panel, setPanel] = useState<'spotify'|PhonePage|null>(inApk ? 'phone' : 'spotify');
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
  const [webStatus,setWebStatus]=useState('');
  const [enriched,setEnriched]=useState<Session>();
  const [omitted,setOmitted]=useState<Omission[]>([]);
  const [changes,setChanges]=useState<Awaited<ReturnType<typeof recentChanges>> & {list:string}>();
  async function showChanges(choice:Choice) {
    const owner=mobile.identity()?.owner;
    if (!owner) return;
    const state=await recentChanges(choice.id);
    if (mobile.identity()?.owner===owner) setChanges({...state,list:choice.name});
  }
  const [showOmitted,setShowOmitted]=useState(false);
  const webRead=useRef(0);
  const background=useRef<AbortController|null>(null);
  const reading=useRef<AbortController|null>(null);
  const [libraryStatus,setLibraryStatus]=useState('Buscando playlists…');
  const [catalogVersion,setCatalogVersion]=useState(0);
  const [research,setResearch]=useState('Comprobando catálogo…');
  const [proposals,setProposals]=useState<boolean>();
  const [allowMobile,setAllowMobile]=useState(false);
  const [syncAllowed,setSyncAllowed]=useState(false);
  const [savedQueue,setSavedQueue]=useState(false);
  const [sharedQueue,setSharedQueue]=useState<shared.Snapshot|null>(null);
  const [blocked,setBlocked]=useState(false);
  const [incoming,setIncoming]=useState<shared.Snapshot|null>(null);
  const link=useRef<ReturnType<typeof shared.follow>|undefined>(undefined);
  const [syncState,setSyncState] = useState('Comprobando…');
  const positionKey = 'position-'+account?.owner;
  const [pending,setPending] = useState(0);
  const [removeFiles,setRemoveFiles] = useState(false);
  const blobUrl = useRef('');
  const refreshed=useRef(false);
  const [selection,setSelection]=useState<Choice>();
  const [tabPlaying,setWebPlaying]=useState(false);
  const [clock,setClock]=useState<Clock>();
  const [volume,setVolume]=useState(1);
  const [repeat,setRepeat]=useState<Repeat>('off');
  const tab=useRef<ReturnType<typeof webPlayer>|undefined>(undefined);
  const playingQueue=useRef<Session|undefined>(undefined);
  const observedTrack=useRef<string|undefined>(undefined);
  const [ended,setEnded]=useState<{session:Session;advancedTo?:string;transition?:boolean}>();
  const [fromPhone]=useState(()=>hosted ? shared.readSelection() : undefined);
  const openedFromPhone=useRef(false);
  const pendingSelection=useRef<string|undefined>(undefined);
  const webPlaying=tabPlaying && playingQueue.current?.id===session?.id;
  const [connection, setConnection] = useState<Connection>();
  useEffect(()=>{
    if (inApk || !connection?.connected) return;
    const localToken=async()=> (await request<{access_token:string}>('/api/spotify/player-token',{})).access_token;
    const localPlay=async(uri:string,device_id:string)=>request<void>('/api/spotify/play',{uris:[uri],device_id});
    const localQueue=async(uri:string,device_id:string)=>request('/api/spotify/control',{action:'queue',uri,device_id});
    const instance=webPlayer(hosted ? mobile.webPlayerToken : localToken,
      hosted ? mobile.playInBrowser : localPlay,setWebPlaying,(advancedTo,transition)=>{
        if (playingQueue.current) setEnded({session:playingQueue.current,advancedTo,transition});
      },setMessage,setClock,setVolume,hosted ? mobile.enqueueInBrowser : localQueue);
    tab.current=instance;
    return ()=>{instance.close();tab.current=undefined;playingQueue.current=undefined;};
  },[connection?.connected]);
  const [choices, setChoices] = useState<Choice[]>();
  const [art,setArt]=useState(new Map<string,number>());
  const [editingArt,setEditingArt]=useState<Choice>();
  const shelfLists=useMemo(()=>[favorites,...(choices ?? [])],[choices]);
  useEffect(()=>{
    if (!account || hosted) return;
    let current=true;
    phone.playlistArt(shelfLists.map(list=>list.id))
      .then(value=>{if(current) setArt(value);})
      .catch(()=>{if(current) setMessage('No se pudieron cargar los diseños de tus playlists.');});
    return ()=>{current=false;};
  },[account,shelfLists]);
  const [showQueue, setShowQueue] = useState(false);
  const [showGraph, setShowGraph] = useState(false);
  const [showLanguages,setShowLanguages]=useState(false);
  const [showFeedback, setShowFeedback] = useState(false);
  const [showSummary, setShowSummary] = useState(false);
  const [reviewOffer,setReviewOffer]=useState<string>();
  const lastReviewOffer=useRef<string|undefined>(undefined);
  function offerReview(state:Session,paused=false) {
    const key=state.id+'/'+state.pass_number;
    if (lastReviewOffer.current===key || state.reviews?.some(r=>r.pass_number===state.pass_number)) return;
    const completed=state.history.filter(entry=>entry.action==='finished').length;
    if (completed>=5 || !state.current_id || (paused && completed>0)) {
      lastReviewOffer.current=key;
      setReviewOffer(key);
    }
  }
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
  function persist(next: Session) {
    if (playingQueue.current?.id===next.id) playingQueue.current=next;
    setSession(next);
    if (inApk && account && next.tracks.some(t=>t.spotify_uri)) {
      phone.cache('active-queue',next).then(()=>setSavedQueue(true)).catch(()=>setMessage('No se pudo guardar la cola en el teléfono.'));
    }
  }

  async function openPlaylist(playlist: Playlist,quick=false,signal?:AbortSignal,list?:string,restore?:shared.Snapshot) {
    if (!playlist.tracks.length) throw new Error('Esta biblioteca no tiene pistas disponibles.');
    const updates=account && playlist.tracks.some(t=>t.spotify_uri)
      ? await phone.catalog().catch(()=>undefined) : undefined;
    const next = await engine.create(playlist,updates,
      gaps=>phone.queueResearch(gaps).catch(()=>setResearch('No se pudieron guardar los pendientes.')));
    if (!inApk) next.web=true;
    if (list && account) await shared.identify(next,account.owner,list);
    if (signal?.aborted) throw new Error('Lectura cancelada.');
    if (restore) {
      displaySession(shared.restore(next,restore),playlist.unavailable);
      return;
    }
    if (quick) {
      const playing=engine.apply(next,'play',{id:1});
      if (inApk) {
        displaySession(playing,playlist.unavailable);
        await openBrowserPlayer(playing);
        return;
      }
      await sendSelection(playing,'play',1);
      displaySession(playing,playlist.unavailable,inApk);
      link.current?.publish(playing);
    } else displaySession(next,playlist.unavailable);
  }

  function displaySession(next:Session, unavailable=0, keepPlaybackNotice=false) {
    player.pause();
    if (inApk && !next.tracks[0]?.spotify_uri) releasePhone();
    if (blobUrl.current) URL.revokeObjectURL(blobUrl.current);
    blobUrl.current = '';
    setRemoveFiles(false);
    loadedTrack.current = null;
    seekOnLoad.current = null;
    playingTrack.current = null;
    setShowGraph(false);
    setShowFeedback(false);
    setShowSummary(false);
    setSearch('');
    setOnlyUnlabeled(false);
    setShowQueue(false);
    setPanel(null);
    if (!inApk) toTop();
    if (!keepPlaybackNotice) setNotice(!hosted && unavailable ? `Hay ${unavailable} entradas sin reproducción disponible.` : '');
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
    catch (error) { setMessage(error instanceof TypeError
      ? inApk ? 'No se pudo completar la acción. Vuelve a intentarlo.'
        : 'No pudimos conectar con DQueue. Comprueba internet y vuelve a intentar.'
      : error instanceof Error ? error.message : 'La acción falló.'); }
    finally { lock.current = false; setBusy(false); setRefreshing(false); }
  }

  useEffect(() => {
    if (!account) return;
    const channel=shared.follow(account.owner,setBlocked,(queue,conflict,remote)=>{
      setSharedQueue(queue);
      setIncoming(remote ? queue : null);
      if (conflict) setNotice('La cola cambió en otro dispositivo. Se conservó la versión más reciente.');
    });
    link.current=channel;
    const stopResearch=phone.watchResearch(setResearch,()=>setCatalogVersion(v=>v+1),setLastCheck,channel.refresh);
    const stop=phone.watchSync((n,status)=>{setPending(n);setSyncState(status);});
    function stopShared(){stop();stopResearch();channel.stop();link.current=undefined;}
    if (hosted) {
      void recentLists().then(lists=>{
        if (lists && mobile.identity()?.owner===account.owner) setChoices(old=>old ?? lists);
      }).catch(()=>{});
      const load=()=>{
        if (!mobile.canSync()) return;
        void refreshWeb(false);
      };
      const release=mobile.watchNetwork(load);
      const timer=setInterval(load,6*3600000);
      load();
      return ()=>{clearInterval(timer);release();background.current?.abort();stopShared();};
    }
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
    const stopLibrary=watchLibrary(setLibraryStatus,(items,fresh)=>{
      setChoices(items);
      if (fresh) setCheckedAt(new Date().toLocaleTimeString('es',{hour:'2-digit',minute:'2-digit'}));
    });
    return ()=>{mounted=false;release();stopShared();stopLibrary();};
  },[account]);

  useEffect(()=>{
    if (!account || !catalogVersion || !session?.tracks.some(t=>t.privateKey)) return;
    let current=true;
    const id=session.id;
    Promise.all([phone.catalog(),session.tracks.some(t=>t.spotify_uri) ? engine.index() : Promise.resolve(new Uint8Array())]).then(([updates,bytes])=>{
      if (!current) return;
      if (hosted) setEnriched(engine.refreshTracks(session,bytes,updates));
      else setSession(s=>s?.id===id ? engine.refreshTracks(s,bytes,updates) : s);
    }).catch(()=>{if(current) setResearch('Actualización pendiente al reabrir la lista.');});
    return ()=>{current=false;};
  },[catalogVersion,session?.id,account]);

  function releasePhone() {
    playingQueue.current=undefined;
    setClock(undefined);
  }

  async function signOut() {
    releasePhone();
    player.pause();
    await link.current?.relinquish().catch(()=>{});
    (window as any).DQueueVault?.playback?.('',false,0,0,'',false);
    await phone.pruneCache().catch(()=>{});
    if (blobUrl.current) URL.revokeObjectURL(blobUrl.current);
    await mobile.disconnect();
    setSession(undefined);
    setConnection(undefined);
    setChoices(undefined);
    setArt(new Map());setEditingArt(undefined);setChanges(undefined);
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
    setPanel(inApk ? 'phone' : 'spotify');
    toTop();
  }
  function goBack() {
    if (changes) {setChanges(undefined);return true;}
    if (editingArt) {setEditingArt(undefined);return true;}
    if (drawer) {setDrawer(false);return true;}
    if (showLanguages) {setShowLanguages(false);return true;}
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
  const pull=usePhoneNavigation(refresh,goBack,!canPull || busy || showGraph || showLanguages || showSummary || drawer || !!editingArt || !!changes);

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
    void run(async()=>{
      try {
        if (hosted) {
          setConnection({enabled:true,connected:false});
          const user=await mobile.startWeb();
          if (user) {
            setAccount(user);
            setConnection({enabled:true,connected:true});
          }
          return;
        }
        const info=await request<Connection>('/api/spotify/status');
        setConnection(info);
        if (location.search==='?login=failed') {
          history.replaceState(null,'','/');
          setMessage('No se completó el acceso a Spotify. Vuelve a conectar tu cuenta.');
        }
        if (info.connected) await refreshWeb();
      } finally {setLoading(false);}
    });
  }, []);

  async function refreshWeb(force=true) {
    if (!hosted) {
      setChoices(await request<Choice[]>('/api/spotify/playlists'));
      return;
    }
    if (background.current) return;
    const ctl=new AbortController();
    background.current=ctl;
    setWebStatus('Actualizando tu biblioteca…');
    void engine.index().catch(()=>{});
    const lists=(async()=>{
      if (!force) {
        const checked=await phone.cached<number>('lists-checked').catch(()=>undefined);
        if (checked && Date.now()-checked<6*3600000 && await recentLists()) return;
      }
      const items=await mobile.playlists(ctl.signal);
      if (ctl.signal.aborted) return;
      setChoices(items);
      await phone.cache('lists',items).then(()=>phone.cache('lists-checked',Date.now())).catch(()=>{});
    })();
    const likes=warmSaved(ctl.signal,text=>setWebStatus('Mis me gusta · '+text),force);
    const results=await Promise.allSettled([lists,likes]);
    if (!ctl.signal.aborted) {
      const error=results.find(r=>r.status==='rejected');
      if (!error && force) refreshed.current=true;
      setWebStatus(error ? error.reason?.message || 'Actualización pendiente' : '');
    }
    background.current=null;
  }

  async function disconnectWeb() {
    if (hosted) {
      await link.current?.relinquish().catch(()=>{});
      await mobile.disconnect();
      tab.current?.close();
      playingQueue.current=undefined;
      background.current?.abort();
      await phone.clearWebCache().catch(()=>{});
      location.replace('/web/');
      return;
    }
    await request('/api/spotify/disconnect',{});
    setConnection({enabled:true,connected:false});
    setChoices(undefined);
    setChanges(undefined);
    setSelection(undefined);
    setSession(undefined);
    setWebPlaying(false);
    setFilterLists('');
    home();
  }

  const byId = useMemo(() => new Map(session?.tracks.map(track => [track.id, track])), [session?.tracks]);
  const passed = useMemo(() => new Set(session?.history.map(event => event.id)), [session?.history]);
  const current = session?.current_id == null ? undefined : byId.get(session.current_id);
  useEffect(()=>{
    if (busy || !incoming) return;
    setIncoming(null);
    if (session && session.id===pendingSelection.current) return;
    if (!session?.queueKey || (session.id!==incoming.id && !session.revision) ||
        session.queueKey.order!==incoming.order ||
        session.queueKey.source!==incoming.source || session.tracks.length!==incoming.size) return;
    if (hosted) playingQueue.current=undefined;
    if (inApk) releasePhone();
    if (incoming.language) void run(async()=>{
      await engine.loadLanguages();
      if (account?.owner===mobile.identity()?.owner) persist(shared.restore(session,incoming));
    });
    else persist(shared.restore(session,incoming));
  },[incoming,busy]);
  const queue = session ? [...session.manual_queue, ...session.upcoming].flatMap(id => {
    const track = byId.get(id);
    return track ? [track] : [];
  }) : [];
  const selectedSpotify = Boolean(session?.tracks.some(track => track.spotify_uri));
  const linked = useMemo(()=>{
    if (!session || !selectedSpotify) return;
    const tracks=session.tracks.filter(t=>t.spotify_uri);
    const labeled=tracks.filter(t=>t.link==='labeled').length;
    return {labeled, pending:tracks.length-labeled, unavailable:tracks.some(t=>t.link==='unavailable')};
  },[session?.tracks,selectedSpotify]);
  const available=useMemo(()=>session ? engine.availableCount(session) : 0,[session]);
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
    Promise.resolve(engine.neighbors(session,current))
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
      const uri = await phone.audioUrl(track.id);
      if (blobUrl.current) URL.revokeObjectURL(blobUrl.current);
      blobUrl.current = uri;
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

  // An accepted command is not evidence that the listener heard or liked the song.
  async function record(state:Session,kind:string,target?:number,previous?:number|null,
    outcome:phone.Outcome='applied',rating?:string,details?:phone.AttemptDetails) {
    if (!account || mobile.identity()?.owner!==account.owner) return;
    await phone.save(state,kind,target,rating,undefined,previous,outcome,details)
      .catch(()=>setMessage('No se pudo guardar esta acción. Comprueba el almacenamiento.'));
  }

  type ActionResult=(s:Session,o:phone.Outcome,skip?:{id:number;timing?:SkipTiming})=>void;
  async function attempted<T>(state:Session,kind:string,target:number|undefined,previous:number|null|undefined,
    details:Omit<phone.AttemptDetails,'phase'|'attempt'>, operation:(result:ActionResult)=>Promise<T>, rating?:string) {
    const attempt=engine.uid();
    await record(state,kind,target,previous,'applied',rating,{...details,phase:'intent',attempt});
    let resultState=state, outcome:phone.Outcome='applied', timing:SkipTiming|undefined;
    try {
      const value=await operation((s,o,skip)=>{
        resultState=s;outcome=o;
        if (skip) {target=previous=skip.id;timing=skip.timing;}
      });
      await record(resultState,kind,target,previous,outcome,rating,{...details,...timing,phase:'result',attempt});
      return value;
    } catch (error) {
      await record(resultState,kind,target,previous,'failed',rating,{...details,phase:'result',attempt});
      throw error;
    }
  }

  async function sendSelection(state:Session,kind:string,target?:number,previous?:number|null,hasControl=false) {
    const track=state.tracks[state.current_id!-1];
    return attempted(state,kind,target,previous,{},async result=>{
      // A transition has already checked this device in the finish operation.
      if (!hasControl) await link.current?.claim();
      await playSelection(track,state);
      result(state,'sent');
    });
  }

  async function playSelection(track: Track, state: Session,skip=false) {
    if (track.spotify_uri) {
      if (!connection?.connected) throw new Error('Conecta Spotify o abre esta pista en tu reproductor.');
      player.pause();
      if (!tab.current) throw new Error('Abre DQueue web para reproducir Spotify.');
      await tab.current.play(track.spotify_uri,skip);
      pendingSelection.current=undefined;
      observedTrack.current=undefined;
      playingQueue.current=state;
      setNotice('');
    } else if (inApk && track.audio_url) {
      await playAudio(track, state.id);
    }
  }

  function saveFeeling(choice:FeelingChoice) {
    if (!account || !current?.privateKey || !session) return;
    const key=current.privateKey, id=session.id;
    void run(async()=>{
      const stats=await phone.rememberFeeling(key,choice);
      if (mobile.identity()?.owner!==account.owner) return;
      const next=engine.respond(session,key,stats);
      next.revision++;
      if (current.spotify_uri) {
        await record(next,'reset' in choice?'reset_feeling':'feeling',current.id);
        persist(next);
        if (!blocked) link.current?.publish(next);
      } else setSession(old=>old?.id===id ? next : old);
    });
  }

  async function act(kind: string, data: Record<string, unknown> = {}, playNext = false, source=session) {
    if (!source) return;
    if (inApk && playNext && source.tracks[0]?.spotify_uri) {
      return run(async()=>{
        const selected=engine.apply(source,kind,data);
        persist(selected);
        if (selected.current_id) await openBrowserPlayer(selected);
      });
    }
    if (playNext) tab.current?.activate();
    await run(async () => {
      const remote=!!source.tracks[0]?.spotify_uri;
      const execute=async (result:ActionResult)=>{
      if (remote) await link.current?.claim();
      const sample=remote && kind==='skip' && playingQueue.current?.id===source.id
        ? await tab.current?.sample().catch(()=>undefined) : undefined;
      const skip=kind==='skip' && source.current_id ? {id:source.current_id,
        timing:remote ? spotifyTiming(source,sample)
          : loadedTrack.current===source.current_id && status.isLoaded
            ? skipTiming(Math.round(status.currentTime*1000),Math.round(status.duration*1000)) : undefined
      } : undefined;
      let next = engine.apply(source,kind,data);
      if (kind==='restart' && playNext) next=engine.apply(next,'play',next.language?{}:{id:source.history[0]?.id ?? source.current_id});
      if (!inApk && kind==='restart' && !playNext && playingQueue.current?.id===source.id) {
        await tab.current?.pause();
        playingQueue.current=undefined;
      }
      const target=Number(data.id) || undefined;
      if (remote && playNext && next.current_id) {
        await playSelection(next.tracks[next.current_id-1],next,kind==='skip');
        result(next,'sent',skip);
      } else if (remote) {
        if (!next.current_id && source.id===playingQueue.current?.id && kind==='skip') {
          await tab.current?.pause();
          playingQueue.current=undefined;
        }
        result(next,'applied',skip);
      }
      else await phone.save(next,kind,target,undefined,undefined,source.current_id,'applied',skip?.timing);
      if (playingQueue.current?.id===next.id) playingQueue.current=next;
      if (source.id===session?.id) persist(next);
      if (!remote && kind==='finish') offerReview(next);
      if (remote) link.current?.publish(next);
      if (kind==='language') {
        setNotice(next.language && !next.upcoming.length && next.current_id ?
          'Sin más sugerencias en ese idioma. Puedes elegir Todos los idiomas para continuar.' : '');
      } else if (kind === 'direction' && next.direction_supported === false) {
        setNotice(next.upcoming.length ? 'Se acabó esa intensidad. La cola seguirá con lo más cercano.' :
          'No quedan más canciones distintas para esta pasada.');
      } else if (kind === 'restart' || (!inApk && (kind==='direction' || kind==='play' || kind==='shuffle'))) setNotice('');
      if (kind === 'label') setNotice('Intensidad actualizada para la cola automática.');
      if (kind === 'ambience') setNotice('Ambientes actualizados para la cola automática.');
      if (next.current_id !== source.current_id || kind === 'restart') {
        setShowGraph(false);
        playingTrack.current = null;
        player.pause();
        loadedTrack.current = null;
        seekOnLoad.current = null;
        if (inApk) globalThis.localStorage?.removeItem(positionKey);
        const track = next.tracks.find(t => t.id === next.current_id);
        if (inApk && !remote && playNext && track) await playSelection(track,next);
      }
      };
      if (remote) await attempted(source,kind,Number(data.id)||undefined,source.current_id,
        kind==='direction'?{requested_direction:String(data.direction)}:
        kind==='label'?{requested_energy:String(data.energy)}:
        kind==='ambience' && Array.isArray(data.ambiences) && data.ambiences.length<=12 &&
          data.ambiences.every(x=>typeof x==='string' && x.length<=50)
          ?{requested_ambiences:data.ambiences as string[]}:{},execute,
        data.rating==='dislike'?'dislike':undefined);
      else await execute(()=>{});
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

  function toggleWeb(source:Session) {
    const track=source.current_id && source.tracks[source.current_id-1];
    if (!track || !track.spotify_uri) return;
    tab.current?.activate();
    void run(async()=>{
      const kind=pendingSelection.current===source.id ? 'play' :
        playingQueue.current?.id===source.id ? (tabPlaying?'pause':'resume') : 'replay';
      await attempted(source,kind,track.id,track.id,{},async result=>{
        await link.current?.claim();
        if (playingQueue.current?.id===source.id) {
          const command=await tab.current?.toggle(track.spotify_uri!);
          if (command) {
            if (command==='pause') offerReview(source,true);
            result(source,'sent');
            return;
          }
        }
        await playSelection(track,source);
        link.current?.publish(source);
        result(source,'sent');
      });
    });
  }

  function play() {
    if (complete) {
      void act('restart',{},!inApk);
    } else if (current?.spotify_uri && session) {
      if (inApk) void run(()=>openBrowserPlayer(session));
      else toggleWeb(session);
    } else if (current?.audio_url) {
      if (status.playing) {
        player.pause();
        if (session) {
          void record(session,'pause',current.id);
          offerReview(session,true);
        }
        if (Platform.OS === 'web' && account) {
          globalThis.localStorage?.setItem(positionKey, JSON.stringify({
            session:session?.id, track:current.id, seconds:status.currentTime,
          }));
        }
      } else if (session) void run(async()=>{
        await playSelection(current, session);
        await record(session,'resume',current.id);
      });
    } else if (!current) {
      void act('play', {}, true);
    }
  }

  useEffect(()=>{
    const active=playingQueue.current;
    if (!hosted || busy || blocked || !active?.current_id || !clock || clock.paused ||
        active.tracks[active.current_id-1]?.spotify_uri!==clock.uri) return;
    const key=[active.id,active.pass_number,active.current_id].join('/');
    if (observedTrack.current===key) return;
    observedTrack.current=key;
    void record(active,'started',active.current_id);
  },[clock,busy,blocked,session]);

  useEffect(()=>{
    const active=playingQueue.current;
    if (inApk || !active?.current_id || !clock || clock.paused || !clock.duration ||
        busy || blocked || incoming || repeat==='one') return;
    if (active.tracks[active.current_id-1]?.spotify_uri!==clock.uri) return;
    const delay=Math.max(0,clock.at+clock.duration-clock.position-performance.now()-5000);
    const timer=setTimeout(()=>{
      if (lock.current || playingQueue.current!==active ||
          performance.now()>=clock.at+clock.duration-clock.position) return;
      const next=engine.apply(active,'finish',{id:active.current_id});
      const uri=next.current_id && next.tracks[next.current_id-1]?.spotify_uri;
      if (!uri || uri===clock.uri) return;
      void tab.current?.queueNext(clock.uri,uri).catch(()=>{
        if (playingQueue.current===active) setNotice('Se intentará iniciar la siguiente canción al terminar esta.');
      });
    },delay);
    return ()=>clearTimeout(timer);
  },[clock,session,busy,blocked,incoming,repeat]);

  useEffect(()=>{
    if (!ended || busy || lock.current) return;
    setEnded(undefined);
    const active=playingQueue.current;
    if (!active?.current_id || blocked || incoming || active.id!==ended.session.id ||
        active.current_id!==ended.session.current_id || !connection?.connected) return;
    const finished=active.current_id;
    void run(async()=>{
      const signal=mobile.listeningDetails() ? {end_signal:ended.transition?'transition' as const:'player' as const} : {};
      const next=await attempted(active,'finish',finished,finished,signal,async result=>{
        await link.current?.claim();
        const next=repeat==='one' ? {...active,revision:active.revision+1} :
          engine.apply(active,'finish',{id:finished});
        if (session?.id===next.id) offerReview(next);
        result(next,'applied');
        playingQueue.current=next.current_id ? next : undefined;
        if (session?.id===active.id) persist(next);
        link.current?.publish(next);
        return next;
      });
      if (repeat==='one') {
        await sendSelection(next,'replay',finished,finished,true);
      } else if (next.current_id) {
        const track=next.tracks[next.current_id-1];
        if (track.spotify_uri!==ended.advancedTo) await sendSelection(next,'play',track.id,finished,true);
      } else if (repeat==='all') {
        const restarted=engine.apply(engine.apply(next,'restart',{}),'play',next.language?{}:{id:next.history[0].id});
        if (!restarted.current_id) {
          if (ended.advancedTo) await tab.current?.pause();
          return;
        }
        await sendSelection(restarted,'play',restarted.current_id ?? undefined,finished,true);
        if (session?.id===active.id) persist(restarted);
        link.current?.publish(restarted);
      } else if (ended.advancedTo) await tab.current?.pause();
    });
  },[ended,busy,blocked,incoming,session,connection,repeat]);

  useEffect(()=>{
    if (inApk || !session || busy || showGraph || showLanguages || showSummary) return;
    function shortcut(event:KeyboardEvent) {
      if (event.code!=='Space' || event.altKey || event.ctrlKey || event.metaKey ||
        event.defaultPrevented || (event.target instanceof Element &&
        event.target.closest('input,textarea,button,[role=button],[contenteditable=true]'))) return;
      event.preventDefault();
      if (!event.repeat) playingQueue.current?.current_id ? toggleWeb(playingQueue.current) : play();
    }
    window.addEventListener('keydown',shortcut);
    return ()=>window.removeEventListener('keydown',shortcut);
  },[session,panel,busy,showGraph,showLanguages,showSummary,webPlaying]);

  const transport=playingQueue.current ?? session;
  const song=transport?.current_id ? transport.tracks[transport.current_id-1] : undefined;
  const hasNext=!!(transport?.manual_queue.length || transport?.upcoming.length);
  const localClock:Clock|undefined=song?.audio_url && loadedTrack.current===song.id && status.isLoaded ?
    {uri:song.audio_url,position:Math.round(status.currentTime*1000),duration:Math.round(status.duration*1000),
      at:performance.now(),paused:!status.playing} : undefined;
  const phoneTime=localClock;
  const controlsDisabled=busy || !!(song?.spotify_uri && (blocked || !connection?.connected));
  const mediaPosition=useRef(0);
  const mediaState=useRef('');
  useEffect(()=>{
    if (!inApk) return;
    const bridge=(window as any).DQueueVault;
    if (!session || !current?.audio_url) {
      bridge?.playback?.('',false,0,0,'',false);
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
    bridge?.playback?.(current.title || 'Música local',status.playing,Math.round(position*1000),Math.round(total*1000),current.artist,hasNext);
    if (account && position>0) {
      try {localStorage.setItem(positionKey,JSON.stringify({session:session.id,track:current.id,seconds:position}));} catch {}
    }
  },[session?.id,current?.id,status.isLoaded,status.playing,status.currentTime,status.duration,status.didJustFinish,hasNext]);

  async function openBrowserPlayer(source:Session) {
    if (!source.current_id) return;
    if (!navigator.onLine) throw new Error('Spotify necesita internet para reproducir.');
    const fragment=shared.browserSelection(source,source.current_id);
    await link.current?.relinquish();
    player.pause();
    setNotice('Pulsa reproducir en DQueue web para escuchar la canción seleccionada.');
    location.assign(mobile.website+'web/#dq='+fragment);
  }

  function seekPhone(value:number) {
    if (!song || !transport || lock.current) return;
    const ms=seekPosition(value,Math.round(status.duration*1000));
    if (ms==null) return;
    if (song.audio_url && loadedTrack.current===song.id) {
      void run(async()=>{
        mediaState.current='seek';
        await player.seekTo(ms/1000);
        await record(transport,'seek',song.id);
      });
    }
  }

  function phoneAction(action:string,ms=0) {
    if (!song || !transport || lock.current || song.spotify_uri) return;
    const active=status.playing;
    const elapsed=status.currentTime*1000;
    if (action==='next' && hasNext) void act('skip',{id:song.id},true,transport);
    else if (action==='previous' && elapsed<3000 && transport.history.length) void act('previous',{},true,transport);
    else if (action==='previous' || action==='seek') seekPhone(action==='previous'?0:ms);
    else if ((action==='play' && !active) || (action==='pause' && active)) {
      play();
    }
  }

  useEffect(()=>{
    if (!inApk || !song || !song.audio_url) return;
    (window as any).dqueueMedia=phoneAction;
    return ()=>{delete (window as any).dqueueMedia;};
  });

  function rate(field: 'song'|'placement', rating: 'like'|'dislike') {
    if (!session || !current) return;
    void run(async () => {
      const next = {...session, revision:session.revision+1, votes:{...session.votes}};
      const from = session.history.at(-1)?.id;
      if (field === 'placement' && from) {
        const key = from+'/'+current.id+'/'+session.direction;
        const old = next.votes[key] ?? {sum:0,count:0};
        next.votes[key] = {sum:old.sum+(rating==='like'?1:-1),count:old.count+1};
      }
      await phone.save(next,field,current.id,rating);
      persist(next);
      setNotice('Valoración guardada para esta escucha.');
      setShowFeedback(false);
    });
  }

  function openSpotifyPanel() {
    const next = panel === 'spotify' ? null : 'spotify';
    setFilterLists(''); setShownLists(30);
    setPanel(next);
    if (next && connection?.connected && !choices) void run(async()=>{await loadChoices();});
  }

  useEffect(()=>{
    if (!enriched || busy) return;
    setEnriched(undefined);
    if (!session || session.id!==enriched.id) return;
    if (enriched.tracks.length<session.tracks.length ||
        session.tracks.some((t,i)=>t.spotify_uri!==enriched.tracks[i]?.spotify_uri)) return;
    const updated={...session,queueKey:enriched.queueKey,tracks:enriched.tracks};
    const ready=blocked || (session.current_id && playingQueue.current?.id!==session.id)
      ? updated : engine.replan(updated);
    persist(ready);
    if (ready.revision && !blocked && (!session.queueKey ||
        ready.upcoming.join()!==session.upcoming.join())) link.current?.publish(ready);
  },[busy,enriched]);

  async function openWebMusic(choice:Choice|undefined,quick:boolean,ctl:AbortController,restore?:shared.Snapshot,
    selected?:shared.BrowserSelection) {
    const read=++webRead.current;
    refreshed.current=false;
    const owner=account!.owner, list=choice?.id ?? 'saved';
    const title=choice?.name ?? 'Mis me gusta';
    type Music=Awaited<ReturnType<typeof openMusic>>;
    let show!:(music:Music)=>void;
    const first=new Promise<Music>(resolve=>{show=resolve;});
    let partial=false;
    const full=openMusic(choice,s=>{if (!partial) setOpening(s);},ctl.signal,restore?'remote':false,
      restore || selected ? undefined : music=>{partial=true;show(music);});
    const initial=await Promise.race([full,first]);
    if (ctl.signal.aborted) throw new Error('Lectura cancelada.');
    if (!initial.tracks.length) throw new Error('Esta lista no tiene pistas disponibles.');
    const prepared=async(music:Music)=>{
      const updates=await phone.catalog().catch(()=>undefined);
      const next=await engine.create({title,...music},updates,
        gaps=>phone.queueResearch(gaps).catch(()=>setResearch('Pendientes sin guardar.')));
      await shared.identify(next,owner,list);
      return next;
    };
    // Allow browsing and playback even while the index or later pages are in flight.
    const ready=!!selected || (!partial && engine.indexReady);
    let next:Session;
    if (ready) next=await prepared(initial);
    else {
      next={title,id:engine.uid(),revision:0,pass_number:1,current_id:null,
        tracks:initial.tracks.map((t,i)=>({...t,id:i+1})),manual_queue:[],upcoming:[],direction:'seguir',history:[]};
      if (!partial) await shared.identify(next,owner,list);
    }
    next.web=true;
    if (selected) {
      if (next.queueKey?.source!==selected.source || next.queueKey.order!==selected.order ||
          !next.tracks[selected.track-1] || selected.manual.some(id=>!next.tracks[id-1]))
        throw new Error('La playlist cambió. Vuelve a elegir la canción desde el teléfono.');
      next.manual_queue=selected.manual;
      if (selected.language) {
        await engine.loadLanguages();
        next.language=selected.language;
      }
      next=engine.apply(next,'play',{id:selected.track});
      pendingSelection.current=next.id;
    }
    if (restore && next.queueKey?.order!==restore.order) {
      const reload=await openMusic(choice,setOpening,ctl.signal,'spotify');
      next=await prepared(reload);
      setOmitted(reload.omitted);
      displaySession(shared.restore({...next,web:true},restore),reload.unavailable);
      setSelection(choice ?? favorites);
      playingQueue.current=undefined;
      return;
    }
    if (restore) next=shared.restore(next,restore);
    if (quick) {
      next=engine.apply(next,'play',{id:1});
      await sendSelection(next,'play',1);
      link.current?.publish(next);
    }
    if (ctl.signal.aborted) throw new Error('Lectura cancelada.');
    setOmitted(initial.omitted);
    displaySession(next,initial.unavailable);
    if (selected) setNotice('Pulsa reproducir para escuchar tu selección de Android.');
    setSelection(choice ?? favorites);
    if (restore) playingQueue.current=undefined;
    if (!ready) {
      const id=next.id;
      const valid=()=>webRead.current===read && mobile.identity()?.owner===owner;
      void full.then(async music=>{
        if (!valid()) return;
        setOmitted(music.omitted);
        if (partial && !engine.indexReady) {
          const raw={...next,tracks:music.tracks.map((t,i)=>({...t,id:i+1}))};
          await shared.identify(raw,owner,list);
          if (valid()) setEnriched(raw);
        }
        const updated=await prepared(music);
        if (valid()) setEnriched({...updated,id});
      }).catch(()=>{if (valid()) setMessage('Carga incompleta. Actualiza la biblioteca para volver a intentarlo.');});
    }
  }

  useEffect(()=>{
    if (!fromPhone || !account || busy || loading || openedFromPhone.current) return;
    if (!choices && !webStatus) return;
    let canceled=false;
    void shared.sourceKeys(account.owner,shelfLists.map(c=>c.id)).then(keys=>{
      if (canceled || lock.current || openedFromPhone.current) return;
      const choice=shelfLists.find(c=>keys.get(c.id)===fromPhone.source);
      if (!choice && !choices) return;
      openedFromPhone.current=true;
      shared.clearSelection();
      void run(async()=>{
        if (!choice) throw new Error('No se encontró la playlist. Comprueba la cuenta de Spotify y actualiza tu biblioteca.');
        const ctl=new AbortController();
        reading.current=ctl;
        try {await openWebMusic(choice===favorites ? undefined : choice,false,ctl,undefined,fromPhone);}
        finally {reading.current=null;setOpening('');}
      });
    }).catch(()=>{if (!canceled) setMessage('No se pudo abrir la selección del teléfono.');});
    return ()=>{canceled=true;};
  },[account,fromPhone,choices,shelfLists,webStatus,busy,loading]);

  async function loadPlaylist(path:string, choice?:Choice,quick=false,restore?:shared.Snapshot) {
    if (quick) tab.current?.activate();
    if (inApk || hosted) {
      const ctl=new AbortController();
      reading.current=ctl;
      try {
        if (quick && !navigator.onLine) throw new Error('Spotify necesita internet para reproducir.');
        if (hosted) return await openWebMusic(choice,quick,ctl,restore);
        const music=await openMusic(choice,setOpening,ctl.signal,restore?'remote':false);
        await openPlaylist({title:choice?.name ?? 'Canciones que te gustan',...music},quick,ctl.signal,choice?.id ?? 'saved',restore);
        return;
      } finally { reading.current=null;setOpening(''); }
    }
    const playlist=await request<Playlist>(path);
    if (!playlist.tracks.length) throw new Error('Spotify no devolvió canciones disponibles en esta lista.');
    if (!playlist.tracks.every(t=>t.spotify_uri && !t.audio_url)) throw new Error('Esta lista contiene pistas ajenas a Spotify.');
    await openPlaylist(playlist,quick);
    setSelection(choice ?? favorites);
  }

  async function resumeQueue() {
    const saved=inApk ? await phone.cached<Session>('active-queue') : undefined;
    if (sharedQueue?.language || saved?.language) await engine.loadLanguages();
    if (sharedQueue && account && mobile.canSync()) {
      if (saved?.queueKey?.order===sharedQueue.order) {
        const [bytes,updates]=await Promise.all([engine.index(),phone.catalog()]);
        displaySession(shared.restore(engine.refreshTracks(saved,bytes,updates),sharedQueue));
        return;
      }
      const keys=await shared.sourceKeys(account.owner,shelfLists.map(c=>c.id));
      const choice=shelfLists.find(c=>keys.get(c.id)===sharedQueue.source);
      if (!choice) throw new Error('Actualiza la biblioteca para encontrar la playlist de la cola.');
      await loadPlaylist('',choice===favorites ? undefined : choice,false,sharedQueue);
      return;
    }
    if (!inApk) throw new Error('Revisa la conexión e inténtalo de nuevo.');
    if (!saved) {setSavedQueue(false);throw new Error('Abre la lista para volver a guardarla.');}
    const [bytes,updates]=await Promise.all([engine.index(),phone.catalog()]);
    displaySession(engine.restorePlan(engine.refreshTracks(saved,bytes,updates)));
  }

  const playing=inApk ? current?.spotify_uri ? false
    : status.playing : webPlaying;
  const webLibrary=<WebLibrary lists={shelfLists} selected={selection?.id} sidebar={wide && !panel}
    changes={hosted?item=>void showChanges(item):undefined} status={webStatus} busy={busy} refresh={()=>void refreshWeb().catch(()=>setMessage('No se pudo actualizar la biblioteca.'))} open={(item,quick)=>{
      if (!refreshed.current && item.id===selection?.id && session && !quick && (!hosted || session.queueKey && !panel)) {
        setPanel(null);setShowQueue(false);toTop();return;
      }
      void run(()=>item===favorites ? loadPlaylist('/api/spotify/saved',undefined,quick)
        : loadPlaylist('/api/spotify/playlists/'+item.id,item,quick));
    }}/>;

  function artwork(track:Track,size:number) {
    if (track.art) return <Image source={{uri:track.art}} style={{width:size,height:size}}/>;
    return <View style={{width:size,height:size,alignItems:'center',justifyContent:'center',borderRadius:6,
      backgroundColor:['#293456','#42283b','#1b3c48','#39305c'][track.id%4]}}>
      <Feather name="music" color={muted} size={size*.42}/>
    </View>;
  }

  function thumbnail(size: number, active = false) {
    if (!inApk && current) return artwork(current,size);
    if (!inApk && selection) return <PlaylistArt design={Math.max(0,shelfLists.findIndex(c=>c.id===selection.id))} size={size}/>;
    return <View style={[s.thumb, {width:size,height:size}, active && s.thumbActive]}>
      <Image source={cover} style={s.thumbImage} accessibilityIgnoresInvertColors />
    </View>;
  }

  const controls=inApk ? session : transport;
  const direction=controls?.direction;
  const energy=energyModes[direction==='calma'||direction==='energia'?direction:'seguir'];
  const languageButton=controls?.tracks[0]?.spotify_uri && playerButton(controls.language?languageName(controls.language):'Idioma',
    ()=>setShowLanguages(true),{icon:compact?undefined:'globe',disabled:busy,active:!!controls.language,
      label:controls.language?'Idioma · '+languageName(controls.language):'Idioma'});
  function changeOption(kind:'direction'|'language',data:Record<string,unknown>) {
    if (!controls) return;
    if (!controls.current_id || (inApk && kind==='language')) {
      const next=engine.apply(controls,kind,data);
      persist(next);
      void record(next,kind);
    } else void act(kind,data,false,controls);
  }
  const queuePanel = <View style={s.queuePanel}>
    <View style={s.titleRow}>
      <Text accessibilityRole="header" style={s.h2}>Cola</Text>
      <Feather name="list" size={18} color={muted} />
    </View>
    {(current || !wide) && <Text style={s.secondary}>{available} por escuchar</Text>}
    {wide && !current && !queue.length && !complete && session && <>
      <View style={s.emptyQueue}>
        <Feather name="headphones" size={28} color={accent}/>
        <Text style={s.trackTitle}>Todavía sin cola</Text>
        <Text style={[s.secondary,{textAlign:'center',lineHeight:18}]}>Elige una canción o usa + para añadirla a la cola.</Text>
      </View>
      <Text style={s.queueHeading}>Para empezar</Text>
      {session.tracks.slice(0,5).map(t=><Pressable key={t.id} accessibilityRole="button" accessibilityLabel={'Empezar con '+t.title}
        style={s.queueRow} disabled={busy} onPress={()=>void act('play',{id:t.id},true)}>
        {artwork(t,36)}
        <View style={s.flex}><Text style={s.trackTitle} numberOfLines={1}>{t.title}</Text>
          <Text style={s.secondary} numberOfLines={1}>{t.artist}</Text></View>
        <Feather name="play" size={14} color={quiet}/>
      </Pressable>)}
    </>}
    {current && <View style={s.nowCard}>
      {thumbnail(50, true)}
      <View style={s.flex}>
        <Text style={s.playingLabel}>{!inApk ? 'Selección de DQueue' : playing ? 'En reproducción' : 'Pista actual'}</Text>
        <Text style={s.trackTitle} numberOfLines={1}>{current.title}</Text>
      </View>
    </View>}
    {queue.length > 0 ? <Text style={s.queueHeading}>A continuación</Text>
      : wide && !current && !complete ? null : <Text style={s.empty}>{complete ? 'Terminaste esta pasada.' : current ? 'Última pista de la pasada.' : 'Elige una canción para ver qué sigue.'}</Text>}
    {queue.map((item, index) => <View key={item.id} style={s.queueRow}>
      <Pressable style={{flex:1,flexDirection:'row',gap:10,alignItems:'center'}}
        accessibilityRole="button" accessibilityLabel={'Escuchar ahora '+item.title}
        disabled={busy} onPress={()=>void act('play',{id:item.id},true)}>
      {wide ? artwork(item,36) : <Text style={s.index}>{String(index + 1).padStart(2,'0')}</Text>}
      <View style={s.flex}>
        <Text style={s.trackTitle} numberOfLines={1}>{item.title}</Text>
        <Text style={s.secondary} numberOfLines={1}>{session?.manual_queue.includes(item.id) ? 'Añadida por ti' : item.artist}</Text>
      </View>
      </Pressable>
      {!inApk && session?.manual_queue.includes(item.id) && button('Quitar prioridad a '+item.title,
        ()=>void act('unqueue',{id:item.id}),{icon:'x',iconOnly:true,disabled:busy})}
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
    const open=(play=false)=>void run(()=>choice===favorites ? loadPlaylist('/api/spotify/saved',undefined,play) :
      loadPlaylist('/api/spotify/playlists/'+choice.id,choice,play));
    return <View style={s.musicRow} key={choice.id}>
      <Pressable accessibilityRole="button" accessibilityLabel={choice.name} onPress={()=>open()} disabled={busy}
        style={({pressed})=>[s.openMusic,pressed && s.pressed]}>
        <PlaylistArt design={art.get(choice.id) ?? shelfLists.indexOf(choice)}/>
        <View style={s.flex}><Text style={s.musicTitle} numberOfLines={1}>{choice.name}</Text>
          <Text style={s.secondary}>{choice===favorites?'Guardadas en Spotify':'Abrir playlist'}</Text></View>
      </Pressable>
      {button('Cambios de '+choice.name,()=>void showChanges(choice),{icon:'clock',iconOnly:true})}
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
        {button('Reproducir',()=>void run(()=>loadPlaylist('/api/spotify/saved',undefined,true)),
          {label:'Reproducir favoritas',icon:'play',primary:true,disabled:busy})}
        <Pressable accessibilityRole="button" accessibilityLabel="Canciones que te gustan" disabled={busy}
          style={s.songsLink} onPress={()=>void run(()=>loadPlaylist('/api/spotify/saved'))}>
          <Text style={s.linkText}>Ver canciones</Text><Feather name="arrow-up-right" size={15} color={aqua}/>
        </Pressable>
      </View>
    </View>}
    {!online && <Text style={s.hint}>Sin conexión · Spotify necesita internet</Text>}
    {(savedQueue || sharedQueue) && panel==='phone' && button('Retomar cola',()=>void run(resumeQueue),{icon:'list',disabled:busy})}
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

  const omissionLabel=omitted.length===1?'Ver 1 entrada omitida':'Ver '+omitted.length+' entradas omitidas';
  const omittedLink=hosted && omitted.length>0 && <Pressable accessibilityRole="button" accessibilityLabel={omissionLabel}
    onPress={()=>setShowOmitted(true)} style={{alignSelf:'flex-start',flexDirection:'row',alignItems:'center',gap:5,minHeight:24}}>
    <Feather name="info" size={13} color={muted}/>
    <Text style={{color:muted,fontSize:12}}>{omissionLabel}</Text>
  </Pressable>;
  const header = <View style={s.intro}>
    {(!showQueue || wide) && session && !panel && <>
      {wide ? <View nativeID="web-cover" style={s.webHero}>
        <PlaylistArt design={Math.max(0,shelfLists.findIndex(c=>c.id===selection?.id))} size={width>1240?112:84}/>
        <View style={[s.flex,{gap:6}]}>
          <Text style={s.webKicker}>SPOTIFY</Text>
          <Text accessibilityRole="header" numberOfLines={2} style={[s.webTitle,width<1220 && {fontSize:26}]}>{session.title}</Text>
          <Text style={s.secondary}>{session.tracks.length.toLocaleString('es')} canciones{!session.queueKey && hosted?' · Cargando más…':''}</Text>
          {omittedLink}
        </View>
        {button(playing?'Pausar':'Reproducir',play,{icon:playing?'pause':'play',primary:true,disabled:busy,iconOnly:width<1250})}
      </View> : inApk ? <View style={s.phoneHeading}>
        <View style={s.flex}>
          <Text style={s.webKicker}>{selectedSpotify?'SPOTIFY':'ARCHIVOS LOCALES'} · {session.tracks.length} PISTAS</Text>
          <Text style={s.phoneTitle} numberOfLines={2} accessibilityRole="header">{session.title}</Text>
          {linked && <Text style={s.secondary}>{linked.labeled} con etiquetas · {linked.pending} por clasificar</Text>}
        </View>
        {!current && playerButton(complete?'Otra pasada':'Reproducir',play,
          {icon:complete?'repeat':'play',iconOnly:true,primary:true,disabled:busy})}
      </View> : <View style={[s.hero,compact && s.heroCompact]}>
        <View style={s.heroText}>
          <Text style={s.heroLabel}>{inApk ? 'Playlist' : 'PLAYLIST  /  SPOTIFY'}</Text>
          <Text style={[s.title,(compact || (wide && width<1200)) && s.titleCompact,wide && {maxWidth:'63%'}]} numberOfLines={3} accessibilityRole="header">
            {session?.title ?? 'Tu playlist'}
          </Text>
          <Text style={s.meta}>{linked && inApk ? `${linked.labeled} con etiquetas · ${linked.pending} por clasificar`
            : session ? `${session.tracks.length} pistas · ${coverage} con datos musicales` : ''}</Text>
          <View style={s.heroActions}>
            {button(complete ? 'Otra pasada' : playing ? 'Pausar' : 'Reproducir', play,
              {icon:playing ? 'pause':'play',primary:true,disabled:busy || !session ||
                Boolean(current && !current.audio_url && (!current.spotify_uri || !connection?.connected))})}
          </View>
        </View>
        <Image source={cover} style={[s.heroImage,compact && s.heroImageCompact,wide && {width:'48%'}]} resizeMode="cover" />
      </View>}
      {inApk && !current && languageButton}
      {!wide && omittedLink}
      {linked?.unavailable && <Text style={s.hint}>No se pudo abrir el catálogo. Tu playlist sigue disponible.</Text>}
      {inApk && linked && linked.pending>0 && button(onlyUnlabeled ? 'Ver todas las pistas' : 'Ver pendientes de clasificación',
        ()=>setOnlyUnlabeled(!onlyUnlabeled),{active:onlyUnlabeled,icon:'filter'})}
    </>}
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
        <Details title="¿Qué se envía?" text="Tu cuenta guarda los mandos de reproducción y cola que usas en DQueue y sus resultados, horas, posiciones, huellas privadas de pistas, cobertura y valoraciones. Al saltar una pista se guardan el punto del salto y la duración si el reproductor los indica. El historial de acciones no incluye títulos ni audio. El catálogo común recibe huellas y campos faltantes. Solo con propuestas activadas recibe también el ISRC y la duración. La caché cifrada de listas se comparte por cuenta hasta 24 horas. Los archivos locales se quedan en el teléfono."/>
        <Text style={s.secondary}>DQueue · v{mobile.version}</Text>
      </View>
    </>}
    {panel === 'spotify' && inApk && shelf}
    {panel ? null : wide || !showQueue ? <View style={s.sectionHeading}>
      <Text accessibilityRole="header" style={s.h2}>{wide?'Canciones':'Pistas'}</Text>
      <View style={s.search}><Feather name="search" size={17} color={muted} />
        <TextInput accessibilityLabel="Buscar pistas" value={search} onChangeText={setSearch}
          placeholder="Buscar en la playlist" placeholderTextColor={muted} style={s.searchInput} />
      </View>
    </View> : queuePanel}
  </View>;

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

  const takeControl=blocked && account && (panel || selectedSpotify) && <View style={[s.footerOptions,{alignItems:'center',paddingHorizontal:12}]}>
    <Text style={s.secondary}>Otro dispositivo controla Spotify</Text>
    {button('Tomar el control',()=>void run(async()=>{
      if (session) await attempted(session,'take_control',session.current_id ?? undefined,session.current_id,
        {},async result=>{await link.current?.claim(true);result(session,'sent');});
      else await link.current?.claim(true);
      setNotice('Ya puedes controlar Spotify desde aquí.');
    }),{icon:'smartphone',disabled:busy,primary:true})}
  </View>;


  function seek(ms:number) {
    if (!song?.spotify_uri || blocked || busy) return;
    void run(async()=>{
      if (!transport) return;
      await attempted(transport,'seek',song.id,song.id,{position_ms:Math.round(ms)},async result=>{
        await link.current?.claim();
        await tab.current?.seek(song.spotify_uri!,Math.round(ms));
        result(transport,'sent');
      });
    });
  }
  function previous() {
    if (!transport?.history.length) seek(0);
    else void act('previous',{},true,transport);
  }
  function forward() {
    if (!song) return;
    if (hasNext) void act('skip',{id:song.id},true,transport);
    else if (repeat==='all') void act('restart',{},true,transport);
  }
  function toggleTransport() {
    if (song && transport) toggleWeb(transport);
    else play();
  }
  return <SafeAreaView style={s.safe}>
    <StatusBar style="light" />
    {!inApk && <style>{`
      :root {color-scheme:dark;scrollbar-color:#31426b transparent}
      [role=button]:not([aria-disabled=true]):hover {filter:brightness(1.2);background-image:linear-gradient(#ffffff0c,#ffffff0c)}
      [role=button]:focus-visible,input:focus-visible {outline:2px solid #5ae4fa;outline-offset:-2px}
      * {scrollbar-width:thin;scrollbar-color:#2d3450 transparent}
      #web-cover {background:linear-gradient(118deg,#242748,#191934 65%,#272039)}
      #phone-scroll [role=button]:hover {border-radius:8px}
      input::placeholder {font-size:13px}
    `}</style>}
    {changes && <Modal transparent visible onRequestClose={()=>setChanges(undefined)}>
      <View style={s.shade}><View style={s.sheet}>
        <View style={s.titleRow}><Text style={s.h2}>Cambios recientes</Text>
          {button('Cerrar',()=>setChanges(undefined),{icon:'x',iconOnly:true})}</View>
        <Text style={s.trackTitle} numberOfLines={2}>{changes.list}</Text>
        {changes.pending && <Text style={s.secondary}>Falta una lectura completa. Abre la lista o actualiza la biblioteca.</Text>}
        {changes.history && <>
          <Text style={s.secondary}>{changes.history.count.toLocaleString('es')} canciones únicas · Revisión completa del {new Date(changes.history.checked).toLocaleString('es')}</Text>
          {!changes.history.events.length ? <Text style={s.secondary}>Sin cambios desde el {new Date(changes.history.since).toLocaleString('es')}.</Text> :
            <ScrollView style={{maxHeight:height*.53}}>
              {changes.history.events.map((entry,i)=><View key={i} style={s.queueRow}>
                <Feather name={entry.kind==='added'?'plus-circle':'minus-circle'} size={19} color={entry.kind==='added'?aqua:accent}/>
                <View style={s.flex}>
                  <Text style={s.trackTitle} numberOfLines={2}>{entry.name || 'Canción · '+entry.key.slice(0,8)}</Text>
                  <Text style={s.secondary}>{entry.kind==='removed'?'Baja detectada':entry.added?'Añadida':'Alta detectada'} · {new Date(entry.added ?? entry.detected).toLocaleString('es')}</Text>
                </View>
              </View>)}
            </ScrollView>}
        </>}
      </View></View>
    </Modal>}
    {showOmitted && <Modal transparent visible onRequestClose={()=>setShowOmitted(false)}>
      <View style={s.shade}><View style={s.sheet}>
        <View style={s.titleRow}><Text style={s.h2}>Entradas omitidas</Text>
          {button('Cerrar',()=>setShowOmitted(false),{icon:'x',iconOnly:true})}</View>
        <ScrollView style={{maxHeight:height*.6}}>
          {omitted.map((entry,i)=><View key={i} style={s.queueRow}>
            <View style={s.flex}><Text style={s.trackTitle}>{entry.title}</Text>
              <Text style={s.secondary}>{entry.reason}</Text></View>
            {entry.url && button('Abrir en Spotify',()=>window.open(entry.url,'_blank','noopener,noreferrer'),{icon:'external-link',iconOnly:true})}
          </View>)}
        </ScrollView>
      </View></View>
    </Modal>}
    <View style={[s.top,compact && {paddingHorizontal:12,gap:6}]}>
      {inApk && <Pressable nativeID="open-menu" accessibilityLabel="Abrir menú" accessibilityRole="button" disabled={busy}
        aria-expanded={drawer} onPress={()=>setDrawer(true)} style={({pressed})=>[s.menuButton,pressed && s.hover]}>
        <Feather name="menu" size={24} color={ink}/>
      </Pressable>}
      <Pressable accessibilityRole="button" accessibilityLabel="DQueue, inicio" onPress={home}
        disabled={busy} style={{flexDirection:'row',gap:7,alignItems:'center',minHeight:48}}>
        <Image source={require('./assets/dqueue.png')} style={s.brandMark}/>
        {(!inApk || width>=356 || panel || !session) && <Text style={[s.brand,compact && {fontSize:21}]}>DQueue</Text>}
      </Pressable>
      <View style={s.flex} />
      {!inApk && <>
        {wide && takeControl}
        {account && !compact && !blocked && <Text style={s.secondary} numberOfLines={1}>{account.name}</Text>}
        {hosted && panel && sharedQueue && button('Retomar cola',()=>void run(resumeQueue),{icon:'list',disabled:busy,iconOnly:compact})}
        {session && button(panel ? 'Volver a la playlist' : 'Biblioteca',()=>panel ? setPanel(null) : home(),
          {icon:panel?'arrow-left':'layers',iconOnly:compact,disabled:busy})}
        {connection?.connected && button('Desconectar',()=>void run(disconnectWeb),{icon:'log-out',iconOnly:compact,disabled:busy})}
      </>}
      {inApk && session && !panel && (!selectedSpotify || account) && button('Mi sesión', () => setShowSummary(true),
        {icon:'bar-chart-2', iconOnly:compact, disabled:busy})}
      {inApk && (session || panel !== 'phone') && button(panel ? 'Volver' : 'Biblioteca', () => {
        if (panel === 'phone' && session) {setPanel(null);setMessage('');setNotice('');}
        else home();
      },{icon:panel ? 'arrow-left':'layers',iconOnly:true,panel:true,disabled:busy})}
      {!wide && session && !panel && button(showQueue ? 'Ver playlist' : 'Ver cola', () => {
        setShowQueue(!showQueue); setPanel(null);
      }, {icon:showQueue ? 'layers' : 'list', iconOnly:inApk || compact})}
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
    {!wide && takeControl}
    {message ? <Text accessibilityRole="alert" style={s.error}>{message}</Text> : null}
    {notice ? <Text accessibilityLiveRegion="polite" style={s.notice}>{notice}</Text> : null}
    <View style={[s.content,inApk && {overflow:'hidden'}]}>
      {inApk && (pull>0 || refreshing) && <RefreshBubble pull={pull} loading={refreshing}/>}
      {wide && !panel && webLibrary}
      {!inApk && !loading && !connection?.connected
        ? <SignIn busy={busy} enabled={Boolean(connection?.enabled)} connect={()=>{
            if (hosted) void run(async()=>{
              const user=await mobile.connectWeb();
              if (user) {setAccount(user);setConnection({enabled:true,connected:true});}
            });
            else location.assign(new URL(API+'/api/spotify/connect',location.href).href);
          }}/> : !inApk && !loading && panel ? webLibrary : inApk && panel ? <ScrollView key={panel} nativeID="phone-scroll" style={s.flex} keyboardShouldPersistTaps="handled" contentContainerStyle={s.listCompact}>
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
            const itemLanguage=session?.language && engine.trackLanguage(item);
            const unavailable=busy;
            return <View style={[s.row,wide && {borderBottomWidth:0,minHeight:60}, active && s.rowActive]}>
              <Pressable accessibilityRole="button" accessibilityLabel={`Reproducir ${item.title}`}
                aria-current={active?'true':undefined} accessibilityState={{disabled:unavailable, selected:active}} disabled={unavailable}
                style={({pressed}) => [s.trackAction, pressed && !unavailable && s.hover]}
                onPress={() => active ? play() : void act('play', {id:item.id}, true)}>
                <View style={s.trackIndex}>{active ? <Feather name="activity" size={16} color={accent} />
                  : <Text style={s.index}>{String(item.id).padStart(2,'0')}</Text>}</View>
                {wide && artwork(item,40)}
                <View style={s.flex}>
                  <Text style={[s.trackTitle,active && s.activeText]} numberOfLines={1}>{item.title}</Text>
                  <Text style={s.secondary} numberOfLines={1}>{item.artist}
                    {session?.language && (itemLanguage?' · '+languageName(itemLanguage):' · Sin idioma registrado')}
                    {done ? ' · Ya pasó' : ''}</Text>
                {inApk && item.spotify_uri && <Text style={s.hint} numberOfLines={1}>
                    {item.link==='labeled' || item.genreContext ? engine.labelText(item) :
                      item.link==='features' ? 'Datos acústicos · Sin etiquetas' :
                      item.link==='missing' ? 'Sin ISRC · Por clasificar' :
                      item.link==='unavailable' ? 'Catálogo no disponible' : 'Sin coincidencia · Por clasificar'}
                  </Text>}
                </View>
                {wide && width>=1280 && <Text numberOfLines={1} style={{width:'32%',color:muted,fontSize:13}}>{item.album}</Text>}
                {wide && <Text style={[s.tempo,{width:48,textAlign:'right'}]}>{item.seconds?time(item.seconds):'—'}</Text>}
                {!wide && !compact && item.tempo != null && <Text style={s.tempo}>{Math.round(item.tempo)} BPM</Text>}
              </Pressable>
              {button(queued ? 'En cola' : 'Añadir', () => void act('queue', {id:item.id}),
                {icon:queued ? 'check':'plus',iconOnly:true,label:`Añadir ${item.title} a la cola`,
                  disabled:busy || done || active || queued})}
            </View>;
          }} />}
      {wide && !panel && !loading && <FlatList data={[]} renderItem={() => null} style={s.sidebar}
        ListHeaderComponent={queuePanel} />}
    </View>
    {session && (inApk ? !!song && (!panel || panel==='phone' || panel==='spotify') : !panel || !!song) && <View style={s.footer}>
      {!inApk && transport ? <WebTransport
        title={song?.title ?? (complete?'Playlist recorrida':session.title)}
        artist={song?.artist ?? (complete?'':'Elige una canción')}
        cover={song ? artwork(song,compact?36:50) : thumbnail(compact?36:50)}
        playing={tabPlaying && !!song} current={!!song} complete={complete} busy={busy} blocked={blocked}
        canNext={!!song && (hasNext || repeat==='all')} clock={clock?.uri===song?.spotify_uri ? clock : undefined}
        duration={(song?.seconds ?? 0)*1000} level={volume} repeat={repeat}
        seek={seek} play={toggleTransport} previous={previous} next={forward}
        loop={()=>{
          const mode=repeat==='off'?'all':repeat==='all'?'one':'off';
          if (transport?.current_id) void attempted(transport,'repeat',transport.current_id,transport.current_id,
            {repeat_mode:mode},async()=>{setRepeat(mode);});
          else setRepeat(mode);
        }}
        volume={level=>{
          if (!transport?.current_id) return;
          void run(async()=>{
            await attempted(transport,'volume',transport.current_id!,transport.current_id,{volume:level},async result=>{
              setVolume(level);
              try {await tab.current?.volume(level);} catch(error) {setVolume(volume);throw error;}
              result(transport,'sent');
            });
          });
        }}/> : song && transport && <>
        <style>{phoneTimeline}</style>
        <View style={s.footerMain}>
          <Pressable accessibilityRole="button" accessibilityLabel={'Ver cola de '+transport.title}
            style={s.footerText} onPress={()=>{
              if (transport.id!==session.id) persist(transport);
              setPanel(null);setShowQueue(true);toTop();
            }}>
            <Text accessibilityLiveRegion="polite" style={s.trackTitle} numberOfLines={1}>{song.title}</Text>
            <Text style={s.secondary} numberOfLines={1}>{song.artist}</Text>
          </Pressable>
          <View style={s.transport}>
            {!panel && !song.spotify_uri && playerButton('Anterior en DQueue',()=>phoneAction('previous'),
              {icon:'skip-back',iconOnly:true,disabled:controlsDisabled || !phoneTime})}
            {playerButton(song.spotify_uri ? 'Reproducir en DQueue web' : status.playing?'Pausar':'Reproducir',
              ()=>song.spotify_uri ? void run(()=>openBrowserPlayer(transport)) : play(),
              {icon:phoneTime && !phoneTime.paused?'pause':'play',iconOnly:true,primary:true,disabled:controlsDisabled})}
            {!song.spotify_uri && playerButton('Siguiente',()=>phoneAction('next'),
              {icon:'skip-forward',iconOnly:true,disabled:controlsDisabled || !hasNext || !phoneTime})}
          </View>
        </View>
        {!panel && !song.spotify_uri && <Timeline key={transport.id+'/'+song.id} clock={phoneTime}
          duration={(song.seconds ?? 0)*1000} busy={controlsDisabled} blocked={false} seek={seekPhone}/>}
      </>}
      {controls && (!inApk || (current && !panel && session.id===transport?.id)) && <View style={[s.footerOptions,
        {justifyContent:inApk && selectedSpotify?'space-between':'center'},!inApk && compact && {flexDirection:'column',flexWrap:'nowrap',alignItems:'center'}]}>
        <View style={[s.footerOptions,{justifyContent:inApk && selectedSpotify?'space-between':'center'},inApk && {flex:1}]}>
        <Pressable accessibilityRole="button" accessibilityLabel={'Dirección · '+energy.label}
          accessibilityHint={'Cambiar a '+energyModes[energy.next].label}
          disabled={busy} accessibilityState={{disabled:busy}}
          onPress={()=>changeOption('direction',{direction:energy.next})}
          style={({pressed})=>[s.button,inApk && s.playerButton,s.energyButton,
            {backgroundColor:energy.background},pressed && s.pressed,busy && s.disabled]}>
          <Feather name={energy.icon} size={20} color={energy.color} />
          <Text style={[s.buttonLabel,{color:energy.color}]}>{energy.label}</Text>
        </Pressable>
        {languageButton}
        {current && !panel && controls.id===session.id && playerButton('Similares', () => setShowGraph(true), {icon:inApk || compact?undefined:'share-2',disabled:busy})}
        {!selectedSpotify && playerButton('Valorar', () => setShowFeedback(!showFeedback),
          {active:showFeedback,icon:'message-circle',disabled:busy})}
        </View>
        {!inApk && !showSummary && <WebRatings key={controls.id+'/'+controls.pass_number}
          session={controls} compact={compact} busy={busy} open={()=>setShowSummary(true)}/>}
      </View>}
      {current && !panel && !selectedSpotify && showFeedback && <View style={s.footerOptions}>
        {playerButton('Me gusta la pista', () => rate('song','like'), {disabled:busy})}
        {playerButton('Encajó', () => rate('placement','like'), {disabled:busy || !session?.history.length})}
        {playerButton('No encajó', () => rate('placement','dislike'), {disabled:busy || !session?.history.length})}
      </View>}
    </View>}
    {controls && showLanguages && <LanguageSheet session={controls} close={()=>setShowLanguages(false)}
      choose={language=>{
        setShowLanguages(false);
        if (controls.language!==language) changeOption('language',{language});
      }}/>}
    {controls && reviewOffer===controls.id+'/'+controls.pass_number && !showSummary &&
      <View style={s.footerOptions}>
        {button('Valorar esta escucha',()=>{setReviewOffer(undefined);setShowSummary(true);})}
        {button('Ahora no',()=>setReviewOffer(undefined))}
      </View>}
    {showSummary && controls &&
      <SessionSheet key={controls.id + ':' + controls.pass_number} session={controls}
        close={() => setShowSummary(false)} saved={(next) => {
          if (next && playingQueue.current?.id===next.id && session?.id!==next.id) playingQueue.current=next;
          else if (next) persist(next);
          setReviewOffer(undefined);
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
                {current.spotify_uri && <>
                  <Text style={s.secondary}>{engine.labelText(current) || 'Pendiente de clasificación'}</Text>
                  {current.recording_id && <Text style={s.hint}>ISRC · {current.recording_id}</Text>}
                  {current.tempo!=null && <Text style={s.hint}>Tempo · {current.tempo} BPM</Text>}
                  {account && session && !!session.history.length && <View style={s.footerOptions}>
                    {panelButton('Encajó',()=>{setShowGraph(false);rate('placement','like');},{disabled:busy})}
                    {panelButton('No encajó · Cambiar',()=>void act('skip',{id:current.id,rating:'dislike'},true),
                      {disabled:busy || blocked || !(session.manual_queue.length || session.upcoming.length)})}
                  </View>}
                  {panelButton('Abrir en Spotify',()=>{
                    const url='https://open.spotify.com/track/'+current.spotify_uri!.slice(14);
                    if (inApk) location.assign(url);
                    else window.open(url,'_blank','noopener,noreferrer');
                  },{icon:'external-link'})}
                </>}
                {Boolean(current.styles?.length) && <Text style={s.secondary}>{current.styles?.slice(0, 3).join(' · ')}</Text>}
              </View>
            </View>
            {message ? <Text accessibilityRole="alert" style={s.error}>{message}</Text> : null}
            {account && current.privateKey &&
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
  energyButton:{minWidth:96,paddingHorizontal:7,gap:6},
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
  sidebar:{width:'20%',minWidth:222,maxWidth:340,flexGrow:0,backgroundColor:'#101124',borderRadius:16,margin:10,marginLeft:0},
  emptyQueue:{paddingVertical:24,paddingHorizontal:10,gap:10,alignItems:'center',justifyContent:'center'},
  webHero:{flexDirection:'row',alignItems:'center',gap:20,padding:22,borderRadius:16},
  webTitle:{color:ink,fontWeight:'800',fontSize:36,letterSpacing:-1.2},
  webKicker:{color:aqua,fontSize:11,fontWeight:'700',letterSpacing:2},
  intro:{paddingTop:inApk?16:10,paddingBottom:inApk?26:10,gap:12},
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
  playerButton:{minHeight:48,minWidth:48,paddingHorizontal:7,backgroundColor:'#29324b',borderRadius:13},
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
  footer:{backgroundColor:inApk?'#1c1b29':'#101124',borderTopWidth:1,borderColor:line,paddingHorizontal:inApk?12:16,paddingVertical:8,gap:inApk?0:8},
  phoneHeading:{flexDirection:'row',alignItems:'center',gap:10,padding:16,backgroundColor:raised,borderRadius:16},
  phoneTitle:{fontSize:25,fontWeight:'800',color:ink,marginVertical:4,letterSpacing:-.6},
  footerMain:{flexDirection:'row',alignItems:'center',gap:6},
  footerText:{flex:1,minHeight:48,justifyContent:'center',gap:3},
  transport:{flexDirection:'row',alignItems:'center'},
  progressTrack:{height:4,borderRadius:2,backgroundColor:'#454458',flex:1,overflow:'hidden'},
  progress:{height:4,backgroundColor:accent},
  footerOptions:{flexDirection:'row',flexWrap:'wrap',gap:inApk?4:6},
  error:{backgroundColor:'#4a262b',color:'#ffd7de',paddingHorizontal:20,paddingVertical:8},
  notice:{backgroundColor:'#272936',color:ink,paddingHorizontal:20,paddingVertical:6},
});

const phoneTimeline=`
.dq-time{display:flex;align-items:center;gap:10px;color:#c8d2eb;font:12px system-ui;font-variant-numeric:tabular-nums}
.dq-time input{appearance:none;flex:1;min-width:0;height:44px;touch-action:none;margin:0;
 background:linear-gradient(#ff8149,#ff8149) left center no-repeat,linear-gradient(#47516b,#47516b) left center/100% 4px no-repeat}
.dq-time input::-webkit-slider-thumb{appearance:none;background:#fff;width:15px;height:15px;border-radius:50%}
.dq-time input:active::-webkit-slider-thumb{transform:scale(1.35)}
.dq-time input:disabled{opacity:.45}
.dq-time input:focus-visible{outline:2px solid #5ae4fa}
`;
