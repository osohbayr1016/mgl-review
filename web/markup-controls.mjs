import {names, tools, safeLink} from './markup-model.mjs';
import {shapeElement} from './markup-svg.mjs';

const $=id=>document.getElementById(id);
function node(tag,text,cls){
  const el=document.createElement(tag);
  if(text)el.textContent=text;
  if(cls)el.className=cls;
  return el;
}
function button(label,action){
  const item=node('button',label);
  item.type='button';item.onclick=action;
  return item;
}
const commands={
  Arrange:{group:'Group',ungroup:'Ungroup',forward:'Bring forward',backward:'Send backward',lock:'Lock',unlock:'Unlock',similar:'Select similar',delete:'Erase drafts'},
  Transform:{flipX:'Flip horizontal',flipY:'Flip vertical',mirror:'Mirror copy',rotate:'Rotate'},
  Alignment:{left:'Left',x:'Center X',right:'Right',top:'Top',y:'Center Y',bottom:'Bottom',spaceX:'Distribute X',spaceY:'Distribute Y'},
  Modify:{trim:'Trim',extend:'Extend',offset:'Offset',split:'Split',join:'Join',insert:'Add point',remove:'Remove point'},
  Boolean:{union:'Union',subtract:'Subtract',intersect:'Intersect'},
};
export const textKinds=new Set(['text','textbox','callout','cloudCallout','sticky','stamp','section','triangle','leader','bookmark','symbol']);
const hints={
  Modify:'Choose a point to edit or split. For trim or extend, select a straight line, then Shift-click the boundary.',
  Boolean:'Select closed shapes. Subtract cuts later selections from the first. The first instruction is kept.',
  Transform:'Mirror creates a reflected copy. Rotate uses degrees clockwise.',
  Alignment:'Distribute spaces the centers of three or more selections evenly.',
};
function numberField(id,label,value){
  const field=node('label',label),input=node('input');input.id=id;input.type='number';
  input.step='any';input.value=value;field.append(input);return field;
}
function sample(kind){
  const icon=document.createElementNS('http://www.w3.org/2000/svg','svg');
  icon.setAttribute('viewBox','-5 -5 58 48');icon.setAttribute('aria-hidden','true');
  const points=kind==='bezier'?[[2,30],[14,-18],[36,60],[46,4]]:
    ['arc','polygon','polyline','spline'].includes(kind)?[[3,30],[17,4],[43,27]]:
    ['pen','pencil','brush','marker','symbol'].includes(kind)?[[2,31],[19,6],[14,24],[35,5],[31,23],[47,12]]:
    kind==='text'?[[4,30]]:kind==='section'?[[12,25],[38,25]]:kind==='bookmark'?[[14,5]]:kind==='pin'?[[24,18]]:[[4,5],[44,33]];
  const shape={kind,points:points.map(([x,y])=>({x:x/48,y:y/38}))};
  if(['callout','sticky','cloudCallout','dimension','region','hyperlink','image','text'].includes(kind)){
    const use=document.createElementNS(icon.namespaceURI,'use');
    use.setAttribute('href','#i-'+({sticky:'review',cloudCallout:'cloud',dimension:'ruler',region:'pages',hyperlink:'arrow'}[kind]||kind));
    icon.setAttribute('fill','none');icon.setAttribute('stroke','currentColor');icon.setAttribute('stroke-width','1.6');
    icon.append(use);
  }else icon.append(shapeElement(shape,'currentColor','A',{width:48,height:38}));
  return icon;
}
export function createPalette(){
  const groups=$('toolGroups');
  for(const [name,kinds] of Object.entries(tools)){
    const group=node('section');group.append(node('h4',name));
    for(const [kind,label] of Object.entries(kinds)){
      const rail=document.querySelector('.tool-rail > [data-tool="'+kind+'"]');
      const item=button(label,()=>rail?.click());
      if(!rail)item.dataset.tool=kind;
      else item.dataset.shortcut=kind;
      item.setAttribute('aria-label',rail?'Use '+label:label);
      item.prepend(sample(kind));
      const key=rail?.getAttribute('aria-keyshortcuts')??({line:'L',rect:'R',ellipse:'E',pin:'P'})[kind];
      if(key){
        if(!rail)item.setAttribute('aria-keyshortcuts',key);
        item.append(node('kbd',key));
      }
      group.append(item);
    }
    groups.append(group);
  }
  const modify=node('section');
  modify.append(node('h4','Modification'));
  for(const [id,label] of Object.entries({...commands.Modify,mirror:'Mirror'})){
    if(['insert','remove'].includes(id))continue;
    const item=button(label,()=>{
      $('objectActions').dispatchEvent(new CustomEvent('choose-command',{detail:id}));
    });
    item.dataset.modify=id;
    item.setAttribute('aria-label',label);
    modify.append(item);
  }
  groups.append(modify);
  const close=button('×',()=>{});
  close.setAttribute('aria-label','Close markup tools');
  const row=node('div',null,'tool-search');
  $('toolCatalog').prepend(row);
  row.append($('findTool'),close);
  $('findTool').oninput=()=>{
    const query=$('findTool').value.trim().toLowerCase();
    for(const group of groups.children){
      for(const item of group.querySelectorAll('button')){
        item.hidden=!(group.firstChild.textContent+' '+item.getAttribute('aria-label')).toLowerCase().includes(query);
      }
      group.hidden=!group.querySelector('button:not([hidden])');
    }
  };
  const disclosure=$('moreTools').parentElement;
  const position=()=>{
    if(!disclosure.open)return;
    const popup=disclosure.querySelector('.shape-popup'),r=disclosure.getBoundingClientRect();
    popup.style.left=Math.max(8,Math.min(r.right+10,innerWidth-popup.offsetWidth-8))+'px';
    popup.style.top=Math.max(8,Math.min(r.top,innerHeight-popup.offsetHeight-8))+'px';
  };
  disclosure.addEventListener('toggle',()=>{
    if(!disclosure.open)return;
    $('findTool').value='';$('findTool').oninput();
    disclosure.querySelector('.shape-popup').scrollTop=0;
    position();
  });
  window.addEventListener('resize',position);
}
export function navigationControl(shape,go){
  if(shape.kind==='hyperlink'&&safeLink(shape.url)){
    const link=node('a','Open '+new URL(shape.url).hostname);
    link.href=shape.url;link.title=shape.url;link.target='_blank';link.rel='noopener noreferrer';return link;
  }
  if(shape.kind==='region')return button('Go to sheet '+shape.sheet,()=>go(shape.sheet));
}
export function setupCommands(run){
  const actions=$('objectActions');
  const hint=node('small','Edits apply to the selection. Save or assign one draft at a time using the picker.');
  hint.id='multiNotice';
  actions.append(hint);
  actions.append(node('small','Shift-click or drag a window to select. Alt-drag to copy. Drag a handle to edit.'));
  for(const [title,options] of Object.entries(commands)){
    const group=node('details'),grid=node('div',null,'command-grid');
    group.append(node('summary',title));
    if(hints[title])group.append(node('small',hints[title]));
    if(title==='Transform')group.append(numberField('turnDegrees','Angle (°)',90));
    if(title==='Modify')group.append(numberField('offsetPoints','Offset (PDF pt)',10));
    for(const [id,label] of Object.entries(options)){
      const item=button(label,()=>run(id,id==='rotate'?$('turnDegrees').valueAsNumber:id==='offset'?$('offsetPoints').valueAsNumber:undefined));
      item.dataset.command=id;grid.append(item);
    }
    group.append(grid);actions.append(group);
  }
  const group=node('details'),types=node('select');
  types.setAttribute('aria-label','Convert to');
  for(const kind of ['line','arrow','polyline','polygon','spline','pen','pencil','marker','brush','rect','ellipse','cloud','triangle','highlight','textbox','stamp','text','pin','sticky','leader','centerline','dimension','section','underline','strike','squiggly','symbol']){
    types.add(new Option(names[kind],kind));
  }
  const apply=button('Convert',()=>run('convert',types.value));
  apply.dataset.command='convert';
  group.append(node('summary','Convert type'),types,apply);actions.append(group);
  const repeat=button('Repeat last command · G',()=>run('repeat'));
  repeat.dataset.command='repeat';actions.append(repeat);
  const reuse=button('Reuse symbol',()=>run('reuse'));
  reuse.id='reuseSymbol';actions.append(reuse);
}
export function showProperties(item,count,selecting,manifest,saving,go){
  const shape=item.shape,kind=shape.kind,locked=!!shape.locked;
  $('objectCount').textContent=(count>1?count+' selected':names[kind]||'Draft')+(locked?' · Locked':'');
  $('cloudHelp').hidden=count!==1||!['cloud','cloudCallout'].includes(kind);
  $('objectActions').hidden=!selecting;
  $('multiNotice').hidden=count<2;
  $('editObjects').textContent=selecting?'Done':'Select & edit';
  $('reuseSymbol').hidden=kind!=='symbol';
  $('labelField').hidden=!textKinds.has(kind);
  $('urlField').hidden=kind!=='hyperlink';
  $('regionField').hidden=kind!=='region';
  $('drawingLabel').value=shape.label||'';
  $('linkAddress').value=shape.url||'';
  $('linkAddress').required=kind==='hyperlink';
  if(kind==='region'){
    $('linkSheet').replaceChildren(...manifest.pages.map(p=>new Option('Sheet '+p.page,p.page)));
    $('linkSheet').value=shape.sheet;
  }
  for(const id of ['drawingLabel','linkAddress','linkSheet'])$(id).disabled=saving||locked;
  for(const control of $('objectActions').querySelectorAll('button'))control.disabled=saving||
    (locked&&!['unlock','similar'].includes(control.dataset.command));
  const link=navigationControl(shape,go);
  $('draftLink').replaceChildren(...(link?[link]:[]));
}
