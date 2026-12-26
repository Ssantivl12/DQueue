import {useState} from 'react';
import {ActivityIndicator, FlatList, Image, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View} from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import {PlaylistArt} from './playlistArt';

const ink='#f8f8ff', muted='#b4bfd7', aqua='#5ae4fa', accent='#ff8149';
type Choice={id:string;name:string};

export function SignIn({enabled,connect,busy}:{enabled:boolean;connect:()=>void;busy:boolean}) {
  const {width,height}=useWindowDimensions();
  const stacked=width<760;
  const size=stacked ? Math.min(width*.63,300) : Math.min(width*.4,Math.max(310,height*.64),540);
  const fontSize=stacked ? Math.min(width*.124,64) : Math.min(width*.066,92);
  return <ScrollView contentContainerStyle={s.center}>
    <View style={[s.splash,stacked && s.stacked]}>
      <View style={[s.copy,!stacked && {flex:1}]}>
        <Text style={s.eyebrow}>DQUEUE  /  WEB</Text>
        <Text accessibilityRole="header" style={[s.headline,{fontSize,lineHeight:fontSize*1.03}]}>
          Tu música,{'\n'}<Text style={{color:accent}}>a tu ritmo.</Text>
        </Text>
        <Text style={s.lead}>Elige una canción de Spotify. DQueue ordena las siguientes según lo que quieras escuchar.</Text>
        {enabled ? <Pressable accessibilityRole="button" accessibilityLabel="Conectar Spotify" disabled={busy} onPress={connect}
          style={({pressed})=>[s.connect,pressed && {opacity:.8}]}>
          <Feather name="headphones" size={21} color="#071018"/>
          <Text style={s.connectText}>{busy?'Conectando…':'Conectar Spotify'}</Text>
          <Feather name="arrow-up-right" size={19} color="#071018"/>
        </Pressable> : <Pressable accessibilityRole="button" onPress={()=>location.reload()} style={s.retry}>
          <Text style={s.label}>Reintentar conexión</Text>
        </Pressable>}
        <Text style={s.note}>{enabled ? 'Con Spotify Premium, escuchas directamente en esta pestaña.' :
          'Spotify no está configurado. Comprueba la conexión y vuelve a iniciar DQueue.'}</Text>
      </View>
      <View style={{width:size,height:size,justifyContent:'center',alignItems:'center'}}>
        <Image source={require('./assets/contours.webp')} style={{width:size,height:size,borderRadius:size/2}}/>
        <View style={[s.hub,{width:size*.235,height:size*.235,borderRadius:size}]}>
          <View style={{backgroundColor:accent,width:size*.06,height:size*.06,borderRadius:size}}/>
        </View>
      </View>
    </View>
  </ScrollView>;
}

export function WebLibrary({lists,selected,open,refresh,busy,sidebar,status,changes}:{
  lists:Choice[];selected?:string;open:(choice:Choice,quick:boolean)=>void;
  changes?:(choice:Choice)=>void;refresh:()=>void;busy:boolean;sidebar:boolean;status?:string;
}) {
  const [filter,setFilter]=useState('');
  const {width}=useWindowDimensions();
  const columns=sidebar || width<720 ? 1 : width<1100 ? 2 : 3;
  const query=filter.trim().toLocaleLowerCase();
  const rows=lists.filter(item=>item.name.toLocaleLowerCase().includes(query));
  return <View style={sidebar?s.sidebar:s.library}>
    <View style={s.heading}>
      <Text accessibilityRole="header" style={[s.headingText,sidebar && {fontSize:20}]}>Tu biblioteca</Text>
      {busy ? <ActivityIndicator color={aqua}/> :
        <Pressable accessibilityRole="button" accessibilityLabel="Actualizar biblioteca" onPress={refresh} style={s.icon}>
          <Feather name="refresh-cw" color={muted} size={18}/>
        </Pressable>}
    </View>
    {!!status && <Text style={s.note} numberOfLines={2}>{status}</Text>}
    <View style={s.search}>
      <Feather name="search" color={muted} size={17}/>
      <TextInput accessibilityLabel="Buscar una playlist" placeholder="Buscar una playlist" placeholderTextColor={muted}
        value={filter} onChangeText={setFilter} style={s.input}/>
    </View>
    <FlatList key={columns} numColumns={columns} data={rows} keyExtractor={item=>item.id}
      columnWrapperStyle={columns>1 ? {gap:14} : undefined}
      ListEmptyComponent={<Text style={s.note}>No hay playlists con ese nombre.</Text>}
      renderItem={({item})=><View style={[s.row,sidebar && s.small,item.id===selected && s.selected]}>
        <Pressable accessibilityRole="button" accessibilityLabel={item.name} disabled={busy}
          style={s.open} onPress={()=>open(item,false)}>
          <PlaylistArt design={lists.indexOf(item)} size={sidebar?38:72}/>
          <View style={{flex:1}}>
            <Text style={[s.label,sidebar && {fontSize:14,fontWeight:'500'}]} numberOfLines={sidebar?1:2}>{item.name}</Text>
            {!sidebar && <Text style={s.note}>{item.id==='saved'?'Guardadas en Spotify':'Playlist'}</Text>}
          </View>
        </Pressable>
        {changes && <Pressable accessibilityRole="button" accessibilityLabel={'Cambios de '+item.name}
          onPress={()=>changes(item)} style={s.icon}>
          <Feather name="clock" size={17} color={muted}/>
        </Pressable>}
        {!sidebar && <Pressable accessibilityRole="button" accessibilityLabel={'Escuchar '+item.name}
          disabled={busy} style={s.play} onPress={()=>open(item,true)}>
          <Feather name="play" color={accent} size={19}/>
        </Pressable>}
      </View>}/>
  </View>;
}

const s=StyleSheet.create({
  center:{flexGrow:1,justifyContent:'center',alignItems:'center',paddingVertical:32,paddingHorizontal:'6%'},
  splash:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',width:'100%',maxWidth:1180,gap:28},
  stacked:{flexDirection:'column-reverse',gap:32},
  copy:{alignItems:'flex-start',maxWidth:550},
  eyebrow:{color:aqua,fontSize:12,fontWeight:'800',letterSpacing:2.4,marginBottom:20},
  headline:{color:ink,fontWeight:'900',letterSpacing:-2.5},
  lead:{color:muted,fontSize:18,lineHeight:28,maxWidth:430,marginTop:22,marginBottom:30},
  connect:{backgroundColor:'#1ed760',paddingHorizontal:24,borderRadius:32,minHeight:56,alignItems:'center',flexDirection:'row',gap:12,marginBottom:10},
  connectText:{color:'#071018',fontSize:16,fontWeight:'800'},
  retry:{backgroundColor:'#20325b',padding:16,borderRadius:16},
  note:{color:muted,fontSize:13,lineHeight:19,marginTop:5},
  hub:{position:'absolute',alignItems:'center',justifyContent:'center',backgroundColor:'#090918',borderWidth:2,borderColor:'#fa9c6c'},
  library:{flex:1,alignSelf:'stretch',maxWidth:1270,marginHorizontal:'auto',paddingHorizontal:'5%',paddingTop:32,gap:18},
  sidebar:{width:'19%',minWidth:216,maxWidth:296,paddingHorizontal:14,paddingTop:12,backgroundColor:'#101124',borderRadius:16,margin:10,marginRight:0,gap:12},
  heading:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',minHeight:44},
  headingText:{fontSize:32,letterSpacing:-.7,color:ink,fontWeight:'800'},
  search:{flexDirection:'row',alignItems:'center',gap:10,backgroundColor:'#17223e',borderRadius:12,paddingHorizontal:14},
  input:{flex:1,minWidth:0,color:ink,minHeight:40,fontSize:13},
  row:{flex:1,minWidth:0,flexDirection:'row',alignItems:'center',paddingHorizontal:12,paddingVertical:12,marginBottom:14,borderRadius:16,backgroundColor:'#131c36',gap:8},
  small:{padding:6,paddingVertical:6,paddingHorizontal:6,backgroundColor:'transparent',marginBottom:5,borderRadius:10},
  selected:{backgroundColor:'#282942'},
  open:{flex:1,minWidth:0,flexDirection:'row',alignItems:'center',gap:12},
  label:{color:ink,fontSize:15,fontWeight:'700'},
  icon:{width:40,height:40,alignItems:'center',justifyContent:'center'},
  play:{width:42,height:42,alignItems:'center',justifyContent:'center',borderRadius:24,backgroundColor:'#233050'},
});
