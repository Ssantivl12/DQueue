import {memo,useLayoutEffect,useRef,useState} from 'react';
import {Modal, Pressable, ScrollView, StyleSheet, Text, View} from 'react-native';
import Feather from '@expo/vector-icons/Feather';

import {colors,shapes,drawPaper} from './paperArt';
const designs=shapes.flatMap((_,offset)=>colors.map((_,color)=>({color,shape:(color+offset)%shapes.length})));
const ink='#0a1027', light='#f8f8ff', aqua='#5ae4fa';

const Paper=memo(function Paper({color,shape,size}:{color:number;shape:number;size:number}) {
  const ref=useRef<HTMLCanvasElement>(null);
  useLayoutEffect(()=>{if (ref.current) drawPaper(ref.current,color,shape);},[color,shape]);
  return <canvas aria-hidden="true" ref={ref} style={{width:size,height:size,borderRadius:size*.2,display:'block'}}/>;
});

export function PlaylistArt({design,size=48}:{design:number;size?:number}) {
  const {color,shape}=designs[design%designs.length];
  const edition=Math.floor(design/designs.length);
  return <View aria-hidden style={[s.art,{width:size,height:size,borderRadius:size*.2,backgroundColor:colors[color][1]}]}>
    <Paper color={color} shape={shape} size={size}/>
    {edition>0 && <Text style={s.number}>{edition+1}</Text>}
  </View>;
}

export function ArtEditor({name,original,taken,save,close}:{
  name:string;original:number;taken:Set<number>;save:(design:number)=>Promise<void>;close:()=>void;
}) {
  const [design,setDesign]=useState(original);
  const [error,setError]=useState('');
  const [saving,setSaving]=useState(false);
  const {color,shape}=designs[design%designs.length];
  function choose(c:number,f:number) {
    let index=designs.findIndex(d=>d.color===c && d.shape===f);
    if (original%designs.length===index) index=original;
    else if (taken.size>=designs.length) {
      while (taken.has(index)) index+=designs.length;
    }
    setDesign(index);
    setError('');
  }
  const occupied=design!==original && taken.has(design);
  async function submit() {
    setSaving(true);
    try {await save(design);close();}
    catch {setError('No se pudo guardar. Elige otro diseño o inténtalo de nuevo.');setSaving(false);}
  }
  return <Modal transparent onRequestClose={close}>
    <View style={s.shade}>
      <Pressable accessible={false} tabIndex={-1} style={StyleSheet.absoluteFill} onPress={close}/>
      <View style={s.sheet} accessibilityViewIsModal>
        <View style={s.row}>
          <Text accessibilityRole="header" style={s.title}>Personalizar</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Cerrar" style={s.option} onPress={close}>
            <Feather name="x" size={22} color={light}/>
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">
          <View style={s.row}>
            <PlaylistArt design={design} size={92}/>
            <Text numberOfLines={2} style={s.name}>{name}</Text>
          </View>
          <Text style={s.caption}>Paleta · {colors[color][0]}</Text>
          <View style={s.grid}>{colors.map(([label,...tones],i)=>
            <Pressable key={label} accessibilityRole="button" accessibilityLabel={'Color '+label}
              aria-pressed={i===color} style={[s.option,i===color && s.chosen]} onPress={()=>choose(i,shape)}>
              <View style={s.swatch}>{tones.map(tone=><View key={tone} style={{flex:1,backgroundColor:tone}}/>)}</View>
              {i===color && <View style={s.tick}><Feather name="check" size={12} color={ink}/></View>}
            </Pressable>)}</View>
          <Text style={s.caption}>Recorte · {shapes[shape]}</Text>
          <View style={s.grid}>{shapes.map((label,i)=>
            <Pressable key={label} accessibilityRole="button" accessibilityLabel={'Figura '+label}
              aria-pressed={i===shape} style={s.option} onPress={()=>choose(color,i)}>
              <Paper color={color} shape={i} size={40}/>
              {i===shape && <View style={s.tick}><Feather name="check" size={12} color={ink}/></View>}
            </Pressable>)}</View>
          <Text accessibilityLiveRegion="polite" style={s.hint}>{error || (occupied?
            'Otra playlist usa esta combinación. Cambia el color o la figura.':'Solo en esta cuenta y en este teléfono.')}</Text>
        </ScrollView>
        <Pressable accessibilityRole="button" accessibilityLabel="Guardar diseño" onPress={submit}
          disabled={saving || occupied} style={({pressed})=>[s.save,(pressed || saving || occupied) && s.dim]}>
          <Text style={s.label}>{saving?'Guardando…':'Guardar diseño'}</Text>
        </Pressable>
      </View>
    </View>
  </Modal>;
}

const s=StyleSheet.create({
  art:{overflow:'hidden',alignItems:'center',justifyContent:'center'},
  tick:{position:'absolute',right:1,bottom:1,width:17,height:17,backgroundColor:aqua,borderRadius:9,
    alignItems:'center',justifyContent:'center'},
  number:{position:'absolute',right:2,bottom:2,backgroundColor:ink,color:light,paddingHorizontal:4,fontSize:10,borderRadius:5},
  shade:{flex:1,backgroundColor:'rgba(2,3,14,.75)',justifyContent:'flex-end',alignItems:'center'},
  sheet:{maxWidth:420,width:'100%',maxHeight:'94%',backgroundColor:'#11182e',paddingHorizontal:16,paddingTop:8,
    paddingBottom:18,borderTopLeftRadius:24,borderTopRightRadius:24,gap:10},
  body:{gap:12,paddingBottom:6},
  row:{flexDirection:'row',alignItems:'center',gap:14},
  title:{color:light,fontSize:22,fontWeight:'700',flex:1},
  name:{color:light,fontSize:18,fontWeight:'700',flex:1},
  caption:{color:light,fontSize:15,fontWeight:'600',marginTop:4},
  grid:{width:'100%',maxWidth:328,alignSelf:'center',flexDirection:'row',flexWrap:'wrap',justifyContent:'space-between'},
  option:{width:48,height:48,borderRadius:16,alignItems:'center',justifyContent:'center'},
  swatch:{width:36,height:30,borderRadius:10,overflow:'hidden',flexDirection:'row'},
  chosen:{backgroundColor:'#164465'},
  hint:{fontSize:13,lineHeight:19,color:'#c5cde2'},
  save:{backgroundColor:'#ff8149',minHeight:48,borderRadius:14,justifyContent:'center',alignItems:'center'},
  label:{color:ink,fontSize:15,fontWeight:'700'},
  dim:{opacity:.55},
});
