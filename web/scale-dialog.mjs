import {mm,pointMM,ratios,lengthMM,scaleFields,scaleLabel,parseSheets,viewport,withViewport,forSegment} from './page-scale.mjs';
import {pageDistance} from './geometry.mjs';

const $=id=>document.getElementById(id);
function units(select){
  for(const unit of Object.keys(mm))select.add(new Option(unit,unit));
}

// Keep the actual PDF length through calibration and edits to a saved scale.
// The rounded value in the readout must never become the next calibration.
function equation(container,suffix){
  const row=document.createElement('div');
  row.className='scale-equation';
  function quantity(title,id){
    const label=document.createElement('label'),pair=document.createElement('span');
    const value=document.createElement('input'),unit=document.createElement('select');
    value.id=id+suffix;
    value.maxLength=40;
    value.inputMode='decimal';
    unit.id=value.id+'Unit';
    units(unit);
    value.setAttribute('aria-label',title);
    unit.setAttribute('aria-label',title+' unit');
    pair.className='scale-quantity';
    pair.append(value,unit);
    label.append(title,pair);
    row.append(label);
    return {value,unit};
  }
  const paper=quantity(suffix?'On PDF · Y':'On PDF','scalePaper');
  const equals=document.createElement('span');
  equals.textContent='=';
  row.append(equals);
  const real=quantity(suffix?'Actual length · Y':'Actual length','scaleLength');
  container.append(row);
  let measured,original;
  row.addEventListener('input',()=>{original=undefined;});
  return {
    factor(){
      if(original!==undefined)return original;
      const p=measured??lengthMM(paper.value.value,paper.unit.value);
      return pointMM*(lengthMM(real.value.value,real.unit.value)/p);
    },
    fill(factor){
      original=factor;
      measured=undefined;
      paper.value.readOnly=paper.unit.disabled=false;
      paper.unit.value=real.unit.value='mm';
      paper.value.value='1';
      real.value.value=String(Number((factor/pointMM).toPrecision(9)));
    },
    calibrate(paperMM,unit,knownMM){
      original=undefined;
      measured=paperMM;
      paper.unit.value='mm';
      paper.value.value=String(Number(paperMM.toPrecision(8)));
      paper.value.readOnly=paper.unit.disabled=true;
      real.unit.value=knownMM?'mm':unit;
      real.value.value=knownMM??'';
      real.value.select();
    }
  };
}

export function createScaleDialog({begin,applied,notify}){
  const dialog=$('scaleDialog'),form=$('scaleForm'),preset=$('scalePreset'),scope=$('scalePages');
  const x=equation($('scaleCustomRow'),''),y=equation($('scaleYRow'),'Y');
  const separate=$('scaleSeparate'),unit=$('scaleUnit'),precision=$('scalePrecision');
  units(unit);
  for(let i=0;i<=6;i++)precision.add(new Option((10**-i).toFixed(i),i));
  let store,page,pages,after,current,rect,custom,options,wasArea;
  const areaIndex=()=>scope.value.startsWith('area-')?Number(scope.value.slice(5)):-1;
  const areaMode=()=>scope.value==='new'||areaIndex()!==-1;
  const selected=()=>options[Number(preset.value)];
  const sheetNumbers=()=>scope.value==='all'?pages.map(p=>p.page):
    scope.value==='range'?parseSheets($('scaleRange').value,pages):[page.page];
  function fields(){
    return scaleFields({scale:custom?x.factor():selected().scale,scaleY:separate.checked?y.factor():undefined,
      unit:unit.value,precision:Number(precision.value)});
  }
  function presets(){
    options=[];
    preset.replaceChildren();
    const group=(label,items)=>{
      if(!items.length)return;
      const g=document.createElement('optgroup');
      g.label=label;
      for(const [name,s] of items)g.append(new Option(name,options.push(s)-1));
      preset.append(g);
    };
    group('My presets',store.presets.map(s=>[scaleLabel(s)+' · '+s.unit+' · '+(10**-s.precision).toFixed(s.precision),s]));
    group('Metric',ratios.map(r=>['1:'+r,scaleFields(r*pointMM)]));
    group('Architectural',['1/16','1/8','1/4','3/8','1/2','3/4','1','1 1/2','3'].map(n=>
      [n+' in = 1 ft',scaleFields({scale:pointMM*mm.ft/lengthMM(n,'in'),unit:'ft',precision:2})]));
  }
  function update(){
    $('scaleError').textContent='';
    $('scaleUseCustom').setAttribute('aria-pressed',String(custom));
    $('scaleUsePreset').setAttribute('aria-pressed',String(!custom));
    $('scalePresetRow').hidden=custom;
    $('scaleCustomRow').hidden=!custom;
    $('scaleForget').hidden=Number(preset.value)>=store.presets.length;
    $('scaleVertical').hidden=!separate.checked;
    $('scaleRangeRow').hidden=scope.value!=='range';
    $('scaleArea').hidden=!areaMode();
    $('scaleDrawArea').textContent=rect?'Redraw rectangle':'Draw rectangle';
    $('scaleClear').hidden=!current||scope.value!=='current'&&areaIndex()===-1;
    $('scaleClear').textContent=areaIndex()>=0?'Remove viewport':'Clear scale';
    $('scaleHelp').textContent=separate.checked?'X and Y follow the original PDF axes. Calibrate along each axis.':
      custom?($('scalePaper').readOnly?'Check the actual length and unit against the drawing before applying.':
      'Use lengths such as 10 mm = 1 m or 1/4 in = 1 ft.'):'If the PDF was resized, measure a labelled line and calibrate from it.';
    try{
      const s=fields();
      $('scalePreview').textContent=scaleLabel(s);
      $('scaleSave').disabled=store.presets.some(p=>JSON.stringify(s)===JSON.stringify(p));
    }catch{
      $('scalePreview').textContent='Enter both lengths';
      $('scaleSave').disabled=true;
    }
  }
  function load(s,select=true){
    unit.value=s.unit;
    precision.value=s.precision;
    separate.checked=s.scaleY!==undefined;
    if(select){
      const index=options.findIndex(p=>p.scale===s.scale&&p.scaleY===s.scaleY&&p.unit===s.unit&&p.precision===s.precision);
      custom=index<0;
      preset.value=String(index<0?options.findIndex(p=>p.scale===100*pointMM):index);
    }
    x.fill(s.scale);
    y.fill(s.scaleY??s.scale);
    update();
  }
  function target(){
    const area=current?.areas?.[areaIndex()];
    rect=area?[{x:area.left,y:area.top},{x:area.right,y:area.bottom}]:null;
    $('scaleAreaName').value=area?.name??'Detail '+((current?.areas?.length??0)+1);
    if(areaMode()||wasArea)load(area??current);
    wasArea=areaMode();
    update();
  }
  function open(data,spec,list,resume,reference){
    store=data;page=spec;pages=list;after=resume;
    current=store.get(page.page);
    const paper=n=>Number((n*pointMM*(page.user_unit??1)).toFixed(1));
    $('scaleContext').textContent='Sheet '+page.page+(current?' · '+scaleLabel(current):'')+
      ' · PDF '+paper(page.width)+' × '+paper(page.height)+' mm';
    scope.replaceChildren(new Option('Current sheet ('+page.page+')','current'));
    if(pages.length>1){
      scope.add(new Option('All sheets ('+pages.length+')','all'));
      scope.add(new Option('Custom range','range'));
    }
    if(current){
      current.areas?.forEach((a,i)=>scope.add(new Option('Viewport · '+a.name+' · '+scaleLabel(a),'area-'+i)));
      scope.add(new Option('+ New viewport on this sheet','new'));
    }
    $('scaleRange').value='';
    wasArea=false;
    presets();
    load(current??scaleFields(100*pointMM));
    if(reference){
      const region=forSegment(current,reference.a,reference.b);
      if(region!==current)scope.value='area-'+current.areas.indexOf(region);
    }
    target();
    if(reference){
      const vertical=separate.checked&&reference.a.x===reference.b.x;
      finishPick(vertical?'calibrateY':'calibrate',reference.a,reference.b,reference.mm);
      return;
    }
    dialog.showModal();
    (custom?$('scalePaper'):preset).focus();
  }
  const pick=mode=>{dialog.close();begin(mode);};
  function finishPick(mode,a,b,knownMM){
    dialog.showModal();
    try{
      if(mode==='area'){
        const r=viewport(a,b,'Detail',current);
        withViewport(current,r,areaIndex());
        rect=[a,b];
        $('scaleAreaName').select();
      }else{
        let length=pageDistance(a,b,page.width,page.height);
        if(separate.checked){
          length=mode==='calibrateY'?Math.abs(b.y-a.y)*page.height:Math.abs(b.x-a.x)*page.width;
          if(!length)throw Error('Select a length along the correct PDF axis.');
        }
        if(mode==='calibrate')custom=true;
        update();
        (mode==='calibrateY'?y:x).calibrate(length*pointMM*(page.user_unit??1),unit.value,knownMM);
      }
      update();
    }catch(error){$('scaleError').textContent=error.message;}
  }
  scope.onchange=target;
  preset.onchange=()=>load(selected(),false);
  $('scaleUsePreset').onclick=()=>{custom=false;load(selected(),false);};
  $('scaleUseCustom').onclick=()=>{
    if(custom&&$('scalePaper').readOnly)x.fill(selected().scale);
    custom=true;update();$('scalePaper').focus();
  };
  $('scalePick').onclick=()=>pick('calibrate');
  $('scalePickY').onclick=()=>pick('calibrateY');
  $('scaleDrawArea').onclick=()=>pick('area');
  form.oninput=update;
  for(const id of ['scaleLengthUnit','scaleLengthYUnit'])$(id).onchange=()=>{unit.value=$(id).value;update();};
  function persistPresets(){
    const saved=store.savePresets();
    presets();
    custom=false;preset.value='0';load(selected(),false);
    if(!saved)$('scaleError').textContent='Browser storage unavailable. Preset changes last until reload.';
  }
  $('scaleSave').onclick=()=>{
    if(store.presets.length>=40){$('scaleError').textContent='Remove a preset to save another.';return;}
    store.presets.unshift(fields());
    persistPresets();
  };
  $('scaleForget').onclick=()=>{
    store.presets.splice(Number(preset.value),1);
    persistPresets();
  };
  function apply(numbers,settings){
    const saved=store.save(numbers,settings);
    dialog.close();
    applied(settings&&numbers.includes(page.page)?after:null);
    if(!saved)notify('Browser storage unavailable. Scale changes last until reload.');
    else if(!after)notify(settings?'Scale applied to '+numbers.length+' sheet'+(numbers.length===1?'':'s'):'Scale cleared.');
  }
  $('scaleClear').onclick=()=>{
    const index=areaIndex();
    if(index>=0)apply([page.page],{...current,areas:current.areas.filter((_,i)=>i!==index)});
    else if(!current.areas?.length||confirm('Clear the sheet scale and all its viewports?'))apply([page.page],null);
  };
  form.onsubmit=event=>{
    event.preventDefault();
    try{
      const numbers=sheetNumbers(),s=fields();
      if(after&&!numbers.includes(page.page))throw Error('Include the current sheet to start measuring.');
      if(areaMode()){
        if(!rect)throw Error('Draw the viewport rectangle first.');
        const r=viewport(...rect,$('scaleAreaName').value,s);
        apply(numbers,withViewport(current,r,areaIndex()));
      }else apply(numbers,s);
    }catch(error){$('scaleError').textContent=error.message;}
  };
  return {open,finishPick};
}
