import {titleKey} from './revit-title.mjs';
import {bridgeError,offlineReason,probeRevit,revitErrors as errors,revitPorts as ports,
  sendToRevit,showBridgeGuide,year} from './revit-bridge.mjs';

// Model data lives only in the current viewer. No PDF content is sent to Revit.
const uid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}-(?:[0-9a-f]{8}|[0-9a-f]{16})$/i;
export function locateCommand(model,sheet,point,page) {
  const aspect = Math.round(page.width/page.height*100000);
  if (!/^[a-f0-9]{64}$/.test(model) || !uid.test(sheet) || !Number.isInteger(aspect) ||
      aspect < 1 || aspect > 99999999 || ![point.x,point.y].every(n=>Number.isFinite(n)&&n>=0&&n<=1))
    throw Error('Invalid sheet or position.');
  return ['locate',model,sheet,Math.round(point.x*1e6),Math.round(point.y*1e6),aspect].join('|');
}

export function readSheets(port,reply) {
  const [header,...rows] = reply.split('\n');
  if (!/^sheets\|[a-f0-9]{64}$/.test(header)) return [];
  const model = header.slice(7);
  return rows.slice(0,5000).map(row=>{
    const [id,number,name,active] = row.split('|');
    return {port,model,id:id.toLowerCase(),number,name,active:active==='1'};
  }).filter(sheet=>uid.test(sheet.id)&&sheet.name!=null);
}

const normalized = value => typeof value==='string' ?
  value.normalize('NFKC').toUpperCase().trim().replace(/[‐‑‒–—−]/g,'-').replace(/\s+/g,' ') : '';
// Match A-101, A.101 and A101, keeping leading zeros, sub-numbers and suffixes.
const code = value => normalized(value).replaceAll(' ','').replace(/^(\p{L}+)[.-](?=\d)/u,'$1');

export function matchRevitSheet(sheetNames,page,sheets,printed) {
  const label=sheetNames?.[page], number=code(printed?.number || label?.number);
  const headings=printed?.headings??[];
  if (!number && !headings.length) return {kind:'unnamed'};
  if (sheets.some(s=>s.port!==sheets[0].port || s.model!==sheets[0].model)) return {kind:'projects'};
  const titles=new Set(headings.map(titleKey).filter(Boolean));
  const byTitle=titles.size ? sheets.filter(s=>titles.has(titleKey(s.name))) : [];
  if (!number) {
    if (byTitle.length===1) return {kind:'matched',sheet:byTitle[0]};
    return {kind:byTitle.length?'duplicateTitle':'unnamed'};
  }
  if (Object.entries(sheetNames??{}).some(([p,row])=>Number(p)!==page && code(row?.number)===number))
    return {kind:'duplicate'};
  const matches=sheets.filter(s=>code(s.number)===number);
  if (!matches.length) return byTitle.length===1 ? {kind:'missing',confirm:byTitle[0]} : {kind:'missing'};
  if (matches.length>1) return {kind:'duplicate'};
  const sheet=matches[0];
  if (titles.size && !byTitle.includes(sheet)) return {kind:'conflict',confirm:sheet};
  if (!titles.size && label?.title && titleKey(label.title)!==titleKey(sheet.name)) return {kind:'conflict'};
  return {kind:'matched',sheet};
}

const prompts = {
  unnamed:'Хуудсыг таньж чадсангүй. Нэр эсвэл дугаараар нь хайж сонгоно уу.',
  projects:'Хэд хэдэн төсөл нээлттэй байна. Revit-ийн хувилбар болон хуудсаа сонгоно уу.',
  duplicate:'Хуудасны дугаар давхцаж байна. Нэрийг нь шалгаад сонгоно уу.',
  duplicateTitle:'Ижил нэртэй хэд хэдэн хуудас байна. Дугаарыг нь шалгаад сонгоно уу.',
  missing:'Энэ дугаартай хуудас олдсонгүй. Нэрээр нь хайх эсвэл зөв төслөө идэвхжүүлээд дахин шалгана уу.',
  conflict:'Дугаар таарсан ч гарчиг зөрж байна. Зөв хуудсаа сонгоно уу.',
  changed:'Төсөл эсвэл хуудас өөрчлөгдсөн байна. Зөв хуудсаа сонгоно уу.',
  choose:'Ижил дугаар, чиглэлтэй хуудсыг сонгоно уу.'
};

export function createPicker({el,svg,area,hosted,hitTest,readLabel}) {
  let active;
  const mappings = new Map();
  function clear() {
    active?.controller.abort();
    active?.card.remove();
    active?.mark.remove();
    active = null;
  }
  function pick({paper,point,page,zoom,revision,sheetNames,clientY}) {
    clear();
    const controller = new AbortController(), {signal} = controller;
    const card = el('section',null,'pdf-pick'), title = el('strong','Selecting…');
    card.setAttribute('aria-label','PDF selection');
    const areaBox = area.getBoundingClientRect();
    card.classList.toggle('at-top', clientY>areaBox.top+areaBox.height*.55);
    const mark = svg('svg',{class:'pdf-hit',viewBox:'0 0 '+page.width+' '+page.height,
      'aria-hidden':'true',preserveAspectRatio:'none'});
    const dot=svg('circle',{cx:point.x*page.width,cy:point.y*page.height,r:6/zoom,
      fill:'#0873eb','stroke-width':2/zoom,stroke:'white'});
    mark.append(dot);
    paper.append(mark);
    active = {controller,card,mark};
    const close = el('button','×'), body = el('div'), status = el('small');
    const detail=el('small'), choices=el('div');
    let anchor=point;
    close.setAttribute('aria-label','Clear PDF selection');
    close.onclick = clear;
    status.setAttribute('role','status');
    title.setAttribute('aria-live','polite');
    card.append(title,close,detail,status,body);
    area.append(card);
    function display(hit,message) {
      title.textContent=hit?.label || 'Sheet point';
      detail.textContent=message || (hit?.layer ? 'Layer · '+hit.layer : '');
      anchor=hit?.anchor ?? point;
      if (!hit?.d) {
        mark.replaceChildren(dot);
        return;
      }
      mark.replaceChildren(svg('path',{d:hit.d,transform:'matrix('+hit.transform.join(' ')+')',
        stroke:'#0873eb','stroke-width':3/zoom,fill:hit.fill?'#0873eb':'none','fill-opacity':.18,
        'vector-effect':'non-scaling-stroke','stroke-linejoin':'round','stroke-linecap':'round'}));
    }
    async function trace() {
      try {
        const {pickRaster}=await import('./raster-pick.mjs');
        if (!signal.aborted) return pickRaster(paper,page,point,zoom);
      } catch { /* A preview may have been released while the PDF was loading. */ }
    }
    async function select() {
      // A cold range request may take seconds. Show local feedback while it runs.
      let pending=true;
      const preview=hosted && setTimeout(async()=>{
        const line=await trace();
        if (pending && !signal.aborted && line) display(line,'Estimated from the image. Checking PDF objects…');
      },250);
      let hit, failed=false;
      try { hit=await hitTest(revision,page.page,point,zoom,signal); }
      catch { failed=true; }
      finally { pending=false; clearTimeout(preview); }
      if (signal.aborted) return;
      if (hit?.raster || failed && hosted) {
        const line=await trace();
        if (signal.aborted) return;
        display(line,line ? 'Estimated from visible pixels. Zoom in for more detail.' :
          hit?.raster ? 'Image only. No distinct line here. Zoom in or choose a point for Revit.' :
          'PDF objects unavailable. Try zooming in or choose a point for Revit.');
        return;
      }
      if (!hit) {
        display(null,failed ? 'PDF objects unavailable.' : 'No object here. Click closer to a line or use this point in Revit.');
        return;
      }
      display(hit);
      if (!hit.alternatives?.length) return;
      const nearby=[hit,...hit.alternatives];
      let index=0;
      const next=el('button');
      next.type='button';
      const update=()=>{next.textContent=`Next object · ${index+1} of ${nearby.length}`;};
      next.onclick=()=>{
        stopWaiting();
        index=(index+1)%nearby.length;
        display(nearby[index]);
        update();
        status.textContent='';
        body.replaceChildren(button('Open in Revit',connect,true));
      };
      update();
      choices.append(next);
      body.before(choices);
    }

    const key = revision+'|'+page.page;
    let timer,printedLabel;
    function stopWaiting() { clearTimeout(timer); timer=undefined; }
    signal.addEventListener('abort',stopWaiting,{once:true});
    async function run(work) {
      if (body.inert || signal.aborted) return;
      if (!timer) status.textContent = 'Revit-тэй холбогдож байна…';
      stopWaiting();
      body.inert = choices.inert = true;
      try { await work(); }
      catch (error) {
        if (signal.aborted) return;
        status.textContent = error.message;
        if (error.bridgeCode==='offline' || error.bridgeCode==='upgrade') showGuide(error.bridgeCode);
        else retry();
      } finally { body.inert = choices.inert = false; }
    }
    const button = (label,work,primary=false) => {
      const b = el('button',label,primary?'primary':'');
      b.type = 'button';
      b.onclick = ()=>run(work);
      return b;
    };
    function guideButton(reason) {
      const help=el('button','Live Bridge · Суулгах заавар');
      help.type='button';
      help.onclick=()=>showGuide(reason);
      return help;
    }
    function showGuide(reason) {
      stopWaiting();
      status.textContent=errors[reason];
      body.replaceChildren(button('Retry',connect,true),guideButton(reason));
      showBridgeGuide({el,hosted,reason,signal,retry:()=>run(connect),launch:port=>wait(port,undefined,'offline')});
    }
    function retry() {
      body.replaceChildren(button('Retry',connect,true));
    }
    // Only poll the year the user launched (or the single bridge without a model).
    // A new pick, closing the card or leaving the revision cancels the pending action.
    function wait(port,deadline=Date.now()+240000,reason='no-model') {
      stopWaiting();
      const step=reason==='offline'?'Revit нээгдэхгүй бол өөрөө эхлүүлж, төслөө нээнэ үү.':errors[reason];
      const number=sheetNames?.[page.page]?.number;
      status.textContent = 'Revit '+year(port)+' · '+step+' '+(number?number+' хуудсыг':'Хуудсыг')+' 4 минутын турш автоматаар шалгана.';
      const resume=()=>connect(false,port,deadline);
      const cancel=button('Stop waiting',()=>{
        status.textContent='Хүлээхээ зогсоолоо.';
        retry();
      });
      body.replaceChildren(button('Retry',resume,true),cancel);
      if (reason==='offline') body.append(guideButton(reason));
      timer=setTimeout(()=>run(resume),2500);
    }
    async function request(sheet,command) {
      signal.throwIfAborted();
      const answer = await sendToRevit(sheet.port,command,signal);
      signal.throwIfAborted();
      if (Object.hasOwn(errors,answer)) throw bridgeError(answer);
      return answer;
    }
    async function open(sheet,view,element) {
      if (!uid.test(view) || (element && !uid.test(element))) throw Error(errors.unavailable);
      const command = element ? ['open',sheet.model,view,element] : ['view',sheet.model,view];
      if (await request(sheet,command.join('|')) !== 'opened') throw Error(errors.unavailable);
      status.textContent = (element?'Selected in Revit ':'Opened in Revit ')+year(sheet.port);
    }
    function remember({model,id,port},mode) {
      mappings.set(key,{model,id,port,mode});
    }
    async function openSheet(sheet,mode) {
      await open(sheet,sheet.id);
      remember(sheet,mode);
      body.replaceChildren(button('Find elements',()=>locate(sheet),true),
        button('Change sheet',()=>connect(true)));
      status.textContent += ' · '+sheet.number+' · '+sheet.name;
    }
    async function locate(sheet) {
      const reply = await request(sheet,locateCommand(sheet.model,sheet.id,anchor,page));
      body.replaceChildren(button('Open sheet '+sheet.number,()=>open(sheet,sheet.id)),
        button('Change sheet',()=>connect(true)));
      if (reply==='size-mismatch') {
        status.textContent = 'Хуудасны харьцаа зөрж байна. Ижил чиглэлтэй бүтэн хуудсыг сонгоно уу.';
        return;
      }
      const [header,...rows] = reply.split('\n');
      if (header!=='matches') throw Error(errors.unavailable);
      remember(sheet,'elements');
      let count = 0;
      for (const row of rows.slice(0,104)) {
        const [kind,view,id,label] = row.split('|');
        if (!uid.test(view)) continue;
        if (kind==='view') body.append(button('Open view · '+id,()=>open(sheet,view)));
        if (kind==='element' && uid.test(id)) {
          body.append(button(label,()=>open(sheet,view,id),true));
          count++;
        }
      }
      status.textContent = count ? 'Choose a nearby element. Matches are estimated from its position.' :
        'No element found here. Open the sheet or a listed view.';
    }
    function checkDeadline(deadline) {
      signal.throwIfAborted();
      if (deadline && Date.now()>=deadline) throw Error('Хүлээх хугацаа дууслаа. Revit дээр зөв төслөө нээгээд Retry дарна уу.');
    }
    async function connect(change=false,launchPort,deadline) {
      checkDeadline(deadline);
      if (readLabel && !change) {
        printedLabel ??= readLabel(revision,page.page,signal).catch(()=>{
          printedLabel=undefined; // A transient range failure can be retried.
        });
      }
      const connected=await probeRevit(launchPort?[launchPort]:ports,'sheets',signal);
      checkDeadline(deadline);
      const sheets = connected.flatMap(r=>readSheets(r.port,r.value));
      if (!sheets.length) {
        const reason=connected[0]?.value ?? await offlineReason();
        checkDeadline(deadline);
        if (launchPort && ['offline','busy','no-model'].includes(reason)) return wait(launchPort,deadline,reason);
        if (!change && connected.length===1 && reason==='no-model') return wait(connected[0].port);
        throw bridgeError(reason.startsWith('sheets|')?'no-sheets':reason);
      }
      const saved = mappings.get(key);
      const previous = sheets.find(s=>s.model===saved?.model&&s.id===saved.id&&s.port===saved.port);
      if (previous && !change && saved.mode!=='auto') {
        await openSheet(previous,saved.mode);
        if (saved.mode==='elements') await locate(previous);
        return;
      }
      // Recheck automatic matches every time. Never follow a number into another model.
      const printed=await printedLabel;
      checkDeadline(deadline);
      const match = matchRevitSheet(sheetNames,page.page,sheets,printed);
      const target=match.sheet??match.confirm;
      const changed = saved && (!previous || (saved.mode==='auto' && target && previous!==target));
      if (!change && !changed && match.sheet) return openSheet(match.sheet,'auto');
      const label = sheetNames?.[page.page];
      if (!change && !changed && match.confirm) {
        const pdf=[printed?.number||label?.number,...printed.headings].filter(Boolean).join(' · ');
        status.textContent='PDF болон Revit-ийн '+(match.kind==='missing'?'дугаар':'гарчиг')+' зөрж байна.';
        body.replaceChildren(el('small','PDF · '+pdf),
          el('small','Revit · '+target.number+' · '+target.name),
          button('Баталгаажуулж нээ',()=>openSheet(target,'auto'),true),
          button('Change sheet',()=>connect(true)));
        return;
      }
      // Avoid sorting the whole project on the direct navigation path.
      const order = new Intl.Collator(undefined,{numeric:true});
      sheets.sort((a,b)=>a.port-b.port || order.compare(a.number,b.number));
      const search=el('input'), select=el('select');
      search.type='search';
      search.placeholder='Хуудасны дугаар эсвэл нэр';
      search.setAttribute('aria-label','Search Revit sheets');
      select.setAttribute('aria-label','Matching Revit sheet');
      const sheet = button('Open sheet',()=>openSheet(sheets[select.value],'manual'),true);
      const find = button('Find elements',()=>locate(sheets[select.value]));
      select.onchange = ()=>{ find.disabled = sheet.disabled = select.value===''; };
      const labels=sheets.map(s=>year(s.port)+' · '+s.number+' · '+s.name);
      const keywords=labels.map(normalized);
      search.oninput=()=>{
        const term=normalized(search.value);
        const options=[new Option('Choose the matching sheet','')];
        keywords.forEach((text,i)=>{
          if (text.includes(term)) options.push(new Option(labels[i],String(i)));
        });
        if (options.length===1) options[0].text='Тохирох хуудас олдсонгүй';
        select.replaceChildren(...options);
        if (term && options.length===2) select.selectedIndex=1;
        select.onchange();
      };
      search.oninput();
      if (change && previous) select.value = String(sheets.indexOf(previous));
      else if (!saved && match.kind==='unnamed' && sheets.length===1) select.value='0';
      select.onchange();
      body.replaceChildren(search,select,sheet,find);
      if (changed || match.kind==='missing' || match.kind==='projects')
        body.append(button('Дахин шалгах',connect));
      const prompt = changed ? prompts.changed : change ? prompts.choose : prompts[match.kind];
      status.textContent = [printed?.number||label?.number,printed?.headings[0]||label?.title,prompt].filter(Boolean).join(' · ');
    }
    body.append(button('Open in Revit',connect,true));
    void select();
  }
  return {pick,clear,reset(){ clear(); mappings.clear(); }};
}
