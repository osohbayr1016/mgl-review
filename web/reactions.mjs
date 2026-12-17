import {positions} from './emoji-glyphs.mjs';
const categories=['Faces & hearts','People & body','Components','Animals & nature','Food & drink',
  'Travel & places','Activities','Objects','Symbols','Flags'];
const quick=['❤️','😠','👍','👏','🔥','😮','😢','✅'];
export const isEmojiPin=shape=>shape?.kind==='pin'&&positions.has(shape.label);
function tile(emoji){
  const i=positions.get(emoji);
  if(i==null)return;
  return {src:'/static/reaction-emoji-'+Math.floor(i/256)+'.webp',x:i%16,y:Math.floor(i/16)%16};
}
function glyph(emoji){
  const e=node('span','reaction-icon',emoji);
  const t=tile(emoji);
  if(t){
    e.style.backgroundImage='url('+t.src+')';
    e.style.backgroundPosition=t.x*100/15+'% '+t.y*100/15+'%';
    e.classList.add('illustrated');
  }
  return e;
}
function node(tag,cls,text){
  const e=document.createElement(tag);
  if(cls)e.className=cls;
  if(text!=null)e.textContent=text;
  return e;
}
function button(text,title,click){
  const b=node('button',null,text);
  b.type='button';
  b.title=title;
  b.setAttribute('aria-label',title);
  b.onclick=click;
  return b;
}

// A stamp is a regular single-point pin. Only a known library glyph selects artwork.
export function emojiPin(shape,message,spec,color,svg,zoom=1,rotation=0){
  const {x,y}=shape.points[0],t=tile(shape.label);
  const mark=svg('g',{'data-kind':'pin',class:'emoji-pin',transform:`translate(${x*spec.width} ${y*spec.height})`});
  const body=svg('g',{transform:`rotate(${-rotation}) scale(${1/zoom})`});
  const tip=svg('title');
  tip.textContent=[shape.label,message].filter(Boolean).join(' ');
  const crop=svg('svg',{x:-16,y:-16,width:32,height:32,overflow:'hidden',viewBox:[t.x,t.y,1,1].join(' ')});
  crop.append(svg('image',{href:t.src,width:16,height:16}));
  body.append(svg('circle',{r:17.5,fill:'white',stroke:color,'stroke-width':1.5}),crop);
  if(message?.trim()){
    const room=[[(1-x)*spec.width,x*spec.width],[y*spec.height,(1-y)*spec.height],
      [x*spec.width,(1-x)*spec.width],[(1-y)*spec.height,y*spec.height]][rotation/90];
    const left=room[0]*zoom<190&&room[1]>room[0];
    const available=Math.min(190,room[+left]*zoom-26);
    if(available>=48){
      const chars=Array.from(message.trim().replace(/\s+/g,' '));
      const max=Math.floor((available-16)/8);
      const text=chars.length>max?chars.slice(0,max-1).join('')+'…':chars.join('');
      const w=Math.min(available,Array.from(text).length*8+16);
      const box=svg('svg',{x:left?-20-w:20,y:-12,width:w,height:24,overflow:'hidden'});
      const label=svg('text',{x:8,y:16,'font-family':'Segoe UI, sans-serif','font-size':12,fill:'#243543'});
      label.textContent=text;
      box.append(svg('rect',{x:.5,y:.5,width:w-1,height:23,rx:7,fill:'white',stroke:'#bacbd6'}),label);
      body.append(box);
    }
  }
  mark.append(tip,body);
  return mark;
}

// A serialized SVG cannot request external sprites when used as a PDF overlay.
export async function inlineEmojiPin(mark,shape){
  const t=tile(shape.label), image=new Image();
  image.src=t.src;
  await image.decode();
  const size=image.naturalWidth/16;
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=size;
  canvas.getContext('2d').drawImage(image,t.x*size,t.y*size,size,size,0,0,size,size);
  const icon=mark.querySelector('image');
  icon.parentElement.setAttribute('viewBox','0 0 16 16');
  icon.setAttribute('href',canvas.toDataURL());
}

export function createReactions({api,name,user,notify,redraw}){
  const place=button('','Place emoji',null);
  place.className='place-emoji';
  place.dataset.tool='emoji';
  place.append(glyph('😊'),' Emoji');
  place.hidden=true;
  document.querySelector('.drawing-area').append(place);
  const dialog=node('dialog','emoji-picker');
  dialog.setAttribute('aria-labelledby','emojiTitle');
  const header=node('div','emoji-heading'),title=node('h2');
  title.id='emojiTitle';
  header.append(title,button('×','Close reactions',()=>dialog.close()));
  const people=node('div','emoji-people'),shortcuts=node('div','emoji-grid');
  const tools=node('div','emoji-tools'),search=node('input'),filter=node('select');
  search.type='search';
  search.placeholder='Search emoji';
  search.setAttribute('aria-label',search.placeholder);
  filter.setAttribute('aria-label','Emoji category');
  filter.append(new Option('All emoji',''),...categories.map((c,i)=>new Option(c,i)));
  tools.append(search,filter);
  const grid=node('div','emoji-grid emoji-results'),status=node('small','emoji-status');
  status.setAttribute('role','status');
  dialog.append(header,people,shortcuts,tools,grid,status);
  document.body.append(dialog);
  let state, target, library, loading, onPick;
  function loadLibrary(){
    return loading??=fetch('/static/emoji.json').then(r=>{
      if(!r.ok)throw Error();
      return r.json();
    }).then(rows=>{
      library=rows;
    }).catch(error=>{loading=null;throw error;});
  }
  function entries(key){
    return [...(state?.rows.get(key)?.values()??[])].filter(row=>row.emoji);
  }
  function groups(key){
    const grouped=new Map();
    for(const {emoji,actor} of entries(key)){
      if(!grouped.has(emoji))grouped.set(emoji,[]);
      grouped.get(emoji).push(actor);
    }
    return [...grouped].sort((a,b)=>b[1].length-a[1].length);
  }
  function summary(key){
    return groups(key).map(([emoji,actors])=>emoji+' '+actors.map(name).join(', ')).join('\n');
  }
  function mine(key){return state?.rows.get(key)?.get(user());}
  function fill(element,key){
    const add=button('☺＋ React','React to markup',()=>open(key));
    add.className='reaction-add';
    const chips=groups(key);
    element.replaceChildren(add);
    for(const [emoji,actors] of chips.slice(0,5)){
      const b=button(emoji+(actors.length>1?' '+actors.length:''),emoji+' · '+actors.map(name).join(', '),
        ()=>choose(key,emoji));
      b.setAttribute('aria-pressed',String(actors.includes(user())));
      b.replaceChildren(glyph(emoji),actors.length>1?' '+actors.length:'');
      b.disabled=!!state?.pending.has(key);
      element.append(b);
    }
    const rest=chips.length-5;
    if(rest>0)element.append(button('+'+rest,'Show all reactions',()=>open(key)));
  }
  function markup(key){
    const row=node('div','markup-reactions');
    row.dataset.target=key;
    fill(row,key);
    return row;
  }
  function refresh(){
    for(const row of document.querySelectorAll('.markup-reactions'))fill(row,row.dataset.target);
    if(dialog.open&&target)showPeople();
    redraw();
  }
  function merge(s,rows){
    if(state!==s)return;
    for(const row of rows){
      if(!row.target)continue;
      if(!s.rows.has(row.target))s.rows.set(row.target,new Map());
      const byActor=s.rows.get(row.target);
      if((byActor.get(row.actor)?.version??0)<row.version)byActor.set(row.actor,row);
    }
    refresh();
  }
  async function sync(){
    const s=state;
    if(!s)return;
    const rows=await api(s.url);
    merge(s,rows);
  }
  function reset(revision){
    dialog.close();
    place.hidden=!revision;
    state=null;
    if(!revision)return;
    const s=state={url:'/revisions/'+revision+'/reactions',rows:new Map(),pending:new Set()};
    sync().catch(()=>{if(state===s)notify('Could not load reactions. Open the picker to retry.');});
  }
  async function choose(key,value){
    const s=state;
    if(!s)return;
    if(!key){
      dialog.close();
      onPick?.(value);
      return;
    }
    if(s.pending.has(key))return;
    const prev=mine(key);
    const emoji=prev?.emoji===value?'':value;
    s.pending.add(key);
    if(dialog.open)dialog.close();
    try{
      const row=await api(s.url,{method:'PUT',body:{target:key,emoji,version:prev?.version??0}});
      s.pending.delete(key);
      merge(s,[row]);
    }catch(error){
      s.pending.delete(key);
      if(s!==state)return;
      notify(error.message);
      await sync().catch(()=>refresh());
    }
  }
  function showPeople(){
    people.replaceChildren();
    for(const {emoji,actor} of entries(target)){
      const row=node('span');
      row.append(glyph(emoji),' '+name(actor));
      if(actor===user())row.append(button('×','Remove my reaction',()=>choose(target,emoji)));
      people.append(row);
    }
    people.hidden=!people.childElementCount;
    for(const b of dialog.querySelectorAll('[data-emoji]')){
      b.setAttribute('aria-pressed',String(mine(target)?.emoji===b.dataset.emoji));
    }
  }
  function option(emoji,label){
    const b=button(emoji,label,()=>choose(target,emoji));
    b.replaceChildren(glyph(emoji));
    b.dataset.emoji=emoji;
    b.setAttribute('aria-pressed',String(mine(target)?.emoji===emoji));
    return b;
  }
  function showResults(){
    if(!library)return;
    const q=search.value.trim().toLowerCase().split(/\s+/);
    const matches=library.filter(([emoji,label,group,tags])=>
      (!filter.value||Number(filter.value)===group)&&q.every(word=>(emoji+' '+label+' '+tags).toLowerCase().includes(word)));
    grid.replaceChildren();
    grid.scrollTop=0;
    status.textContent=matches.length?matches.length.toLocaleString('en')+' emoji'+(target?' · Select yours again to remove it':''):'No matches';
    let index=0;
    function more(){
      for(const [emoji,label] of matches.slice(index,index+96))grid.append(option(emoji,label));
      index+=96;
    }
    more();
    grid.onscroll=()=>{if(index<matches.length&&grid.scrollHeight-grid.clientHeight-grid.scrollTop<100)more();};
  }
  search.oninput=filter.onchange=showResults;
  async function open(key,callback,heading){
    if(!state)return;
    target=key;
    onPick=callback;
    title.textContent=heading||'React to markup';
    search.value=filter.value='';
    shortcuts.replaceChildren(...quick.map(e=>option(e,e)));
    showPeople();
    status.textContent='Loading emoji…';
    dialog.showModal();
    search.focus();
    const s=state;
    if(key)sync().catch(()=>{if(s===state)notify('Could not refresh reactions');});
    try{
      await loadLibrary();
      if(dialog.open){
        shortcuts.replaceChildren(...quick.map(e=>option(e,library[positions.get(e)][1])));
        showResults();
      }
    }catch{
      loading=null;
      status.textContent='Could not load emoji. Close and reopen to retry.';
    }
  }
  function badge(mark,item,spec,zoom,rotation,svg){
    const chips=groups(item.id);
    if(!chips.length)return;
    const anchor=isEmojiPin(item.shape)?{x:0,y:0}:item.shape.points[0];
    const count=entries(item.id).length;
    const w=count>1?49:27;
    const g=svg('g',{class:'reaction-badge',transform:'translate('+anchor.x*spec.width+' '+anchor.y*spec.height+') rotate('+(-rotation)+') scale('+(1/zoom)+')',
      fill:'#243543',stroke:'none'});
    const tip=svg('title');
    tip.textContent=summary(item.id);
    const t=svg('text',{x:10+w/2,y:-12,'font-size':15,'text-anchor':'middle'});
    t.textContent=chips[0][0]+(count>1?' '+count:'');
    g.append(tip,svg('rect',{x:10,y:-30,width:w,height:24,rx:12,fill:'white',stroke:'#bccbd5','stroke-width':1}));
    const icon=tile(chips[0][0]);
    if(icon){
      const crop=svg('svg',{x:13,y:-28,width:20,height:20,overflow:'hidden',viewBox:[icon.x,icon.y,1,1].join(' ')});
      crop.append(svg('image',{href:icon.src,width:16,height:16}));
      g.append(crop);
      t.setAttribute('x',46);
      t.textContent=count>1?count:'';
    }
    g.append(t);
    mark.append(g);
  }
  return {reset,sync,markup,badge,place,pick:(callback,heading='Place emoji')=>open(null,callback,heading)};
}
