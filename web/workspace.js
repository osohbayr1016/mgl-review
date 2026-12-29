import {mentionEditor,markMentions} from './mentions.mjs';
import {compareAssigneeNames,createAssigneeSearch,matchPerformer} from './assignee-search.mjs';
import {selectScreenshot,dataURL} from './reply-screenshot.mjs';
import {names,freehand,multi,single,limits,checkedShape,checkedTaskShape,taskShapes,taskSheets,maxTaskMarkups,markComment} from './markup-model.mjs';
import {bounds,toPage,world,moveVertex,dragItems,duplicate,manipulate,selectedIds} from './markup-geometry.mjs';
import {shapeElement as drawMarkup,selectionLayer} from './markup-svg.mjs';
import {createPalette,setupCommands,showProperties,navigationControl,textKinds} from './markup-controls.mjs';
import {catalogCells,createCatalogDialogs,createCatalogMenu,sortRecords,withFolderDates} from './catalog-actions.mjs';
import {catalogReview,createSheetReviews} from './sheet-reviews.mjs';
import {createApprovalQueue} from './approval-queue.mjs';
import {createSplitView} from './split-view.mjs';
import {createSheetTurn} from './sheet-turn.mjs';
import {createReactions,isEmojiPin,emojiPin} from './reactions.mjs';
import {createPicker} from './revit-pick.mjs';
import {bridgeError,offlineReason,probeRevit,revitPorts,sendToRevit,showBridgeGuide,year} from './revit-bridge.mjs';
import {createSmartSync,sameTarget} from './revit-sync.mjs';
import {createRevisionCheck} from './revision-check.mjs';
import {sketchOf,checkedSketch,sketchShape} from './sketch.mjs';
import {LiveClient,PollingClient,onlinePeople,sameViewport} from './live.mjs';
import {forward,inverse,dimensions,pageBounds,pageDistance,viewportTiles,viewportRasterLevel,markupSteps,markupFrame} from './geometry.mjs';
import {createScaleDialog} from './scale-dialog.mjs';
import {scaleStore,scaleLabel,dimensionFields,snappedPoint,distanceText,pointMM,nearestTick,tickReference,forSegment} from './page-scale.mjs';
const browserPDF = document.documentElement.dataset.renderer === 'browser';
const projectPath=id=>'/projects/'+encodeURIComponent(id);
const projectRoute=/^\/projects\/([a-f0-9]{32})\/?$/;
const folderPath=id=>'/folders/'+encodeURIComponent(id);
const folderRoute=/^\/folders\/([a-f0-9]{32})\/?$/;
const originalPath=revision=>'/api/revisions/'+revision+'/original';
const appName=document.querySelector('meta[name=application-name]').content;
const reviewProjectPath=id=>'/erp-projects/'+id;
const reviewProjectRoute=/^\/erp-projects\/([1-9][0-9]{0,14})\/?$/;
const embedRoute=/^\/embed\/([1-9][0-9]{0,14})(?:\/folders\/([a-f0-9]{32}))?\/?$/;
const [ ,embeddedProject,embeddedFolder]=embedRoute.exec(location.pathname)??[];
const reviewProject=embeddedProject??reviewProjectRoute.exec(location.pathname)?.[1];
const catalogProjectKey=reviewProject?'mgl:'+reviewProject:null;
const catalogProjectPath=reviewProject?(embeddedProject?'/embed/'+reviewProject:reviewProjectPath(reviewProject)):'/';
let embedToken;
let activePath=location.pathname;
let folders=[],folderView=null,folderCreateAvailable=false;
let pdfModule,pdfModuleRetries=0;
function pdfRenderer(){
 const path='./browser-pdf.mjs'+(pdfModuleRetries?'?retry='+pdfModuleRetries:'');
 return pdfModule??=import(path).catch(error=>{pdfModule=null;pdfModuleRetries++;throw error;});
}
const $=id=>document.getElementById(id), el=(tag,text,cls)=>{const e=document.createElement(tag);if(text!=null)e.textContent=text;if(cls)e.className=cls;return e;};
const assigneeSearch=createAssigneeSearch({picker:$('assigneePicker'),trigger:$('assignee'),value:$('assigneeValue'),
 menu:$('assigneeMenu'),input:$('assigneeSearch'),list:$('assigneeSuggestions'),status:$('assigneeSearchStatus'),el,
 onSelect:id=>{const form=draftForm();delete form.fromSheet;form.assignee=id;updateDraftDetails();syncAssignSubmit();}});
const view=$('viewport'),sheetFrame=$('sheetFrame');let me,employees=[],members=[],docs=[],revisions=[],doc,rev,manifest,page,issues=[],selected,draft,gesture,zoom=1,frame=0,navigation=0,revisionLoad=0,issueLoad=0;
const sheetTurn=createSheetTurn(sheetFrame);
const sharedDrafts=new WeakSet();
const reactions=createReactions({api,name:id=>name(id),user:()=>me.id,notify:t=>notify(t),redraw:()=>{if(page)renderOverlay();}});
const sheetDrafts=new Map(), savingDrafts=new Set(), draftImageURLs=new WeakMap();
const revisionDrafts=new Map();
let activeDrafts,pendingMarkupImage,draftEntries=[];
let layers, customPdfLayers=false;
const layerStyle=item=>layers?.style(item?.layer_id);
const locked=item=>!!item&&!!layerStyle(item)?.locked;
const drawable=item=>!layers||!!layerStyle(item)?.visible&&!locked(item);
let sheets=[],sheetByNumber=new Map(),visibleSheets=new Set(),currentSheet,stage,overlay,estimatedSize;
let observedScrollTop=0,trackSheet=false,pageLoad=0;
// Size the rendered-tile memory to the device. Desktops keep many more tiles,
// so zooming back or scrolling to a recent sheet reuses pixels instantly.
// navigator.deviceMemory is capped at 8 by browsers; phones keep the small budget.
const deviceMemory=navigator.deviceMemory??4;
const rasterCaches=(deviceMemory>=8?[32,192]:deviceMemory>=4?[16,64]:[8,16]).map(mib=>({limit:mib*1024**2,bytes:0,tiles:new Map()}));
const visibleDetailBytes=(deviceMemory>=8?48:deviceMemory>=4?24:16)*1024**2;
let detailTimer, wheelFrame, wheelZoom, observedScrollLeft=0;
const fmt=s=>s.replaceAll('_',' '), name=id=>employees.find(e=>e.id===id)?.name||id;const notify=t=>$('toast').textContent=t;function safe(fn){return async(...args)=>{try{await fn(...args);notify('');}catch(e){notify(e.message);}}}
async function api(path,opts={}){
 const headers={'X-MGL-Review':'1',...opts.headers};
 const config={...opts,headers};
 if(embeddedProject){
  config.credentials='omit';
  if(embedToken)headers.Authorization='Bearer '+embedToken;
 }
 if(config.body&&!(config.body instanceof Blob)){
  headers['Content-Type']='application/json';
  config.body=JSON.stringify(config.body);
 }
 const response=await fetch('/api'+path,config);
 if(!response.ok){
  const error=await response.json().catch(()=>({}));
  const failure=Error(typeof error.detail==='string'?error.detail:`Request failed (${response.status})`);
  failure.status=response.status;
  throw failure;
 }
 return response.json();
}
function action(text,fn,cls){const b=el('button',text,cls);b.type='button';b.onclick=safe(fn);return b;}
function options(select,items,value){select.replaceChildren(...items.map(([id,title])=>new Option(title,id)));if(value)select.value=value;}
function icon(name){
 const image=svg('svg',{class:'icon','aria-hidden':'true'});
 image.append(svg('use',{href:'#i-'+name}));
 return image;
}
function setIcon(control,name,label){
 control.replaceChildren(icon(name));
 control.setAttribute('aria-label',label);
 control.title=label;
 return control;
}
function iconAction(name,label,fn,cls=''){
 return setIcon(action(null,fn,'icon-button '+cls),name,label);
}
const defaultComments=new Map([
 ['Хэмжээс буруу байна','Хэмжээс'],
 ['Давхардсан байна','Давхардал'],
 ['Үг үсгийн алдаатай байна','Үг үсэг']
]);
let quickPhrases;
function commentKey(){return 'mgl-quick-comments:'+me.id;}
function parsePhrases(text){
 const phrases=[...new Set(text.split('\n').map(value=>value.trim()).filter(Boolean))];
 return phrases.length&&phrases.length<=10&&phrases.every(value=>value.length<=160)?phrases:null;
}
function loadQuickComments(){
 let saved;
 try{saved=parsePhrases(localStorage.getItem(commentKey())||'');}catch{}
 quickPhrases=saved??[...defaultComments.keys()];
 document.querySelectorAll('.quick-comments').forEach(bar=>bar.refresh());
}
function editQuickComments(){
 const dialog=el('dialog',null,'quick-editor');
 dialog.setAttribute('aria-label','Quick Comments');
 const form=el('form'), label=el('label','Нэг мөрөнд нэг тайлбар бичнэ үү.');
 const field=el('textarea');
 field.rows=7;
 field.value=quickPhrases.join('\n');
 label.append(field);
 const hint=el('p','10 хүртэл тайлбар, тус бүр 160 хүртэл тэмдэгт. Зөвхөн энэ хөтөч дээр таны бүртгэлд хадгална.','meta');
 const error=el('p',null,'correction-feedback');
 error.setAttribute('role','alert');
 const controls=el('div',null,'form-actions');
 controls.append(action('Анхны жагсаалт',()=>{field.value=[...defaultComments.keys()].join('\n');error.textContent='';}),
  action('Болих',()=>dialog.close()),el('button','Хадгалах','primary'));
 form.append(el('h2','Quick Comments'),label,hint,error,controls);
 form.onsubmit=event=>{
  event.preventDefault();
  const phrases=parsePhrases(field.value);
  if(!phrases){error.textContent='1–10 тайлбар оруулна уу. Нэг тайлбар 160 тэмдэгтээс хэтрэхгүй.';return;}
  try{localStorage.setItem(commentKey(),phrases.join('\n'));}
  catch{error.textContent='Энэ хөтөч дээр хадгалах боломжгүй байна.';return;}
  dialog.close();
  loadQuickComments();
 };
 dialog.onclose=()=>dialog.remove();
 dialog.append(form);
 document.body.append(dialog);
 dialog.showModal();
}
function quickComments(input){
 const bar=el('div',null,'quick-comments');
 bar.setAttribute('role','group');
 bar.setAttribute('aria-label','Quick Comments');
 const edit=iconAction('pen','Quick Comments · Тайлбаруудаа засах',editQuickComments);
 const list=el('div',null,'quick-phrases');
 const feedback=el('p',null,'quick-feedback');
 feedback.setAttribute('role','status');
 input.addEventListener('input',()=>{feedback.textContent='';});
 function insert(text){
  if(input.disabled||input.readOnly)return;
  const {value,selectionStart:start,selectionEnd:end}=input;
  const before=value.slice(0,start),after=value.slice(end);
  const prefix=/\S$/u.test(before)?' ':'';
  const suffix=/^[^\s.,!?…:;)]/u.test(after)?' ':'';
  const addition=prefix+text+suffix;
  input.focus();
  if(input.maxLength>=0&&before.length+addition.length+after.length>input.maxLength){
   feedback.textContent='Тайлбар '+input.maxLength+' тэмдэгтээс хэтрэхээр байна.';
   return;
  }
  input.setRangeText(addition,start,end,'end');
  input.dispatchEvent(new Event('input',{bubbles:true}));
 }
 bar.refresh=()=>{
  list.replaceChildren(...quickPhrases.map(text=>{
   const button=action(defaultComments.get(text)??text,()=>insert(text));
   button.title=text;
   button.setAttribute('aria-label',text);
   return button;
  }));
 };
 bar.append(list,edit,feedback);
 if(quickPhrases)bar.refresh();
 return bar;
}
// Geometry and undo stay local to a sheet. Form data belongs to the revision.
function draftForm(item=draft,state=activeDrafts){
 return item?.taskId?state.tasks[item.taskId]:item;
}
function taskEntries(item=draft,state=activeDrafts){
 if(!item?.taskId)return [{item,state,number:state.number}];
 return [...state.pdf.sheets.values()].flatMap(sheet=>sheet.items
  .filter(i=>i.taskId===item.taskId).map(item=>({item,state:sheet,number:sheet.number})))
  .sort((a,b)=>a.number-b.number);
}
function taskItems(item=draft,state=activeDrafts){
 return taskEntries(item,state).map(entry=>entry.item);
}
function pdfTask(){
 if(composingTask())return draft;
 if($('markupMode').value!=='task')return null;
 return draftEntries.find(({item})=>item.taskId&&!item.editing)?.item;
}
function draftComment(item,state=activeDrafts){
 if(!item.taskId)return item.instruction;
 const form=draftForm(item,state);
 return markComment(item.shape,form.instruction,form.first?item.id!==form.first:item!==taskItems(item,state)[0]);
}
function composingTask(){
 return draft?.taskId&&reviewPanel.dataset.view==='draft';
}
function standaloneDraft(){
 return draft?.editing?draft.editing.standalone:!draft?.taskId&&!draft?.assignee;
}
function draftStatus(item){
 return item.editing?'Unsaved edit':'Not published';
}
function showTaskOptions(open){
 $('taskOptions').setAttribute('aria-expanded',String(open));
 $('draft').classList.toggle('simple-task',!!draft?.taskId&&!open);
 if(open)syncAssignSubmit();
 else $('taskMarks').replaceChildren();
}
$('taskOptions').onclick=()=>showTaskOptions($('taskOptions').getAttribute('aria-expanded')!=='true');
function syncAssignSubmit(){
 const form=draftForm(),task=!!draft?.taskId;
 const editing=draft?.editing, saving=savingDrafts.has(draft?.id)||!!draft&&!drawable(draft);
 const standalone=standaloneDraft(), assign=!editing&&!standalone;
 const label=task?(editing?'Save task':'Assign task'):assign?'Assign correction':'Save markup';
 setIcon($('assignSubmit'),assign?'assign':'check',label).append(document.createTextNode(label));
 if(draft){
  const pending=savingDrafts.has(draft.id);
  $('draftStatus').textContent=pending?'Saving…':task&&!editing?'Draft':draftStatus(draft);
  $('draftHint').textContent=pending?'Waiting for confirmation.':editing
   ?'Others still see the saved version. Choose '+label+' to share your changes.'
   :task?'Keep drawing on any sheet. Assign task sends all marks together.':'Others may see a live preview. Choose '+label+' to publish.';
 }
 const showAssignee=!!draft&&!editing?.standalone;
 $('instructionLabel').textContent=task?'Task instructions':'Markup comment';
 $('assigneeLabel').textContent=editing?'Assigned to':task?'Assign to':'Add people';
 const sharesDrawing=!editing&&browserPDF&&form?.assignee&&me.projects&&!members.includes(form.assignee);
 $('assigneeHelp').hidden=!!editing||task&&!sharesDrawing;
 $('suggestedPerson').hidden=!(task&&form.fromSheet&&form.assignee);
 let help=sharesDrawing?'Assigning this correction also shares this PDF with the selected person.':
  task?'Choose one person for all markups.':'The person you assign can edit this markup and its comment.';
 if(form?.fromSheet){
  if(form.assignee)help=sharesDrawing?'From “Гүйцэтгэсэн”. Assigning also shares this PDF.':'From “Гүйцэтгэсэн”. You can change or clear this selection.';
  else if(currentSheet.readingPerformer&&currentSheet.performerId===undefined)help='Checking “Гүйцэтгэсэн”…';
 }
 $('assigneeHelp').textContent=help;
 $('assigneeField').hidden=!showAssignee;
 assigneeSearch.setEnabled(showAssignee&&!editing&&!saving);
 if(task&&!form.assignee&&!$('assignee').disabled)$('assigneeValue').textContent='Select a person';
 $('instruction').required=!standalone;
 $('instruction').placeholder=task?'What needs to change?':standalone?(isEmojiPin(draft?.shape)?'Write a message…':'Note (optional)'):'Correction instruction';
 const canSetSchedule=!standalone&&(!editing||form.assignee!==me.id);
 for(const id of ['priority','due']){
  $(id).parentElement.hidden=!canSetSchedule;
  $(id).disabled=!canSetSchedule||saving;
 }
 for(const id of ['instruction','cancelDraft','assignSubmit'])$(id).disabled=saving;
 if(task&&!form.assignee)$('assignSubmit').disabled=true;
 $('makeTask').hidden=!draft||task||!!editing?.standalone||!!draft?.group||!editing&&$('markupMode').options[0].disabled;
 $('makeTask').disabled=saving;
 $('taskDraft').hidden=!task;
 setIcon($('cancelDraft'),task?'trash':'close',task?(editing?'Discard changes':'Discard task draft'):'Cancel draft');
 if(task)renderTaskDraft(saving);
}
function assigneeName(fullName,fallback){
 const [surname,...givenParts]=(fullName?.trim()||fallback).split(/\s+/);
 const givenName=givenParts.join(' ');
 const initial=Array.from(surname.normalize())[0]?.toLocaleUpperCase('mn');
 return {givenName:givenName||surname,label:givenName?`${givenName} ${initial}.`:surname};
}
function canReceiveCorrection(person){
 return person.role==='employee'||(browserPDF&&me.projects!=null&&person.role==='reviewer');
}
function assigneeChoices(){
 const erpDirectory=browserPDF&&me.projects;
 const allowed=new Set(erpDirectory?me.projects[doc.erp_project]??[]:members);
 const shared=new Set(members);
 const canShareDrawing=erpDirectory&&me.role==='reviewer'&&doc.owner===me.id;
 return employees.filter(person=>canReceiveCorrection(person)&&person.id!==me.id&&person.id!==doc.owner&&allowed.has(person.id)&&
  (shared.has(person.id)||canShareDrawing||(erpDirectory&&person.management===true)))
  .map(({id,name,management})=>({id,name:name?.trim()||id,management,...assigneeName(name,id)}));
}
// Wait for a markup tool or finding preview before reading the original PDF.
// Each physical sheet belongs to one revision and shares one pending lookup.
async function loadPerformer(sheet){
 if(!sheet)return;
 if(sheet.performerId!==undefined)return sheet.performerId;
 if(sheet.readingPerformer)return sheet.readingPerformer;
 const id=rev,signal=revisionOpening?.signal;
 const read=browserPDF?pdfRenderer().then(pdf=>pdf.revitLabel(id,sheet.number,signal)).then(label=>label?.performer)
  :Promise.resolve(manifest.performers?.[sheet.number]);
 sheet.readingPerformer=read.then(name=>{
  if(signal?.aborted||sheetByNumber.get(sheet.number)!==sheet)return;
  const person=name&&matchPerformer(name,assigneeChoices());
  sheet.performerId=person?.id??'';
  return sheet.performerId;
 }).catch(()=>{}).finally(()=>{sheet.readingPerformer=null;});
 return sheet.readingPerformer;
}
async function suggestPerformer(sheet,item){
 const id=await loadPerformer(sheet);
 if(item!==draftForm()||!item.fromSheet||item.assignee||savingDrafts.has(draft.id))return;
 // Never close a search or change its results under the user's pointer.
 if(!id||!$('assigneeMenu').hidden)delete item.fromSheet;
 else setAssigneeOptions(id);
 syncAssignSubmit();
 saveSheetDrafts(activeDrafts);
}
function setAssigneeOptions(value=''){
 if(draft?.editing){
  const assigned=draft.editing.standalone?null:{id:value,label:assigneeName(name(value),value).label};
  assigneeSearch.setChoices([],assigned);
  return;
 }
 const choices=assigneeChoices();
 const form=draftForm();
 if(form.fromSheet&&!value){
  const source=sheetByNumber.get(form.sourcePage)??currentSheet;
  if(source.performerId===undefined)suggestPerformer(source,form);
  else if(source.performerId)value=source.performerId;
  else delete form.fromSheet;
 }
 const assigned=choices.find(person=>person.id===value);
 if(value&&!assigned)delete form.fromSheet;
 form.assignee=assigned?.id??'';
 assigneeSearch.setChoices(choices,assigned);
}
function updateFileName(input){
 const nameLabel=input.parentElement.querySelector('.file-name');
 if(nameLabel)nameLabel.textContent=input.files[0]?.name??'';
}
document.addEventListener('change',event=>{
 if(event.target.matches('.file-picker input'))updateFileName(event.target);
});

const compactLayout=matchMedia('(max-width: 950px)');
const reviewPanel=$('reviewPanel'),reviewToggle=$('toggleReview');
const panelToggles=[$('togglePages'),reviewToggle];
const layerToggle=$('toggleLayers');
const sheetReviews=createSheetReviews({
 api,el,user:()=>me.id,jump:number=>openPage(number,true),pin:()=>chooseMarkupTool('pin'),
 ready:canCreateMarkup,hasDraft:()=>!!(pathDraft||activeDrafts?.items.length),
 returnToPan:()=>{
  setMarkupTool('pan');
  if(compactLayout.matches)setPanel(reviewToggle,false);
 },
 showBar:()=>{
  if(compactLayout.matches)for(const toggle of [...panelToggles,layerToggle])setPanel(toggle,false);
 }
});
layerToggle.hidden=!browserPDF;
$('layersClose').onclick=()=>{setPanel(layerToggle,false);layerToggle.focus();};
$('layersSheets').onclick=()=>setPanel($('togglePages'),true);
layerToggle.onclick=()=>setPanel(layerToggle,$('layerPanel').hidden);
createPalette();
let pendingEmoji;
const emojiShortcut=el('button','😊  Emoji');
emojiShortcut.type='button';
emojiShortcut.dataset.shortcut='emoji';
emojiShortcut.setAttribute('aria-label','Place emoji on sheet');
emojiShortcut.onclick=()=>reactions.place.click();
$('toolGroups').querySelector('section').append(emojiShortcut);
const changeEmoji=el('button',null,'change-emoji');
changeEmoji.type='button';
changeEmoji.setAttribute('aria-label','Change emoji');
changeEmoji.hidden=true;
$('objectControls').prepend(changeEmoji);
changeEmoji.onclick=()=>{
 const item=draft;
 reactions.pick(value=>{
  if(item!==draft||!drawable(item)||savingDrafts.has(item.id)||item.shape.locked)return;
  item.shape.label=value;
  sharedDrafts.add(item);
  saveSheetDrafts(activeDrafts);
  syncObjectPanel();
  renderOverlay();
 },'Change emoji');
};
const toolButtons=[...document.querySelectorAll('[data-tool]')];
const commentTools=new Set(['cloud','text','callout']);
const taskTextTools=new Set(['text','textbox','callout','cloudCallout','sticky','bookmark']);
let markupTool='pan',chosen=[],vertex=null,pathDraft=null,lastCommand,symbolTemplate,pendingCommand;
let fitView=true,singlePage=false;

const sheetsPanel=$('pages'), sheetsHandle=$('resizeSheets');
const sheetsWidthKey='mgl-review:sheets-width',defaultSheetsWidth=172;
let savedSheetsWidth=defaultSheetsWidth;
let sheetsDrag;
try{
 const saved=Number(localStorage.getItem(sheetsWidthKey));
 if(Number.isFinite(saved)&&saved>0)savedSheetsWidth=saved;
}catch{}

function resizeSheets(width){
 const min=128;
 // Leave room for the drawing and Corrections on desktop, and the canvas edge on compact screens.
 const reserved=compactLayout.matches?42:620;
 const max=Math.max(min,Math.min(400,document.documentElement.clientWidth-reserved));
 const applied=Math.round(Math.max(min,Math.min(max,width)));
 sheetsPanel.style.setProperty('--sheets-width',applied+'px');
 sheetsHandle.setAttribute('aria-valuemin',min);
 sheetsHandle.setAttribute('aria-valuemax',max);
 sheetsHandle.setAttribute('aria-valuenow',applied);
 sheetsHandle.setAttribute('aria-valuetext',applied+' pixels');
 return applied;
}
function saveSheetsWidth(width){
 savedSheetsWidth=width;
 try{localStorage.setItem(sheetsWidthKey,String(width));}catch{}
}
resizeSheets(savedSheetsWidth);
window.addEventListener('resize',()=>resizeSheets(sheetsDrag?.applied??savedSheetsWidth));
sheetsHandle.addEventListener('pointerdown',event=>{
 if(!event.isPrimary||event.button!==0||sheetsDrag)return;
 event.preventDefault();
 sheetsHandle.focus({preventScroll:true});
 sheetsHandle.setPointerCapture(event.pointerId);
 const width=sheetsPanel.getBoundingClientRect().width;
 sheetsDrag={id:event.pointerId,x:event.clientX,width,applied:width};
 sheetsHandle.dataset.dragging='';
});
sheetsHandle.addEventListener('pointermove',event=>{
 if(sheetsDrag?.id!==event.pointerId)return;
 sheetsDrag.applied=resizeSheets(sheetsDrag.width+event.clientX-sheetsDrag.x);
});
sheetsHandle.addEventListener('lostpointercapture',event=>{
 if(sheetsDrag?.id!==event.pointerId)return;
 if(sheetsDrag.applied!==sheetsDrag.width)saveSheetsWidth(sheetsDrag.applied);
 sheetsDrag=null;
 delete sheetsHandle.dataset.dragging;
});
sheetsHandle.addEventListener('keydown',event=>{
 const width=Number(sheetsHandle.getAttribute('aria-valuenow'));
 let next;
 switch(event.key){
  case 'ArrowLeft':next=width-16;break;
  case 'ArrowRight':next=width+16;break;
  case 'Home':next=Number(sheetsHandle.getAttribute('aria-valuemin'));break;
  case 'End':next=Number(sheetsHandle.getAttribute('aria-valuemax'));break;
  default:return;
 }
 event.preventDefault();
 saveSheetsWidth(resizeSheets(next));
});

// Each sheet rebuilds its list. Restore the preferred size for the new one.
function reviewResizer(handle,list=null){
 const height=!!list,axis=height?'clientY':'clientX',direction=height?1:-1;
 const key=height?'task-list-height':'review-width',target=list??reviewPanel;
 const minimum=height?56:318;
 const maximum=()=>Math.max(minimum,height?Math.round(innerHeight*.65):Math.min(600,innerWidth-660));
 const size=()=>Math.round(target.getBoundingClientRect()[height?'height':'width']);
 let preferred,drag;
 try{preferred=Number(localStorage.getItem('mgl-review:'+key));}catch{}
 function apply(value){
  const max=maximum();
  const pixels=value>0?Math.max(minimum,Math.min(max,Math.round(value))):0;
  if(pixels)target.style.setProperty('--'+key,pixels+'px');
  else target.style.removeProperty('--'+key);
  const current=pixels||Math.max(minimum,size());
  handle.setAttribute('aria-valuemin',minimum);
  handle.setAttribute('aria-valuemax',max);
  handle.setAttribute('aria-valuenow',current);
  handle.setAttribute('aria-valuetext',current+' pixels');
  return pixels;
 }
 function save(value){
  preferred=apply(value);
  try{localStorage.setItem('mgl-review:'+key,String(preferred));}catch{}
 }
 handle.onpointerdown=event=>{
  if(!event.isPrimary||event.button!==0||drag)return;
  event.preventDefault();
  handle.focus({preventScroll:true});
  handle.setPointerCapture(event.pointerId);
  drag={id:event.pointerId,at:event[axis],initial:size()};
  handle.dataset.dragging='';
 };
 handle.onpointermove=event=>{
  if(event.pointerId!==drag?.id)return;
  drag.value=apply(Math.max(minimum,drag.initial+direction*(event[axis]-drag.at)));
 };
 handle.onlostpointercapture=event=>{
  if(event.pointerId!==drag?.id)return;
  if(drag.value)save(drag.value);
  drag=null;
  delete handle.dataset.dragging;
 };
 handle.onkeydown=event=>{
  let value=size();
  if(event.key===(height?'ArrowDown':'ArrowLeft'))value+=24;
  else if(event.key===(height?'ArrowUp':'ArrowRight'))value-=24;
  else if(event.key==='Home')value=minimum;
  else if(event.key==='End')value=maximum();
  else return;
  event.preventDefault();
  save(Math.max(minimum,value));
 };
 handle.ondblclick=()=>save(0);
 handle.refreshSize=()=>apply(preferred);
 handle.onfocus=handle.refreshSize;
 handle.refreshSize();
}
reviewResizer($('resizeReview'));
window.addEventListener('resize',()=>{
 for(const grip of reviewPanel.querySelectorAll('#resizeReview,.resize-marks'))grip.refreshSize();
});

function setPanel(toggle,visible){
 if(visible&&toggle===layerToggle)setPanel($('togglePages'),false);
 else if(visible&&(toggle===$('togglePages')||compactLayout.matches))setPanel(layerToggle,false);
 if(visible&&compactLayout.matches){
  for(const other of panelToggles)if(other!==toggle)setPanel(other,false);
 }
 $(toggle.getAttribute('aria-controls')).hidden=!visible;
 toggle.setAttribute('aria-expanded',String(visible));
 if(visible&&toggle===layerToggle){
  $('layerPanel').focus({preventScroll:true});
  void layers?.open();
 }
}
function initializePanels(){
 for(const toggle of panelToggles)setPanel(toggle,!toggle.disabled&&!compactLayout.matches);
}
for(const toggle of panelToggles){
 toggle.onclick=()=>{
  const visible=toggle.getAttribute('aria-expanded')!=='true';
  setPanel(toggle,visible);
  if(visible&&toggle===reviewToggle)reviewPanel.focus({preventScroll:true});
 };
}
compactLayout.addEventListener('change',initializePanels);
$('closeReview').onclick=()=>{
 setPanel(reviewToggle,false);
 reviewToggle.focus({preventScroll:true});
};
$('toggleFilters').onclick=()=>{
 const filters=$('reviewFilters');
 filters.hidden=!filters.hidden;
 $('toggleFilters').setAttribute('aria-expanded',String(!filters.hidden));
};
$('reviewBack').onclick=()=>{
 if(reviewPanel.dataset.view==='drafts'&&draft){
  setReviewView('draft');
  $('allDrafts').focus();
  return;
 }
 setReviewView('list');
 ($('issueList').querySelector('.selected')??$('toggleFilters')).focus();
};
$('resumeDraft').onclick=()=>{
 if(!draft)return showDraftList();
 setReviewView('draft');
 $('instruction').focus();
};

function setReviewView(section,reveal=false){
 const chat=section==='chat',wasChat=reviewPanel.dataset.view==='chat';
 const leavingTask=composingTask()&&section!=='draft';
 const readingDrafts=section==='draft'||section==='drafts';
 if(page&&$('chatFindings').childElementCount){
  try{
   const key=chatDraftKey(rev)+':editor';
   if(readingDrafts&&draft)sessionStorage.setItem(key,String(page.page));
   else sessionStorage.removeItem(key);
  }catch{}
 }
 reviewPanel.dataset.view=section;
 const task=section==='draft'&&draft?.taskId;
 const status=$('draftVisibility');
 if(task)$('panelTitle').after(status);
 else $('makeTask').before(status);
 $('draftHint').classList.toggle('sr-only',!!task);
 syncTaskBadges();
 $('panelTitle').hidden=section==='list';
 if(section==='drafts')renderDraftList();
 else{
  $('draftList').replaceChildren();
  $('panelTitle').textContent=chat?'ChatGPT drafts':task?(draft.editing?'Edit task':'New task'):section==='draft'?'Markup draft':'Details';
 }
 $('chatPreview').hidden=!chat;
 $('chatResume').hidden=chat||readingDrafts||!$('chatFindings').childElementCount;
 $('reviewList').hidden=section!=='list';
 $('detail').hidden=section!=='detail';
 $('draft').hidden=section!=='draft';
 $('draftList').hidden=section!=='drafts';
 $('reviewBack').hidden=section==='list';
 const back=section==='drafts'&&draft?'Back to draft':'Back to corrections';
 $('reviewBack').setAttribute('aria-label',back);
 $('reviewBack').title=back;
 $('reviewCount').hidden=section!=='list';
 $('toggleFilters').hidden=section!=='list';
 $('resumeDraft').hidden=!draftEntries.length||readingDrafts;
 $('reviewBody').scrollTop=0;
 if(reveal)setPanel(reviewToggle,true);
 if(leavingTask&&page)setMarkupTool('pan');
 else if(page)syncPathHint();
 if(wasChat!==chat&&page){
  chatReview?.saveReview?.();
  renderOverlay();
 }
 scheduleMarkupControls();
}
function showDrawing(){
 $('chatReviewButton').disabled=false;
 layerToggle.disabled=!browserPDF;
 $('drawingPreparation').hidden=true;
 $('sheetFrame').hidden=false;
 $('pages').inert=$('reviewPanel').inert=false;
 for(const selector of ['.tool-rail','.page-controls','.view-controls','.history-controls'])document.querySelector(selector).hidden=false;
 const firstDrawing=panelToggles[0].disabled;
 for(const toggle of panelToggles)toggle.disabled=false;
 if(firstDrawing)initializePanels();
}
function showPreparation(message,total,prepared,failed=false){
 const status=$('preparationMessage'),progress=$('preparationProgress');
 $('drawingPreparation').querySelector('.paper-preview').hidden=failed;
 $('drawingPreparation').hidden=false;
 $('preparationTitle').textContent=failed?'PDF could not be opened':'Preparing PDF';
 if(status.textContent!==message)status.textContent=message;
 if(total>0){
  progress.max=total;
  progress.value=prepared;
 }else progress.removeAttribute('value');
 progress.hidden=failed;
 $('preparationRetry').hidden=!failed;
}
function hideDrawingForPreparation(){
 if(!$('layerPanel').hidden)setPanel($('togglePages'),true);
 setPanel(layerToggle,false);
 layerToggle.disabled=true;
 layers=null;
 customPdfLayers=false;
 sheetFrame.classList.remove('native-custom');
 $('compareDialog').close();
 $('sheetFrame').hidden=true;
 for(const selector of ['.tool-rail','.page-controls','.view-controls','.history-controls'])document.querySelector(selector).hidden=true;
 $('pages').inert=$('reviewPanel').inert=true;
 setReviewView('list');
 $('issueList').replaceChildren(workLoading('Loading markups'));
 $('markupProgress').hidden=$('markupEmpty').hidden=true;
 $('issueCount').textContent='';
 reviewToggle.disabled=true;
 clearDrawingRaster();
 previews?.abort();
 previewObserver?.disconnect();
 startThumbnails=null;
 sheetByNumber.clear();
 sheets=[];
 draftEntries=[];
 $('resumeDraft').hidden=true;
 sheetFrame.replaceChildren();
 $('pageList').replaceChildren(workLoading('Loading sheets'));
 $('searchResults').replaceChildren();
 page=manifest=currentSheet=stage=overlay=gesture=draft=activeDrafts=null;
 showPreparation('The drawing opens when every sheet is ready.');
}

function syncViewerControls(){
 scheduleMarkupControls();
 const canMarkUp=canCreateMarkup();
 $('addPin').disabled=!canMarkUp;
 $('markupMode').disabled=!canMarkUp||!!savingDrafts.size;
 $('taskGuide').hidden=$('markupMode').value!=='task';
 $('addPin').setAttribute('aria-pressed',String(markupTool==='pin'&&!measureMode));
 for(const button of toolButtons){
  const kind=button.dataset.tool;
  button.disabled=!['pan','select','pdf'].includes(kind)&&!canMarkUp;
  button.hidden=button.disabled;
  button.setAttribute('aria-pressed',String(kind===markupTool&&!measureMode));
 }
 const shapes=$('moreTools').parentElement;
 $('markupAvailability').hidden=canMarkUp;
 $('toolCatalog').hidden=!canMarkUp;
 for(const b of document.querySelectorAll('[data-shortcut]'))b.setAttribute('aria-pressed',String(b.dataset.shortcut===markupTool&&!measureMode));
 syncPathHint();
 const activeTool=toolButtons.find(button=>button.dataset.tool===markupTool);
 $('markupToolName').textContent=['pan','select','pdf'].includes(markupTool)||measureMode?'Markup':activeTool.getAttribute('aria-label');
 $('moreTools').dataset.active=!measureMode&&!!shapes.querySelector('[aria-pressed="true"]');
 $('measure').setAttribute('aria-pressed',String(measureMode==='measure'));
 $('undo').disabled=!activeDrafts?.undo.length||!!savingDrafts.size||!!gesture||!!pathDraft||historyLocked(activeDrafts.undo.at(-1));
 $('redo').disabled=!activeDrafts?.redo.length||!!savingDrafts.size||!!gesture||!!pathDraft||historyLocked(activeDrafts.redo.at(-1));
 $('undo').hidden=!canMarkUp;
 $('redo').hidden=!canMarkUp;
 view.dataset.cursor=measureMode?'crosshair':markupTool==='pan'?'grab':markupTool==='select'?'select':markupTool==='erase'?'erase':'crosshair';
 if(!page)return;
 $('pageNumber').textContent=page.page+' / '+manifest.pages.length;
 syncScaleStatus();
 $('previousPage').disabled=$('firstPage').disabled=page.page<=manifest.pages[0].page;
 $('nextPage').disabled=$('lastPage').disabled=page.page>=manifest.pages.at(-1).page;
}
function canCreateMarkup(){
 return !!page&&(!browserPDF||currentSheet.preparedImage?.ready||currentSheet.smallPreview)&&!!me&&!!doc;
}
function setMarkupTool(kind){
 if(!['pan','select','pdf'].includes(kind)&&!canCreateMarkup())return;
 if(kind==='dimension'&&!sheetScale()){openScale('dimension');return;}
 if(kind==='dimension')loadTicks();
 if(!['pan','select','pdf','erase'].includes(kind))loadPerformer(currentSheet);
 if(measureMode||measurement){
  measureMode=measurement=null;
  if(page)renderSheetOverlay(currentSheet);
  notify('');
 }
 picker.clear();
 if(kind==='pdf')notify('Click a PDF object or a sheet point to open it in Revit.');
 if(kind!=='emoji')pendingEmoji=null;
 if(kind!=='image')pendingMarkupImage=null;
 if(gesture&&!gesture.pan){gesture=null;if(page)renderSheetOverlay(currentSheet);}
 pendingCommand=null;
 const redraw=pathDraft||markupTool==='select'||kind==='select'||markupTool==='dimension'||kind==='dimension';
 pathDraft=null;
 if(kind!=='symbol')symbolTemplate=null;
 markupTool=kind;
 if(kind!=='select'){chosen=draft&&activeDrafts?.items.includes(draft)?[draft.id]:[];vertex=null;}
 if(kind==='select'&&activeDrafts)chosen=selectedIds(activeDrafts.items,chosen);
 if(redraw&&page)renderSheetOverlay(currentSheet);
 syncObjectPanel();
 syncViewerControls();
}
async function prepareMarkupImage(file){
 if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>8*1024**2){
  throw Error('Choose a PNG, JPEG or WebP image up to 8 MiB');
 }
 const source=await createImageBitmap(file);
 try{
  const canvas=el('canvas');
  for(const limit of [768,512,384]){
   const scale=Math.min(1,limit/Math.max(source.width,source.height));
   canvas.width=Math.max(1,Math.round(source.width*scale));
   canvas.height=Math.max(1,Math.round(source.height*scale));
   const context=canvas.getContext('2d',{alpha:false,willReadFrequently:true});
   context.fillStyle='#fff';
   context.fillRect(0,0,canvas.width,canvas.height);
   context.drawImage(source,0,0,canvas.width,canvas.height);
   const data=canvas.toDataURL('image/jpeg',.78).split(',')[1];
   if(data.length<=87384)return data;
  }
  throw Error('Could not prepare the image');
 }finally{source.close();}
}
$('markupImage').onchange=safe(async event=>{
 const file=event.target.files[0],sheet=currentSheet;
 event.target.value='';
 if(!file||!canCreateMarkup())return;
 const image=await prepareMarkupImage(file);
 if(currentSheet!==sheet||!canCreateMarkup())return;
 pendingMarkupImage=image;
 lastCommand={tool:'image'};
 setMarkupTool('image');
 notify('Drag to place the image');
});
function chooseMarkupTool(kind){
 if(kind==='emoji'){
  if(canCreateMarkup())reactions.pick(value=>{
   if(!canCreateMarkup())return;
   pendingEmoji=value;
   setMarkupTool('emoji');
  });
  return;
 }
 if(kind==='image'){
  if(canCreateMarkup())$('markupImage').click();
 }else{
  symbolTemplate=null;
  if(names[kind])lastCommand={tool:kind};
  setMarkupTool(kind);
 }
}
for(const button of toolButtons)button.onclick=()=>chooseMarkupTool(button.dataset.tool);
$('addPin').onclick=()=>{
 if(!canCreateMarkup())return;
 chooseMarkupTool(markupTool==='pin'&&!measureMode?'pan':'pin');
 if(compactLayout.matches)setPanel(reviewToggle,false);
 view.focus({preventScroll:true});
};
function drawTaskPin(){
 setMarkupTool('pin');
 if(compactLayout.matches)setPanel(reviewToggle,false);
 view.focus({preventScroll:true});
}
$('markupMode').onchange=()=>{
 if(activeDrafts){
  activeDrafts.pdf.mode=$('markupMode').value;
  saveSheetDrafts(activeDrafts);
  setMarkupTool('pan');
 }
 syncViewerControls();
};
$('makeTask').onclick=safe(()=>{
 if(!draft||draft.taskId||draft.editing?.standalone||!drawable(draft)||savingDrafts.size)return;
 if(pathDraft||gesture||measurement)throw Error('Finish drawing first.');
 updateDraftDetails();
 const {instruction,assignee,fromSheet,priority,due}=draft;
 draft.taskId=crypto.randomUUID();
 activeDrafts.tasks[draft.taskId]={instruction,assignee,fromSheet,priority,due,sourcePage:page.page,first:draft.id};
 selectDraft(draft);
 saveSheetDrafts(activeDrafts);
 drawTaskPin();
});
$('moreMarks').onclick=drawTaskPin;
$('taskDetails').onclick=()=>{
 if(!composingTask())return;
 setMarkupTool('pan');
 setPanel(reviewToggle,true);
 $('instruction').focus();
};
$('railWork').onclick=()=>$('myWork').click();
$('railSheets').onclick=()=>$('togglePages').click();
document.addEventListener('keydown',event=>{
 if(event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||!page||
  event.target.closest('input,select,textarea,[contenteditable],dialog,summary'))return;
 if(event.key==='Escape'&&pathDraft){event.stopImmediatePropagation();cancelPath();return;}
 if(event.key==='Enter'&&pathDraft){event.preventDefault();finishPath();return;}
 if(event.key==='Backspace'&&pathDraft){
  event.preventDefault();pathDraft.shape.points.pop();
  if(!pathDraft.shape.points.length)cancelPath();else{syncPathHint();renderDraftGesture();}
  return;
 }
 if(event.key.toLowerCase()==='g'&&canCreateMarkup()){event.preventDefault();runCommand('repeat');return;}
 if(event.key==='Delete'&&markupTool==='select'&&chosen.length&&reviewPanel.dataset.view==='draft'){
  event.preventDefault();runCommand('delete');return;
 }
 if(event.key==='Delete'&&markupTool==='select'&&reviewPanel.dataset.view==='detail'&&canDeleteMarkup(selected)){
  event.preventDefault();
  deleteSelectedMark(selected);
  return;
 }
 const tool=toolButtons.find(button=>button.getAttribute('aria-keyshortcuts')===event.key.toUpperCase());
 if(tool&&!tool.disabled){event.preventDefault();chooseMarkupTool(tool.dataset.tool);}
});

function openAdjacentPage(offset){
 const adjacent=sheets[currentSheet.index+offset];
 if(adjacent)return openPage(adjacent.number,true);
}
function updateBadge(id,label,count){
 const badge=$(id+'Count');
 badge.hidden=count===0;
 badge.textContent=count>99?'99+':count;
 const name=count?label+' ('+count+')':label;
 $(id).setAttribute('aria-label',name);
 $(id).title=name;
}

const disclosures=[...document.querySelectorAll('.disclosure')];
document.addEventListener('click',event=>{
 for(const entry of disclosures){
  if(!entry.open)continue;
  if(entry.contains(event.target)&&!event.target.closest('button, a[href]'))continue;
  if(entry.contains(document.activeElement))entry.querySelector('summary').focus();
  entry.open=false;
 }
});
document.addEventListener('keydown',event=>{
 if(event.key!=='Escape')return;
 const entry=disclosures.find(item=>item.open);
 if(!entry)return;
 event.preventDefault();
 event.stopImmediatePropagation();
 entry.open=false;
 entry.querySelector('summary').focus();
});
const catalogChecks=new Map();
const selectAllPdfs=$('catalogSelectAll'),moveSubmit=$('catalogMoveSubmit');
const catalogDragType='application/x-mgl-review-pdfs',moveLimit=100;
let draggedPdfs=null,movingPdfs=false;
function selectedPdfs(){
 return [...catalogChecks].filter(([check])=>check.checked).map(([,drawing])=>drawing);
}
function moveTargets(drawings){
 const project=drawings[0].erp_project;
 return folders.filter(folder=>folder.owner===me.id&&folder.erp_project===project&&
  drawings.every(d=>d.erp_project===project&&d.folder_id!==folder.id));
}
function syncCatalogSelection(){
 const selection=selectedPdfs(),hasSelection=selection.length>0;
 const sources=new Set([...catalogChecks.values()].map(d=>d.folder_id??d.erp_project));
 $('catalogMove').hidden=!catalogChecks.size;
 $('catalogSelectLabel').hidden=!hasSelection&&sources.size>1;
 let available=0;
 for(const [check,drawing] of catalogChecks){
  check.disabled=hasSelection&&(drawing.erp_project!==selection[0].erp_project||
   drawing.folder_id!==selection[0].folder_id||(!check.checked&&selection.length>=moveLimit));
  if(!check.disabled)available++;
 }
 selectAllPdfs.checked=hasSelection&&selection.length===available;
 selectAllPdfs.indeterminate=hasSelection&&!selectAllPdfs.checked;
 $('catalogMoveHint').hidden=hasSelection;
 $('catalogMoveHint').textContent=folderView?'Select PDFs to move them to another folder or the main list.':
  'Drag PDFs onto a folder or select them to move.';
 $('catalogSelected').textContent=hasSelection?selection.length+' selected':'';
 $('catalogClear').hidden=moveSubmit.hidden=!hasSelection;
}
selectAllPdfs.onchange=()=>{
 let count=0;
 for(const check of catalogChecks.keys())if(!check.disabled)check.checked=selectAllPdfs.checked&&++count<=moveLimit;
 if(count>moveLimit)notify('Select up to '+moveLimit+' PDFs per move.');
 syncCatalogSelection();
};
$('catalogClear').onclick=()=>{
 for(const check of catalogChecks.keys())check.checked=false;
 syncCatalogSelection();
 selectAllPdfs.focus();
};
moveSubmit.onclick=()=>catalogDialogs.askMove(selectedPdfs());
function refreshCatalog(result){
 docs=result.documents;
 folders=result.folders;
 if(!folderView)return renderCatalog();
 const current=folders.find(item=>item.id===folderView.id);
 showPdfView(false,current?null:'Folder',current);
}
async function movePdfs(drawings,folder){
 if(movingPdfs||!drawings.length||folder===undefined)return;
 const documents=drawings.map(d=>({id:d.id,version:d.version,from:d.folder_id??null}));
 movingPdfs=true;
 $('catalogTools').inert=$('catalogLibrary').inert=true;
 $('renameFolder').disabled=true;
 notify('Moving '+pdfCount(drawings.length)+'…');
 try{
  const result=await api('/documents/move',{method:'POST',body:{documents,folder:folder?.id??null}});
  refreshCatalog(result);
  notify('Moved '+pdfCount(drawings.length)+' to '+(folder?.title??'the main list'));
 }catch(error){notify(error.message);}
 finally{
  movingPdfs=false;
  $('catalogTools').inert=$('catalogLibrary').inert=false;
  $('renameFolder').disabled=false;
 }
}
function clearCatalogDrag(){
 draggedPdfs=null;
 document.querySelectorAll('.drop-ready').forEach(target=>target.classList.remove('drop-ready'));
}
window.addEventListener('dragend',clearCatalogDrag);
window.addEventListener('drop',clearCatalogDrag);
window.addEventListener('blur',clearCatalogDrag);
function catalogDropTarget(target,folder){
 const accepts=event=>draggedPdfs&&event.dataTransfer?.types.includes(catalogDragType)&&
  (folder?moveTargets(draggedPdfs).some(target=>target.id===folder.id):draggedPdfs.every(d=>d.folder_id));
 target.ondragover=event=>{
  if(!accepts(event))return;
  event.preventDefault();
  event.dataTransfer.dropEffect='move';
  target.classList.add('drop-ready');
 };
 target.ondragleave=event=>{
  if(!target.contains(event.relatedTarget))target.classList.remove('drop-ready');
 };
 target.ondrop=event=>{
  if(!accepts(event))return;
  event.preventDefault();
  movePdfs(draggedPdfs,folder);
 };
}
function enablePdfMove(item,link,drawing){
 const check=el('input'),label=el('label',null,'catalog-check');
 check.type='checkbox';
 check.setAttribute('aria-label','Select '+drawing.title);
 check.onchange=syncCatalogSelection;
 catalogChecks.set(check,drawing);
 label.append(check);
 item.prepend(label);
 link.draggable=true;
 link.title='Drag to a folder or click to open';
 link.ondragstart=event=>{
  if(movingPdfs||!event.dataTransfer){event.preventDefault();return;}
  draggedPdfs=check.checked?selectedPdfs():[drawing];
  event.dataTransfer.clearData();
  event.dataTransfer.setData(catalogDragType,'move');
  event.dataTransfer.effectAllowed='move';
 };
}
const catalogSort={key:null,descending:false};
const catalogMenu=createCatalogMenu({el,icon});
const catalogDialogs=createCatalogDialogs({$,el,icon,state:()=>({folders,documents:docs,projects:me.projectNames}),
 targets:moveTargets,move:movePdfs});
$('catalogColumns').onclick=event=>{
 const key=event.target.closest('button')?.dataset.sort;
 if(!key)return;
 // Dates and sizes start with the newest and the largest.
 catalogSort.descending=(catalogSort.key??'name')===key?!catalogSort.descending:key==='modified'||key==='bytes';
 catalogSort.key=key;
 renderCatalog();
};
function showCatalogSort(){
 for(const button of $('catalogColumns').querySelectorAll('button')){
  const active=button.dataset.sort===(catalogSort.key??'name');
  if(active)button.dataset.order=catalogSort.descending?'descending':'ascending';
  else delete button.dataset.order;
  button.setAttribute('aria-label','Sort by '+button.textContent.toLocaleLowerCase()+(active?', '+button.dataset.order:''));
 }
}
// Null means allowed. Text explains why the action is unavailable.
function renameLimit(record){return record.owner===me.id?null:'Only '+(record.owner_name??'the owner')+' can rename this.';}
function moveLimitFor(record){
 const parent=folders.find(folder=>folder.id===record.folder_id);
 if(record.folder_id)return parent?.owner===me.id?null:'Only '+(parent?.owner_name??'the folder owner')+' can move PDFs out of this folder.';
 return moveTargets([record]).length?null:'Create your own folder in this project first.';
}
function catalogMenuGroups(record,type,path){
 const file=type==='file',manages=me.role==='reviewer'&&Number.isSafeInteger(record.version);
 const chosen=file?selectedPdfs():[];
 if(chosen.length>1&&chosen.includes(record)){
  return [[{label:'Move '+chosen.length+' PDFs…',glyph:'folder',run:()=>catalogDialogs.askMove(chosen)}]];
 }
 const share=file?projectPath(record.id):folderPath(record.id);
 const open=[{label:'Open',glyph:type,href:path,newTab:embeddedProject&&file}];
 if(!embeddedProject)open.push({label:'Open in new tab',glyph:'link',href:path,newTab:true});
 // The frame has no sign-in cookie, so its download starts in the full workspace.
 if(file&&record.revision)open.push(embeddedProject?{label:'Download',glyph:'download',href:path+'?download=1',newTab:true}:
  {label:'Download',glyph:'download',href:originalPath(record.revision),download:record.title+'.pdf'});
 const change=[];
 if(manages)change.push({label:'Rename',glyph:'pen',reason:renameLimit(record),run:()=>openFolderForm(record,type)});
 if(manages&&file&&folderCreateAvailable){
  change.push({label:'Move to…',glyph:'folder',reason:moveLimitFor(record),run:()=>catalogDialogs.askMove([record])});
 }
 change.push({label:'Share',glyph:'user',run:()=>catalogDialogs.share(record,type,share)});
 const remove=!embeddedProject&&manages&&(file||record.owner===me.id)?[{label:'Delete',glyph:'trash',danger:true,
  reason:record.owner===me.id?null:'Only the PDF creator can delete this PDF.',
  run:()=>confirmCatalogDeletion(file?'PDF':'folder',record)}]:[];
 return [open,change,[{label:'Details',glyph:'info',run:()=>catalogDialogs.details(record,type)}],remove];
}
function renderCatalog(){
 const status=$('catalogStatus');
 catalogMenu.close();
 showCatalogSort();
 $('catalogSearch').parentElement.hidden=$('catalogLibrary').hidden=!(docs.length||folders.length);
 status.hidden=!docs.some(drawing=>drawing.review?.total);
 if(status.hidden)status.value='all';
 catalogChecks.clear();
 clearCatalogDrag();
 const search=$('catalogSearch').value.trim().toLocaleLowerCase();
 const filtering=status.value!=='all';
 $('clearCatalog').hidden=!search&&!filtering;
 const matches=(...names)=>!search||names.some(value=>value?.toLocaleLowerCase().includes(search));
 const folderById=new Map(folders.map(folder=>[folder.id,folder]));
 const counts=new Map();
 for(const drawing of docs)if(drawing.folder_id)counts.set(drawing.folder_id,(counts.get(drawing.folder_id)??0)+1);
 const inProject=item=>!catalogProjectKey||item.erp_project===catalogProjectKey;
 const entries=folderView||filtering?[]:sortRecords(withFolderDates(folders,docs),catalogSort).filter(folder=>inProject(folder)&&matches(folder.title,me.projectNames?.[folder.erp_project])).map(folder=>{
  const detail=[!catalogProjectKey&&me.projectNames?.[folder.erp_project],pdfCount(counts.get(folder.id)??0)].filter(Boolean).join(' · ');
  return catalogRow((embeddedProject?catalogProjectPath:'')+folderPath(folder.id),'folder',folder,detail);
 });
 const shownFolders=entries.length;
 for(const drawing of sortRecords(docs,catalogSort)){
  if(!inProject(drawing))continue;
  if(folderView?drawing.folder_id!==folderView.id:drawing.folder_id&&!search&&!filtering)continue;
  if(filtering){
   const review=drawing.review;
   if(!review?.total)continue;
   if(status.value==='pending'&&review.clear+review.issues>=review.total)continue;
   if(status.value==='clear'&&review.clear!==review.total)continue;
   if(status.value==='issues'&&!review.issues)continue;
  }
  const project=me.projectNames?.[drawing.erp_project];
  const folderTitle=folderById.get(drawing.folder_id)?.title;
  if(!matches(drawing.title,project,folderTitle))continue;
  const detail=folderView?null:[folderTitle,!catalogProjectKey&&project].filter(value=>value&&value!==drawing.title).join(' · ');
  entries.push(catalogRow(projectPath(drawing.id),'file',drawing,detail));
 }
 $('catalogList').replaceChildren(...entries);
 $('catalogColumns').hidden=!entries.length;
 if(folderView?.owner===me.id)catalogDropTarget($('folderHome'),null);
 syncCatalogSelection();
 const summary=[shownFolders?shownFolders+(shownFolders===1?' folder':' folders'):null,pdfCount(entries.length-shownFolders)];
 $('catalogCount').textContent=summary.filter(Boolean).join(' · ');
 $('catalogEmpty').textContent=entries.length?'':filtering?'No PDFs match these filters.':search?'No PDFs match your search.':'No PDFs are available yet.';
}
function pdfCount(count){return count+(count===1?' PDF':' PDFs');}
function catalogRow(path,type,record,detail){
 const {title}=record;
 const item=el('li'),link=el('a',null,'catalog-link'),label=el('span',null,'catalog-name');
 item.dataset.kind=type;
 link.href=path;
 if(embeddedProject&&type==='file'){
  link.target='_blank';
  link.rel='noopener noreferrer';
 }
 const name=el('span',null,'catalog-title');
 name.append(el('strong',title));
 if(type==='file'&&record.pdf_version>0)name.append(el('span','V'+record.pdf_version,'pdf-version'));
 label.append(name);
 if(detail)label.append(el('small',detail));
 if(type==='file')catalogReview(link,label,record.review);
 link.append(icon(type),label,catalogCells(el,record));
 item.append(link);
 if(type==='file'&&!embeddedProject){
  const replace=action(null,()=>showUpload({drawing:record}),'catalog-replace');
  replace.append(icon('upload'),el('span','Replace PDF'));
  replace.title='Replace PDF';
  replace.setAttribute('aria-label','Replace PDF · '+title);
  item.append(replace);
 }
 if(me.role==='reviewer'&&Number.isSafeInteger(record.version)){
  if(type==='folder'&&record.owner===me.id)catalogDropTarget(link,record);
  if(type==='file'&&folderCreateAvailable&&!moveLimitFor(record))enablePdfMove(item,link,record);
 }
 const actions='Actions for '+title;
 const more=setIcon(el('button',null,'icon-button catalog-more'),'more',actions);
 more.type='button';
 more.title='More actions';
 more.setAttribute('aria-haspopup','menu');
 more.setAttribute('aria-expanded','false');
 more.onclick=()=>catalogMenu.open(more,catalogMenuGroups(record,type,path),actions);
 item.oncontextmenu=event=>{
  event.preventDefault();
  catalogMenu.open(link,catalogMenuGroups(record,type,path),actions,{x:event.clientX,y:event.clientY});
 };
 item.append(more);
 return item;
}

const catalogDelete=$('catalogDeleteDialog');
function confirmCatalogDeletion(kind,record){
 const folder=kind==='folder',label='Delete '+kind;
 $('catalogDeleteTitle').textContent=label+'?';
 $('catalogDeleteName').textContent=record.title;
 $('catalogDeleteNote').textContent=folder
  ?'All PDFs in this folder will stay in the project and appear in the main list.'
  :'Everyone will lose access to this PDF, its revisions and corrections. The original and review history will be retained.';
 $('catalogDeleteError').textContent='';
 $('catalogDeleteSubmit').textContent=label;
 $('catalogDeleteForm').onsubmit=async event=>{
  event.preventDefault();
  if($('catalogDeleteSubmit').disabled)return;
  const controls=catalogDelete.querySelectorAll('button');
  for(const button of controls)button.disabled=true;
  try{
   await api((folder?'/folders/':'/documents/')+record.id,{method:'DELETE',body:{version:record.version}});
   if(folder){
    folders=folders.filter(f=>f.id!==record.id);
    for(const drawing of docs)if(drawing.folder_id===record.id)drawing.folder_id=null;
   }else{
    docs=docs.filter(d=>d.id!==record.id);
    options($('documents'),docs.map(d=>[d.id,d.title]));
    scheduleCounters();
   }
   catalogDelete.close();
   renderCatalog();
   $('catalogSearch').focus();
   notify(kind+' deleted');
  }catch(error){$('catalogDeleteError').textContent=error.message;}
  finally{for(const button of controls)button.disabled=false;}
 };
 catalogDelete.showModal();
}
catalogDelete.oncancel=event=>{if($('catalogDeleteSubmit').disabled)event.preventDefault();};
function showPdfView(viewer,unavailable=null,folder=null){
 $('catalogTools').hidden=Boolean(unavailable);
 $('catalogReviewers').hidden=viewer||Boolean(unavailable||embeddedProject);
 $('catalog').hidden=viewer;
 $('drawingLayout').hidden=$('documentControls').hidden=$('catalogBack').hidden=!viewer;
 $('collaborators').hidden=!viewer||(browserPDF&&!live.enabled);
 $('upload').hidden=!viewer;
 $('newFolder').hidden=viewer||Boolean(unavailable||folder)||!folderCreateAvailable||me.role!=='reviewer';
 $('renameFolder').hidden=viewer||Boolean(unavailable)||me.role!=='reviewer'||
  folder?.owner!==me.id||!Number.isSafeInteger(folder?.version);
 $('catalogUpload').hidden=viewer||Boolean(unavailable)||me.role!=='reviewer'||Boolean(folder&&folder.owner!==me.id);
 $('catalogProjectLabel').hidden=viewer||Boolean(unavailable||reviewProject||folder)||!me.projects;
 $('catalogUpload').querySelector('span').textContent=browserPDF?'Upload PDFs':'Upload PDF';
 if(viewer)return;
 folderView=folder;
 $('folderHome').hidden=Boolean(unavailable)||(!folder&&Boolean(embeddedProject))||(!folder&&!reviewProject);
 const parentProject=folder?.erp_project?.slice(4);
 $('folderHome').href=folder?(embeddedProject?catalogProjectPath:parentProject?reviewProjectPath(parentProject):'/'):'/';
 const title=unavailable?unavailable+' unavailable':folder?.title??me.projectNames?.[catalogProjectKey]??'Review PDFs';
 $('catalogTitle').textContent=title;
 document.title=title+' · '+appName;
 $('catalogErrorBack').hidden=!unavailable||Boolean(embeddedProject&&!embeddedFolder);
 $('catalogErrorBack').href=embeddedProject?catalogProjectPath:'/';
 if(unavailable){
  $('catalogLibrary').hidden=$('catalogUpload').hidden=true;
  $('catalogEmpty').textContent='This '+unavailable.toLocaleLowerCase()+' is unavailable or you no longer have access.';
 }
 else renderCatalog();
}
$('catalogSearch').oninput=renderCatalog;
$('catalogStatus').onchange=renderCatalog;
$('clearCatalog').onclick=()=>{
 $('catalogSearch').value='';
 $('catalogStatus').value='all';
 renderCatalog();
 $('catalogSearch').focus();
};
document.addEventListener('keydown',event=>{
 if(event.key!=='/'||event.defaultPrevented||event.isComposing||event.ctrlKey||event.metaKey||event.altKey||
    event.target.closest('input,select,textarea,[contenteditable],dialog')||document.querySelector('dialog[open],.disclosure[open]'))return;
 const field=$('catalog').hidden?$('search'):$('catalogSearch');
 if(field===$('search')&&page&&!$('togglePages').disabled)setPanel($('togglePages'),true);
 if(!field.getClientRects().length||field.closest('[inert]'))return;
 event.preventDefault();
 field.focus();
 field.select();
});
$('catalogUpload').onclick=()=>browserPDF?showBatchUpload():showUpload();
$('catalogProject').onchange=()=>{
 const project=$('catalogProject').value;
 if(project)location.assign(reviewProjectPath(project.slice(4)));
};
window.addEventListener('popstate',()=>{if(activePath!==location.pathname)location.reload();});

async function boot(){
 const url=new URL(location.href);
 const download=url.searchParams.get('download')==='1';
 url.searchParams.delete('download');
 const link=embeddedProject?null:url.searchParams.get('issue');
 const requested=projectRoute.exec(url.pathname)?.[1];
 const requestedFolder=embeddedFolder??folderRoute.exec(url.pathname)?.[1];
 const query=new URLSearchParams();
 if(requested)query.set('document',requested);
 if(link)query.set('issue',link);
 if(query.size)query.set('open','1');
 const [initial,linked]=await Promise.all([
  api(browserPDF&&query.size?'/bootstrap?'+query:'/bootstrap'),
  !browserPDF&&link?api('/issues/'+encodeURIComponent(link)).catch(e=>({error:e.message})):null
 ]);
 ({me,employees,documents:docs}=initial);
 setupDarkDrawing();
 loadQuickComments();
 folderCreateAvailable=Array.isArray(initial.folders);
 folders=initial.folders??[];
 options($('catalogProject'),[['','All projects'],...Object.keys(me.projects??{}).map(id=>[id,me.projectNames?.[id]??id])]);
 const target=initial.linked??linked;
 const id=requested??target?.document_id;
 options($('employeeFilter'),[['all','All employees'],...employees.filter(canReceiveCorrection).map(person=>[person.id,person.name])]);
 options($('documents'),docs.map(d=>[d.id,d.title]),id);
 $('identity').textContent=me.name+' · '+me.role;
 $('initials').textContent=me.name.trim().split(/\s+/).slice(0,2).map(word=>Array.from(word)[0]).join('').toUpperCase();
 personalMarkups=me.role==='employee';
 live.enabled=!embeddedProject&&Boolean(initial.live);
 $('bootScreen').hidden=$('login').hidden=true;
 $('app').hidden=false;
 if(!embeddedProject){
  refreshInbox().catch(()=>{});
  refreshWork().catch(()=>{});
 }
 if(!id||!docs.some(drawing=>drawing.id===id)){
  const folder=folders.find(item=>item.id===requestedFolder)??null;
  let unavailable=null;
  if(url.pathname.startsWith('/projects/'))unavailable='PDF';
  else if((url.pathname.startsWith('/folders/')||embeddedFolder)&&!folder)unavailable='Folder';
  else if(catalogProjectKey&&!Object.hasOwn(me.projects??{},catalogProjectKey))unavailable='Project';
  showPdfView(false,unavailable,folder);
  if(browserPDF&&folder?.owner===me.id&&url.searchParams.get('upload')==='1'){
   url.searchParams.delete('upload');
   history.replaceState(null,'',url);
   showBatchUpload();
  }
 }else{
  const correction=target?.document_id===id?target:null;
  url.pathname=activePath=projectPath(id);
  history.replaceState(null,'',url);
  const snapshot=initial.documentId===id?initial.workspace:undefined;
  const opened=await openDocument(id,correction?.revision_id,correction?.page,undefined,snapshot);
  if(opened&&correction)showIssue(correction);
 }
 if(link&&(!target?.document_id||target.document_id!==id))notify(target?.error??'Correction not found');
 const wanted=download&&docs.find(drawing=>drawing.id===requested);
 if(wanted?.revision){
  const file=el('a');
  file.href=originalPath(wanted.revision);
  file.download=wanted.title+'.pdf';
  file.click();
 }
}
$('loginForm').onsubmit=async e=>{e.preventDefault();try{await api('/login',{method:'POST',body:{id:$('account').value,token:$('token').value}});$('token').value='';await boot();}catch(e){$('loginError').textContent=e.message;}};
$('logout').onclick=safe(async()=>{
 smartSync.stop();
 await api('/logout',{method:'POST'});
 // Drawings kept on this computer belong to the signed-in member.
 await import('./pdf-cache.mjs').then(cache=>cache.clearPDFCache()).catch(()=>{});
 for(const kind of ['sessionStorage','localStorage']){
  try{
   const storage=window[kind];
   for(const key of Object.keys(storage)){
    if(key.startsWith(chatDraftPrefix(me.id))||kind==='sessionStorage'&&
       (key.startsWith('mgl-draft:')||key.startsWith('mgl-tasks:')))storage.removeItem(key);
   }
  }catch{}
 }
 location.replace('/');
});
function setRevisions(items,current){
 revisions=items.map((r,index)=>({...r,pdf_version:r.pdf_version??items.length-index}));
 options($('revisions'),revisions.map(r=>[r.id,'V'+r.pdf_version]),current);
 $('compare').disabled=revisions.length<2;
 if($('uploadDialog').open&&!$('uploadSubmit').disabled)uploadMode();
}
async function loadDocuments(preferred,preferredRev,file){
 docs=await api('/documents');
 if(!docs.some(drawing=>drawing.id===preferred))throw Error('The uploaded PDF is unavailable');
 options($('documents'),docs.map(d=>[d.id,d.title]),preferred);
 return openDocument(preferred,preferredRev,undefined,file);
}
async function openDocument(id,preferredRev,preferredPage,file,prepared){
 splitView.close();
 sheetReviews.reset();
 chatReview?.reset();
 $('chatReviewButton').disabled=true;
 const nextDoc=docs.find(d=>d.id===id);
 if(!nextDoc)return false;
 const request=++navigation;revisionLoad++;live.close();reactions.reset();
 const path=projectPath(id);
 if(location.pathname!==path){
  history.pushState(null,'',path);
  activePath=path;
 }
 $('documents').value=id;
 const parent=folders.find(folder=>folder.id===nextDoc.folder_id);
 $('catalogBack').href=parent?folderPath(parent.id):'/';
 $('catalogBack').textContent=parent?'Back to folder':'All PDFs';
 document.title=nextDoc.title+' · '+appName;
 $('upload').disabled=true;
 showPdfView(true);
 if(browserPDF){
  revisionOpening?.abort();
  revisionOpening=new AbortController();
  hideDrawingForPreparation();
  $('revisions').disabled=true;
 }
 let snapshot;
 try{
  const path='/documents/'+id+'/workspace'+(preferredRev?'?revision='+encodeURIComponent(preferredRev):'');
  snapshot=prepared??await (browserPDF?preparationRequest(path,revisionOpening.signal):api(path));
 }catch(error){
  if(request!==navigation)return false;
  if(browserPDF){
   showPreparation(error.message,0,0,true);
   $('preparationRetry').onclick=()=>openDocument(id,preferredRev,preferredPage,file);
   return false;
  }
  throw error;
 }
 if(request!==navigation)return false;
 doc=nextDoc;members=snapshot.members;issues=[...snapshot.issues,...(snapshot.markups??[])];
 setRevisions(snapshot.revisions,snapshot.revision);
 $('revisions').hidden=false;
 $('revisions').disabled=false;
 $('upload').disabled=false;const opened=await openRevision(snapshot.revision,preferredPage,snapshot.manifest,
  snapshot.revision===preferredRev?file:undefined);if(request!==navigation||!opened)return false;live.open(id,snapshot.seq);return true;
}
let previews,previewObserver,startThumbnails,revisionOpening;
function delayPreparation(signal,ms=3000){
 signal.throwIfAborted();
 return new Promise((resolve,reject)=>{
  const abort=()=>{clearTimeout(timer);reject(signal.reason);};
  const timer=setTimeout(()=>{
   signal.removeEventListener('abort',abort);
   resolve();
  },ms);
  signal.addEventListener('abort',abort,{once:true});
 });
}
function timePreparation(signal,ms){
 return AbortSignal.any([signal,AbortSignal.timeout(ms)]);
}
async function preparationRequest(path,signal,method){
 let delay=1000;
 for(;;){
  signal.throwIfAborted();
  try{return await api(path,{method,signal:timePreparation(signal,15000)});}
  catch(error){
   signal.throwIfAborted();
   if(!(error instanceof TypeError||error instanceof SyntaxError||error.name==='TimeoutError'||error.status===429||error.status>=500))throw error;
   await delayPreparation(signal,delay);
   delay=Math.min(delay*2,10000);
  }
 }
}
// Sheet overviews are rendered once, on the computer of the first member who
// opens a new revision (normally the uploader, during the upload itself), and
// shared with everyone through storage. No server-side renderer is involved.
async function waitForPreparedRevision(id,initial,file,signal,progress=()=>{}){
 const path='/revisions/'+id;
 const stored=initial??await preparationRequest(path+'/manifest',signal);
 const total=stored.total_pages,count=stored.prepared_pages?.length??0;
 if(total>0&&count>=total)return stored;
 progress(total,count);
 const [pdf,{publishSheets}]=await Promise.all([pdfRenderer(),import('./sheet-publish.mjs')]);
 await publishSheets({pdf,api,revision:id,stored,file,signal,progress:(ready,all)=>progress(all,ready),
  refresh:()=>preparationRequest(path+'/manifest',signal)});
 return preparationRequest(path+'/manifest',signal);
}
// Comparison views read a second revision while another one is open. They
// never prepare it: the renderer keeps exactly one active PDF.
async function preparedRevision(id,signal,progress=()=>{}){
 const stored=await preparationRequest('/revisions/'+id+'/manifest',signal);
 const total=stored.total_pages,count=stored.prepared_pages?.length??0;
 progress(total,count);
 if(total>0&&count>=total)return stored;
 throw Error('This PDF version is not prepared yet. Open it once to prepare its sheets.');
}
async function loadReadyDrawing(id,preferredPage,initial,file,signal){
 const stored=await waitForPreparedRevision(id,initial,file,signal,(total,count)=>{
  showPreparation('Preparing sheets on this computer: '+count+' of '+total+' ready',total,count);
 });
 const first=Number.isInteger(preferredPage)&&preferredPage>=1&&preferredPage<=stored.total_pages?preferredPage:1;
 showPreparation('Opening the prepared drawing…',stored.total_pages,stored.total_pages);
 const image=newPreparedImage(true);
 // Fetch the renderer in parallel with the opening image. Retry imports below.
 void pdfRenderer().catch(()=>{});
 await loadPreparedImageWithRetry(image,preparedUrl(id,first,'fit'),signal);
 for(;;){
  signal.throwIfAborted();
  try{
   const [pdf,{createLayers}]=await Promise.all([pdfRenderer(),import('./layer-panel.mjs')]);
   signal.throwIfAborted();
   return {next:await pdf.manifest(id,stored,file),image,createLayers,pdf};
  }catch(error){
   signal.throwIfAborted();
   if(!(error instanceof TypeError))throw error;
   await delayPreparation(signal);
  }
 }
}
async function openRevision(id,preferredPage,prepared,file){
 $('scaleDialog').close();
 measureMode=measurement=null;
 splitView.close();
 sheetReviews.reset();
 chatReview?.reset();
 $('chatReviewButton').disabled=true;
 const request=++revisionLoad,nav=navigation;
 const saved=readChatDraft(id);
 const firstPage=preferredPage??saved?.editor;
 let next,image,createLayers,pdf;
 if(browserPDF){
  revisionOpening?.abort();
  revisionOpening=new AbortController();
  hideDrawingForPreparation();
  const {signal}=revisionOpening;
  try{
   ({next,image,createLayers,pdf}=await loadReadyDrawing(id,firstPage,prepared,file,signal));
  }catch(error){
   if(signal.aborted)return false;
   showPreparation(error.message,0,0,true);
   $('preparationRetry').onclick=()=>openRevision(id,preferredPage,undefined,file);
   return false;
  }
 }else next=prepared??await api('/revisions/'+id+'/manifest');
 if(request!==revisionLoad||nav!==navigation)return false;
 rev=id;page=null;manifest=next;
 scales=scaleStore(me.id,rev);
 reactions.reset(rev);
 if(browserPDF)layers=createLayers({id,initial:next.layers,owner:me.role==='reviewer'&&me.id===doc.owner,
  api,pdf,icon,signal:revisionOpening.signal,objects:layerObjects,apply:applyAssignments,redraw:redrawPDFLayers,
  repaint:()=>{
   renderOverlay();syncAssignSubmit();syncViewerControls();
   if(reviewPanel.dataset.view==='list')renderList();
   if(selected&&reviewPanel.dataset.view==='detail'&&!$('detail').contains(document.activeElement))renderDetail();
  },
  output:async options=>{
   const {outputLayers}=await import('./layer-output.mjs');
   options.signal.throwIfAborted();
   return outputLayers({...options,pdf,id,manifest:next,title:doc.title,shapeElement});
  }});
 const first=manifest.pages.find(p=>p.page===firstPage)??manifest.pages[0];
 mountSheets(first);
 if(image){
  const sheet=sheetByNumber.get(first.page);
  sheet.preparedImage={image,abort:new AbortController(),ready:true};
  sheet.stage.removeAttribute('aria-busy');
  image.style.visibility='visible';
  sheet.tiles.append(image);
 }
 $('original').href='/api/revisions/'+id+'/original';
 if(browserPDF)$('export').hidden=true;
 else{$('export').href='/api/revisions/'+id+'/export';$('export').removeAttribute('aria-disabled');}
 $('compare').disabled=revisions.length<2;$('measure').disabled=false;$('calibrate').disabled=false;
 selected=null;draft=null;activeDrafts=null;
 syncAssignSubmit();$('detail').replaceChildren();
 setMarkupTool('pan');
 setReviewView('list');
 const list=$('pageList');list.replaceChildren();$('searchResults').replaceChildren();
 $('search').value='';
 $('search').placeholder=Object.keys(manifest.sheet_names??{}).length?'Sheet or text':'Find text';
 previews?.abort();previewObserver?.disconnect();startThumbnails=null;
 if(browserPDF){
  previews=new AbortController();
  const signal=previews.signal;
  previewObserver=new IntersectionObserver(entries=>{
   if(signal.aborted)return;
   for(const entry of entries){
    const image=entry.target;
    const sheet=sheetByNumber.get(Number(image.closest('[data-page]')?.dataset.page));
    if(!sheet)continue;
    sheet.inSidebar=entry.isIntersecting;
    if(entry.isIntersecting)requestThumbnail(sheet);
    else if(!visibleSheets.has(sheet))cancelThumbnail(sheet);
   }
  },{root:$('pages')});
  const observer=previewObserver;
  startThumbnails=()=>{
   startThumbnails=null;
   setTimeout(()=>{
    if(!signal.aborted)for(const image of list.querySelectorAll('img'))observer.observe(image);
   },250);
  };
 }
 for(const sheet of sheets){
   const label=manifest.sheet_names?.[sheet.number];
   const button=action(label?null:String(sheet.number),()=>openPage(sheet.number,true));
   sheet.caption=['Sheet '+sheet.number,label?.number,label?.title].filter(Boolean).join(' · ');
   button.setAttribute('aria-label',sheet.caption);
   if(label){
    const caption=el('span',null,'sheet-caption');
    caption.append(el('strong',label.number),el('span',String(sheet.number),'sheet-index'));
    if(label.title)caption.append(el('span',label.title,'sheet-title'));
    caption.title=sheet.caption;
    button.append(caption);
   }
  const image=el('img');image.loading='lazy';image.decoding='async';image.fetchPriority='low';image.alt='';
   const preview=el('span',null,'sheet-preview');
   preview.append(image);
   button.prepend(preview);button.dataset.page=sheet.number;list.append(button);
   sheet.button=button;
   layoutSheet(sheet);
   if(!browserPDF)image.src=previewUrl(id,sheet.number);
 }
 sheetReviews.open(id,sheets);
 showDrawing();
 renderList();
 activateSheet(sheetByNumber.get(first.page));
 fit();
 if(saved)void openChatReview(saved,!preferredPage).catch(error=>notify(error.message));
 return true;
}
function previewUrl(r,p,size=320){return `/api/revisions/${r}/preview/${p}/${size}.png`;}
function preparedUrl(revision,number,kind){return `/api/revisions/${revision}/prepared/${number}/${kind}.png`;}
async function loadPreparedImage(image,url,signal){
 signal.throwIfAborted();
 const abort=()=>{if(image.getAttribute('src')===url)image.removeAttribute('src');};
 signal.addEventListener('abort',abort,{once:true});
 try{
  image.loading='eager';
  image.src=url;
  await image.decode();
  signal.throwIfAborted();
 }finally{signal.removeEventListener('abort',abort);}
}
async function loadPreparedImageWithRetry(image,url,signal){
 let delay=1000;
 for(;;){
  signal.throwIfAborted();
  try{
   await loadPreparedImage(image,url,timePreparation(signal,10000));
   return;
  }catch(error){
   signal.throwIfAborted();
   image.removeAttribute('src');
   await delayPreparation(signal,delay);
   delay=Math.min(delay*2,10000);
  }
 }
}
function cancelThumbnail(sheet){
 sheet.thumbJob?.abort();
 sheet.thumbJob=null;
}
function requestThumbnail(sheet){
 if(!sheet.spec?.prepared||sheet.thumbJob||sheet.thumbReady||sheet.thumbFailed)return;
 const image=sheet.button.querySelector('img');
 const job=sheet.thumbJob=new AbortController();
 const signal=AbortSignal.any([previews.signal,job.signal]);
 loadPreparedImage(image,preparedUrl(rev,sheet.number,'thumb'),timePreparation(signal,10000)).then(()=>{
  if(signal.aborted)return;
  sheet.thumbReady=true;
  previewObserver.unobserve(image);
 }).catch(()=>{
  if(!signal.aborted)sheet.thumbFailed=true;
 }).finally(()=>{
  if(sheet.thumbJob!==job)return;
  sheet.thumbJob=null;
  if(visibleSheets.has(sheet)&&!sheet.preparedImage?.ready)schedule();
 });
}
// The server's thumbnail is at most 192 px on the long edge. Reuse the
// sidebar decode at overview scale, then keep it under the fit image on zoom.
function thumbnailFits(sheet,desired){
 return !customPdfLayers&&!sheet.thumbFailed&&Math.max(sheet.spec.width,sheet.spec.height)*desired<=192;
}
function useSmallPreview(sheet,desired){
 if(sheet.preparedImage?.ready||!thumbnailFits(sheet,desired))return false;
 if(!sheet.thumbReady){
  requestThumbnail(sheet);
  return true;
 }
 if(!sheet.smallPreview){
  const image=sheet.button.querySelector('img'),canvas=el('canvas',null,'prepared-sheet');
  canvas.width=image.naturalWidth;
  canvas.height=image.naturalHeight;
  const context=canvas.getContext('2d');
  if(!context)return false;
  context.drawImage(image,0,0);
  sheet.smallPreview=canvas;
  sheet.tiles.prepend(canvas);
  sheet.stage.removeAttribute('aria-busy');
  if(sheet===currentSheet)syncViewerControls();
 }
 finishSheetOpening(sheet);
 return true;
}
function releaseSmallPreview(sheet){
 if(!sheet.smallPreview)return;
 sheet.smallPreview.remove();
 sheet.smallPreview.width=sheet.smallPreview.height=0;
 sheet.smallPreview=null;
 if(!sheet.preparedImage?.ready)sheet.stage.setAttribute('aria-busy','true');
}
// Viewer turns are relative to the PDF's own CropBox and rotation.
const rotationKey=id=>'mgl-review:sheet-rotations:'+me.id+':'+id;
function savedRotations(id){
 try{
  const saved=JSON.parse(localStorage.getItem(rotationKey(id)));
  if(saved&&typeof saved==='object'&&!Array.isArray(saved))return saved;
 }catch{}
 return {};
}
function savedAngle(angles,number){
 const value=angles[number];
 return [90,180,270].includes(value)?value:0;
}
function mountSheets(first){
 cancelWheelZoom();
 resumeDetail(false);
 clearDrawingRaster();
 const angles=savedRotations(rev);
 currentSheet=stage=overlay=null;
 gesture=null;
 estimatedSize=first;
 sheets=manifest.pages.map((spec,index)=>{
  const stage=el('div',null,'sheet-stage');
  const face=el('div',null,'sheet-face');
  const paper=el('div',null,'sheet-paper');
  const tiles=el('div',null,'sheet-tiles');
  const overlay=svg('svg',{class:'sheet-overlay'});
  stage.dataset.sheet=spec.page;
  if(browserPDF)stage.setAttribute('aria-busy','true');
  stage.hidden=singlePage&&spec.page!==first.page;
  paper.append(tiles,overlay);
  face.append(paper);
  stage.append(face);
  return {index,number:spec.page,rotation:savedAngle(angles,spec.page),spec:spec.levels?spec:null,stage,face,paper,tiles,overlay,active:new Map()};
 });
 sheetByNumber=new Map(sheets.map(sheet=>[sheet.number,sheet]));
 sheetFrame.replaceChildren(...sheets.map(sheet=>sheet.stage));
}
function clearRasterCaches(){
 for(const cache of rasterCaches){
  for(const tile of cache.tiles.values())releaseTile(tile);
  cache.tiles.clear();
  cache.bytes=0;
 }
}
function layoutSheet(sheet){
 const {rotation}=sheet;
 const {width,height}=sheet.spec??estimatedSize;
 const [sw,sh]=dimensions(width,height,rotation);
 const [tx,ty]=forward(0,0,width,height,rotation);
 const style=sheet.stage.style;
 style.setProperty('--sheet-rotation',rotation+'deg');
 sheet.button.style.setProperty('--sheet-rotation',rotation+'deg');
 sheet.button.classList.toggle('sideways',rotation%180!==0);
 style.setProperty('--stage-width',sw+'px');
 style.setProperty('--stage-height',sh+'px');
 style.setProperty('--sheet-width',width+'px');
 style.setProperty('--sheet-height',height+'px');
 style.setProperty('--sheet-offset-x',tx+'px');
 style.setProperty('--sheet-offset-y',ty+'px');
}
function layoutSheets(){
 sheetFrame.style.setProperty('--sheet-zoom',zoom);
 scheduleMarkupControls();
 for(const sheet of visibleSheets){
  for(const note of sheet.overlay.querySelectorAll('.markup-note'))note.positionNote(zoom,sheet.rotation);
  for(const badge of sheet.overlay.querySelectorAll('.correction-number'))badge.positionNumber(zoom,sheet.rotation);
  for(const note of sheet.overlay.querySelectorAll('.cloud-comment'))note.positionComment(zoom,sheet.rotation);
 }
 $('zoomLevel').textContent=Math.round(zoom*100)+'%';
}
function firstSheetAt(y){
 let low=0,high=sheets.length;
 while(low<high){
  const middle=Math.floor((low+high)/2);
  if(sheets[middle].stage.getBoundingClientRect().bottom<=y)low=middle+1;
  else high=middle;
 }
 return low;
}
function sheetAt(y){
 if(singlePage&&!markupMotion?.across)return currentSheet;
 const index=firstSheetAt(y);
 const next=sheets[index],previous=sheets[index-1];
 if(!next)return previous;
 if(!previous)return next;
 return y-previous.stage.getBoundingClientRect().bottom<next.stage.getBoundingClientRect().top-y?previous:next;
}
function trackScroll(){
 if(markupMotion||view.scrollTop===observedScrollTop)return;
 observedScrollTop=view.scrollTop;
 if(singlePage)return;
 trackSheet=true;
 pageLoad++;
}
function rememberScroll(){
 observedScrollTop=view.scrollTop;
 observedScrollLeft=view.scrollLeft;
}
async function ensureSheet(sheet){
 if(sheet.spec)return sheet.spec;
 if(!sheet.loading){
  const revision=rev;
  sheet.loading=pdfRenderer().then(pdf=>pdf.sheet(revision,sheet.number)).then(spec=>{
   if(sheetByNumber.get(sheet.number)!==sheet)return;
   trackScroll();
   const v=view.getBoundingClientRect();
   // Replacing an estimated sheet size must preserve the reader's viewport anchor.
   const anchor=trackSheet&&!gesture?sheetAt(v.top+view.clientHeight/2):currentSheet;
   const before=anchor.stage.getBoundingClientRect();
   sheet.spec=spec;
   layoutSheet(sheet);
   const after=anchor.stage.getBoundingClientRect();
   const x=(v.left+view.clientWidth/2-before.left)/before.width;
   const y=(v.top+view.clientHeight/2-before.top)/before.height;
   view.scrollBy(after.left-before.left+x*(after.width-before.width),after.top-before.top+y*(after.height-before.height));
   rememberScroll();
   if(visibleSheets.has(sheet))renderSheetOverlay(sheet);
   schedule();
   return spec;
  }).finally(()=>{sheet.loading=null;});
 }
 return sheet.loading;
}
function clearDrawingRaster(){
 cancelSheetScroll(false);
 sheetTurn.stop();
 picker.reset();
 sheetProgress.reset();
 detailTarget=null;
 detailProgress.reset();
 cancelLookahead();
 for(const sheet of sheets)clearTiles(sheet);
 visibleSheets.clear();
 clearRasterCaches();
}
function redrawPDFLayers(custom){
 clearTicks();
 if(measurement?.settings){measurement.reference=undefined;syncPathHint();}
 if(measureMode||markupTool==='dimension')loadTicks();
 chatReview?.layersChanged();
 picker.clear();
 customPdfLayers=custom;
 sheetFrame.classList.toggle('native-custom',custom);
 clearRasterCaches();
 for(const sheet of sheets){
  for(const [key,tile] of sheet.active)removeTile(sheet,key,tile,false);
  sheet.resourceLimited=false;
 }
 schedule();
}
function clearTiles(sheet,retain=false){
 if(!retain||!sheet.inSidebar)cancelThumbnail(sheet);
 releaseSmallPreview(sheet);
 // Keep the loaded full-sheet image attached for the lifetime of this revision.
 if(sheet.preparedImage&&(!retain||!sheet.preparedImage.ready)){
  sheet.preparedImage.abort.abort();
  sheet.preparedImage.image.removeAttribute('src');
  sheet.preparedImage.image.remove();
  sheet.preparedImage=null;
 }
 for(const [key,tile] of sheet.active)removeTile(sheet,key,tile,retain);
 sheet.overlay.replaceChildren();
 clearDraftBadges(sheet);
}
function releaseTile(tile){
 tile.renderAbort?.abort();
 if(tile.renderAbort&&tile.style.visibility==='visible')tile.width=tile.height=0;
}
function tileBytes(tile){return tile.width*tile.height*4;}
function tileCache(key){return rasterCaches[key.startsWith('0/')?0:1];}
function removeTile(sheet,key,tile,retain){
 sheet.active.delete(key);
 tile.remove();
 if(!retain||!tile.renderAbort||tile.style.visibility!=='visible'){
  releaseTile(tile);
  return;
 }
 const cache=tileCache(key),bytes=tileBytes(tile);
 while(cache.bytes+bytes>cache.limit&&cache.tiles.size){
  const [oldKey,oldTile]=cache.tiles.entries().next().value;
  cache.tiles.delete(oldKey);
  cache.bytes-=tileBytes(oldTile);
  releaseTile(oldTile);
 }
 cache.tiles.set(`${sheet.number}/${key}`,tile);
 cache.bytes+=bytes;
}
function reuseTile(sheet,key){
 const cache=tileCache(key),cacheKey=`${sheet.number}/${key}`,tile=cache.tiles.get(cacheKey);
 if(!tile)return;
 cache.tiles.delete(cacheKey);
 cache.bytes-=tileBytes(tile);
 sheet.active.set(key,tile);
 sheet.tiles.append(tile);
 return tile;
}
function schedule(){if(!frame)frame=requestAnimationFrame(()=>{frame=0;draw();});}
function resumeDetail(redraw=true){
 if(!detailTimer)return;
 clearTimeout(detailTimer);
 detailTimer=undefined;
 void pdfRenderer().then(pdf=>pdf.viewportMoving(false)).catch(()=>{});
 if(redraw){
  schedule();
  if(currentSheet)queueLookahead(currentSheet);
 }
}
function deferDetail(){
 if(!browserPDF)return;
 if(detailTimer)clearTimeout(detailTimer);
 else void pdfRenderer().then(pdf=>pdf.viewportMoving(true)).catch(()=>{});
 detailTimer=setTimeout(resumeDetail,90);
}
if(browserPDF)document.addEventListener('visibilitychange',()=>{
 if(document.hidden){cancelLookahead();clearRasterCaches();}
 else schedule();
});
function loadingBar(bar,{preview=false}={}){
 let delay,finish;
 function reset(){
  if(bar.hidden&&!delay)return;
  clearTimeout(delay);
  clearTimeout(finish);
  delay=finish=null;
  bar.hidden=true;
  bar.removeAttribute('aria-valuenow');
  bar.style.removeProperty('--loaded');
 }
 function update(total,ready){
  if(ready===total){
   if(bar.hidden)return reset();
   if(finish)return;
   finish=setTimeout(reset,250);
  }else{
   if(finish)reset();
   if(!preview)bar.hidden=false;
   else if(bar.hidden&&!delay)delay=setTimeout(()=>{delay=null;bar.hidden=false;},90);
  }
  const fraction=total?ready/total:1;
  if(bar.style.getPropertyValue('--loaded')===String(fraction))return;
  bar.style.setProperty('--loaded',fraction);
  if(!preview||ready||!total)bar.setAttribute('aria-valuenow',Math.floor(fraction*100));
  else bar.removeAttribute('aria-valuenow');
 }
 return {update,reset};
}
const sheetProgress=loadingBar($('sheetProgress'),{preview:true}),detailProgress=loadingBar($('detailProgress'));
let detailTarget,progressQueued=false;
function tileProgress(sheet,key,tile,fraction){
 if(sheet.active.get(key)!==tile||tile.rasterReady||fraction<=(tile.rendered??0))return;
 tile.rendered=fraction;
 // Combine all tiles from one paint before the browser presents this frame.
 if(!frame&&!progressQueued&&detailTarget?.sheet===sheet&&detailTarget.tiles.has(key)){
  progressQueued=true;
  queueMicrotask(()=>{progressQueued=false;if(!frame)updateDetailProgress();});
 }
}
function updateDetailProgress(){
 if(!detailTarget||detailTarget.sheet!==currentSheet)return detailProgress.reset();
 const {sheet,tiles,deferred}=detailTarget;
 let ready=0,painted=true;
 for(const key of tiles.keys()){
  const tile=sheet.active.get(key);
  // Missing tiles after scheduling indicate a failed or cancelled request.
  if(!tile&&!deferred)return detailProgress.reset();
  if(tile?.style.visibility==='visible'){ready++;continue;}
  painted=false;
  if(deferred&&tileCache(key).tiles.has(`${sheet.number}/${key}`))ready++;
  else ready+=tile?.rasterReady?1:tile?.rendered??0;
 }
 // Rasterization can finish while a pointer is held. Wait for the actual reveal.
 if(ready===tiles.size&&!painted){
  if(deferred)return detailProgress.reset();
  return detailProgress.update(100,99);
 }
 detailProgress.update(tiles.size,ready);
}
function draw(){
 if(!page||(browserPDF&&document.hidden))return;
 trackScroll();
 const {left,top}=view.getBoundingClientRect();
 const bounds={left,top,right:left+view.clientWidth,bottom:top+view.clientHeight};
 if(trackSheet&&!gesture){
  const atStart=view.scrollTop===0;
  const atEnd=view.scrollTop+view.clientHeight>=view.scrollHeight-1;
  const nearest=atStart?sheets[0]:atEnd?sheets.at(-1):sheetAt(top+view.clientHeight/2);
  if(nearest.spec&&nearest!==currentSheet)activateSheet(nearest);
 }
 const nextVisible=new Set(),rects=new Map();
 const onlyCurrent=singlePage&&!markupMotion?.across;
 const first=onlyCurrent?currentSheet.index:firstSheetAt(top),end=onlyCurrent?first+1:sheets.length;
 for(let i=first;i<end;i++){
  const sheet=sheets[i],rect=sheet.stage.getBoundingClientRect();
  if(rect.top>=bounds.bottom)break;
  nextVisible.add(sheet);
  rects.set(sheet,rect);
 }
 for(const sheet of visibleSheets){
  if(!nextVisible.has(sheet)){
   clearTiles(sheet,true);
   sheet.failed=false;
  }
 }
 for(const sheet of nextVisible){
  if(sheet.spec&&!visibleSheets.has(sheet))renderSheetOverlay(sheet);
 }
 visibleSheets=nextVisible;
 detailTarget=null;
 let total=0,ready=0;
 if(lookahead&&visibleSheets.has(lookahead))lookahead=null;
 function paint(sheet){
  const rect=rects.get(sheet);
  if(rect.right<=bounds.left||rect.left>=bounds.right)return;
  drawSheet(sheet,rect,bounds);
  if(browserPDF){
   total++;
   if(sheet.preparedImage?.ready||sheet.smallPreview&&!sheet.preparedImage)ready++;
  }
 }
 if(visibleSheets.has(currentSheet))paint(currentSheet);
 for(const sheet of visibleSheets){
  if(sheet===currentSheet)continue;
  // Give the opening sheet's first tile priority over neighboring geometry reads.
  if(!trackSheet&&startThumbnails)continue;
  if(sheet.spec)paint(sheet);
  else if(!sheet.loading&&!sheet.failed)ensureSheet(sheet).catch(error=>{
   sheet.failed=true;
   if(visibleSheets.has(sheet))notify(error.message);
  });
 }
 if(browserPDF)sheetProgress.update(total,ready);
 updateDetailProgress();
}
function drawSheet(sheet,b,bounds){
 const {spec,active}=sheet;
 const desired=zoom*Math.min(devicePixelRatio||1,2);
 const low=spec.levels[0],t=manifest.tile_size;
 const w=spec.width*zoom,h=spec.height*zoom;
 const clip=pageBounds({
  left:Math.max(0,bounds.left-b.left),top:Math.max(0,bounds.top-b.top),
  right:Math.min(b.width,bounds.right-b.left),bottom:Math.min(b.height,bounds.bottom-b.top)
 },w,h,sheet.rotation);
 if(browserPDF){
  drawBrowserSheet(sheet,clip,desired,t);
  return;
 }
 const level=markupMotion?low:spec.levels.find(l=>l.scale>=desired)||spec.levels.at(-1);
 if(sheet===currentSheet&&!fitView&&level!==low){
  // The local renderer also prefetches a one-tile margin outside the view.
  detailTarget={sheet,tiles:rasterTiles(level,viewportTiles(level,clip,zoom,t))};
 }
 const keep=new Set();
 for(const l of low.id===level.id?[low]:[low,level]){
  const {x0,x1,y0,y1}=viewportTiles(l,clip,zoom,t,1);
  for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++){
   const key=`${l.id}/${x}_${y}`;
   keep.add(key);
   if(!active.has(key))addTile(sheet,key,l,x,y,l.id===low.id);
  }
 }
 for(const [key,tile]of active)if(!keep.has(key))removeTile(sheet,key,tile,true);
}
function rasterTiles(level,bounds){
 const tiles=new Map();
 for(let y=bounds.y0;y<bounds.y1;y++)for(let x=bounds.x0;x<bounds.x1;x++){
  tiles.set(`${level.id}/${x}_${y}`,{x,y});
 }
 return tiles;
}
function drawBrowserSheet(sheet,clip,desired,tileSize){
 const {spec,active}=sheet;
 const foreground=sheet===currentSheet;
 const moving=markupMotion||detailTimer||gesture?.pan;
 const low=spec.levels[0];
 // Passing sheets need only an existing fit image or a thumbnail.
 if(markupMotion&&!foreground&&!customPdfLayers&&!sheet.preparedImage){
  useSmallPreview(sheet,0);
  return;
 }
 if(useSmallPreview(sheet,desired)||!showPreparedSheet(sheet,foreground))return;
 const target=foreground&&(customPdfLayers||!fitView&&desired>spec.prepared*1.05)
  ?viewportRasterLevel(spec.levels,desired,clip,zoom,tileSize,visibleDetailBytes,spec.width,spec.height):low;
 const level=moving?low:target;
 const bounds=viewportTiles(level,clip,zoom,tileSize);
 const detail=level===low&&!customPdfLayers?new Map():rasterTiles(level,bounds);
 if(foreground&&!sheet.resourceLimited&&(target!==low||customPdfLayers)){
  // During a drag the renderer waits. Count the destination without requesting it.
  const tiles=target===level?detail:rasterTiles(target,viewportTiles(target,clip,zoom,tileSize));
  detailTarget={sheet,tiles,deferred:target!==level};
 }
 const previousDetail=[...active].filter(([key,tile])=>!key.startsWith('0/')&&!detail.has(key)&&tile.rasterReady&&
  tile.style.visibility==='visible');
 sheet.detail=detail;
 const keep=foreground&&moving?new Set(previousDetail.map(([key])=>key)):new Set();
 // Free superseded backing stores before allocating the replacement viewport.
 for(const [key,tile] of active){
  if(!keep.has(key)&&!detail.has(key))removeTile(sheet,key,tile,true);
 }
 for(const [key,{x,y}] of detail){
   if(!active.has(key)&&!reuseTile(sheet,key)&&!sheet.resourceLimited)addTile(sheet,key,level,x,y,level===low,bounds);
 }
 revealBrowserDetail(sheet);
}
function newPreparedImage(foreground){
 const image=el('img',null,'prepared-sheet');
 image.alt='';
 image.decoding='async';
 image.fetchPriority=foreground?'high':'low';
 image.style.visibility='hidden';
 return image;
}
// Warm one sheet in the reading direction after the viewport settles.
// Visible work takes over the same image and retains the normal retry path.
let lookahead,lookaheadTimer,readingDirection=1;
function cancelLookahead(){
 clearTimeout(lookaheadTimer);
 if(lookahead&&!lookahead.preparedImage?.ready&&!visibleSheets.has(lookahead))clearTiles(lookahead);
 lookahead=null;
}
function queueLookahead(sheet){
 if(!browserPDF||navigator.connection?.saveData||!sheet.preparedImage?.ready)return;
 clearTimeout(lookaheadTimer);
 lookaheadTimer=setTimeout(()=>{
  if(document.hidden||sheet!==currentSheet||detailTimer||gesture||!visibleSheets.has(sheet))return;
  const next=sheets[sheet.index+readingDirection];
  if(!next?.spec?.prepared||next.preparedImage||visibleSheets.has(next))return;
  if(thumbnailFits(next,zoom*Math.min(devicePixelRatio||1,2)))return;
  lookahead=next;
  showPreparedSheet(next,false,true);
 },220);
}
function showPreparedSheet(sheet,foreground,speculative=false){
 if(sheet.preparedImage)return sheet.preparedImage.ready;
 const image=newPreparedImage(foreground),abort=new AbortController();
 const prepared=sheet.preparedImage={image,abort,ready:false};
 sheet.tiles.prepend(image);
 const url=preparedUrl(rev,sheet.number,'fit');
 const loading=speculative?loadPreparedImage(image,url,timePreparation(abort.signal,10000)):
  loadPreparedImageWithRetry(image,url,abort.signal);
 loading.then(()=>{
  if(sheet.preparedImage!==prepared)return;
  prepared.ready=true;
  releaseSmallPreview(sheet);
  sheet.stage.removeAttribute('aria-busy');
  image.style.visibility='visible';
  if(sheet===currentSheet){syncViewerControls();queueLookahead(sheet);}
  finishSheetOpening(sheet);
  schedule();
 }).catch(()=>{
  if(sheet.preparedImage!==prepared)return;
  image.remove();
  sheet.preparedImage=null;
  if(visibleSheets.has(sheet))schedule();
 });
 return false;
}
function finishSheetOpening(sheet){
 if(sheet!==currentSheet||!startThumbnails)return;
 startThumbnails();
 schedule();
}
function revealBrowserDetail(sheet){
 if(!customPdfLayers&&(sheet!==currentSheet||detailTimer||gesture?.pan))return;
 const tiles=[...sheet.detail.keys()].map(key=>sheet.active.get(key));
 if(tiles.length){
  if(!tiles.every(tile=>tile?.rasterReady))return;
  for(const tile of tiles){tile.style.visibility='visible';tile.dataset.painted='';}
 }
 finishSheetOpening(sheet);
}
function addTile(sheet,key,level,x,y,overview,batch){
 const {active,tiles,number}=sheet;
 const tile=browserPDF?el('canvas'):new Image();
 const edge=manifest.tile_size,left=x*edge,top=y*edge,scale=level.scale;
 Object.assign(tile.style,{left:left/scale+'px',top:top/scale+'px',
  width:Math.min(edge,level.width-left)/scale+'px',height:Math.min(edge,level.height-top)/scale+'px'});
 tile.setAttribute('aria-hidden','true');tile.style.zIndex=level.id;tile.style.visibility='hidden';
 const visible=()=>active.get(key)===tile;
 const ready=()=>{
  if(!visible())return;
  if(browserPDF){
   tile.rasterReady=true;
   revealBrowserDetail(sheet);
  }else{
   tile.style.visibility='visible';
  }
  if(!frame&&detailTarget?.sheet===sheet&&detailTarget.tiles.has(key))updateDetailProgress();
 };
 const failed=error=>{
  if(!visible())return;
  if(customPdfLayers&&error?.name!=='AbortError')$('layerStatus').textContent='Layer rendering failed. Choose Original visibility to return to the prepared PDF.';
  if(error?.name==='PDFRenderLimit'){
   sheet.resourceLimited=true;
   for(const [pendingKey,pending] of active){
    if(pending.style.visibility!=='visible')removeTile(sheet,pendingKey,pending,false);
   }
  }else removeTile(sheet,key,tile,false);
  if(detailTarget?.sheet===sheet&&detailTarget.tiles.has(key))detailProgress.reset();
  if(error?.name!=='AbortError'){
   notify(error?.message||'Tile unavailable; pan or zoom to retry');
   finishSheetOpening(sheet);
  }
 };
 active.set(key,tile);tiles.append(tile);
 if(browserPDF){
  tile.renderAbort=new AbortController();
  tile.foreground=sheet===currentSheet;
  const id=rev;
  pdfRenderer().then(pdf=>pdf.tile(id,number,level,x,y,tile,tile.renderAbort.signal,tile.foreground,batch,
   fraction=>tileProgress(sheet,key,tile,fraction))).then(ready,failed).finally(()=>{
   if(tile.renderAbort.signal.aborted)tile.width=tile.height=0;
  });
 }else{
  tile.alt='';tile.decoding='async';tile.fetchPriority=overview?'high':'auto';tile.onload=ready;
  const url=`/api/revisions/${rev}/tiles/${number}/${level.id}/${x}_${y}.png`;let retries=0;
  tile.onerror=()=>{
   if(!visible())return;
   if(retries<2)setTimeout(()=>{if(visible())tile.src=url;},500*2**retries++);
   else failed();
  };
  tile.src=url;
 }
 return tile;
}
function setZoom(next,cx,cy){
 if(!page)return;
 sheetTurn.stop();
 cancelSheetScroll();
 fitView=false;
 const v=view.getBoundingClientRect(),x=cx??v.left+view.clientWidth/2,y=cy??v.top+view.clientHeight/2;
 const anchor=cx==null?currentSheet:sheetAt(y);
 const before=anchor.stage.getBoundingClientRect(),oldZoom=zoom;
 zoom=Math.max(.05,Math.min(8,next));
 layoutSheets();
 const after=anchor.stage.getBoundingClientRect();
 view.scrollBy(after.left+(x-before.left)*zoom/oldZoom-x,after.top+(y-before.top)*zoom/oldZoom-y);
 rememberScroll();
 schedule();
}
function cancelWheelZoom(){
 if(wheelFrame)cancelAnimationFrame(wheelFrame);
 wheelFrame=wheelZoom=undefined;
}
function queueWheelZoom(event,amount){
 const next=(wheelZoom?.value??zoom)*Math.exp(-amount);
 wheelZoom={value:Math.max(.05,Math.min(8,next)),x:event.clientX,y:event.clientY};
 if(wheelFrame)return;
 wheelFrame=requestAnimationFrame(()=>{
  const {value,x,y}=wheelZoom;
  cancelWheelZoom();
  setZoom(value,x,y);
 });
}
function fitZoom(){
 const [w,h]=dimensions(page.width,page.height,currentSheet.rotation);
 const gap=2*parseFloat(getComputedStyle(sheetFrame).paddingLeft);
 return Math.min((view.clientWidth-gap)/w,(view.clientHeight-gap)/h);
}
let sheetScroll,markupMotion;
function cancelSheetScroll(interrupted=true){
 if(!sheetScroll)return;
 cancelAnimationFrame(sheetScroll);
 sheetScroll=0;
 if(markupMotion)finishMarkupMotion(interrupted);
}
for(const event of ['wheel','pointerdown','keydown'])view.addEventListener(event,()=>cancelSheetScroll(),{passive:true});
function scrollToSheet(smooth=false){
 cancelSheetScroll();
 const b=stage.getBoundingClientRect(),v=view.getBoundingClientRect();
 const gap=parseFloat(getComputedStyle(sheetFrame).paddingTop);
 const dx=b.left+b.width/2-v.left-view.clientWidth/2,dy=b.top-v.top-gap;
 const x=view.scrollLeft,y=view.scrollTop;
 trackSheet=false;
 // Ordinary page navigation only eases nearby jumps.
 const animate=smooth&&!singlePage&&Math.abs(dy)>2&&Math.abs(dy)<=view.clientHeight*1.25&&
  !matchMedia('(prefers-reduced-motion: reduce)').matches;
 const start=performance.now();
 function move(now){
  const t=animate?Math.min(1,Math.max(0,(now-start)/170)):1;
  const progress=1-(1-t)**3;
  view.scrollTo(x+dx*progress,y+dy*progress);
  rememberScroll();
  schedule();
  sheetScroll=t<1?requestAnimationFrame(move):0;
 }
 move(start);
}
function fit(){
 if(!page)return;
 cancelSheetScroll();
 sheetTurn.stop();
 cancelWheelZoom();
 resumeDetail(false);
 fitView=true;
 zoom=Math.max(.05,Math.min(8,fitZoom()));
 layoutSheets();
 scrollToSheet();
}
function draftsForSheet(number){
 if(!me||!doc||!rev)return null;
 const key=`mgl-draft:${me.id}:${rev}:${number}`;
 if(!sheetDrafts.has(key)){
  const pdfKey=`mgl-tasks:${me.id}:${rev}`;
  if(!revisionDrafts.has(pdfKey)){
   let saved;
   try{saved=JSON.parse(sessionStorage.getItem(pdfKey));}catch{}
   revisionDrafts.set(pdfKey,{key:pdfKey,sheets:new Map(),tasks:saved?.tasks??{},mode:saved?.mode??'task'});
  }
  const pdf=revisionDrafts.get(pdfKey);
  let saved;
  try{saved=JSON.parse(sessionStorage.getItem(key));}catch{}
  // Earlier versions stored a single draft at this key.
  const items=Array.isArray(saved?.items)?saved.items:saved?.shape?[{...saved,id:crypto.randomUUID()}]:[];
  const undo=saved?.undo??items.map(item=>({kind:'add',id:item.id}));
  const redo=(saved?.redo??[]).map(change=>change.kind?change:{kind:'add',id:change.id,item:change,index:items.length});
  for(const [id,form] of Object.entries(saved?.tasks??{}))pdf.tasks[id]??=form;
  for(const item of items)if(item.taskId)pdf.tasks[item.taskId]??={};
  const state={key,number,pdf,items,selected:saved?.selected,undo,redo,tasks:pdf.tasks};
  sheetDrafts.set(key,state);
  pdf.sheets.set(number,state);
 }
 return sheetDrafts.get(key);
}
function saveSheetDrafts(state){
 const {key,items,selected,undo,redo,tasks,pdf}=state;
 try{
  sessionStorage.setItem(pdf.key,JSON.stringify({tasks,mode:pdf.mode}));
  if(items.length||undo.length||redo.length)sessionStorage.setItem(key,JSON.stringify({items,selected,undo:undo.slice(-60),redo:redo.slice(-60)}));
  else sessionStorage.removeItem(key);
 }catch{
  try{
   sessionStorage.setItem(key,JSON.stringify({items,selected}));
   sessionStorage.setItem(pdf.key,JSON.stringify({tasks,mode:pdf.mode}));
  }
  catch{notify('Tab storage is full. Save your drafts before leaving this page.');}
 }
}
function publishedImage(item){
 if(!item.shape.image)return;
 return item.status==='markup'?'/api/markups/'+item.id+'/image':'/api/issues/'+item.id+'/attachments/'+item.shape.image+'?inline';
}
function layerObjects(){
 const list=issues.filter(i=>i.revision_id===rev).map(item=>({item,id:item.id,issue:item.id,page:item.page,
  layer:layerStyle(item).id,image:publishedImage(item)}));
 for(const sheet of sheets){
  const state=draftsForSheet(sheet.number);
  for(const item of state?.items??[])list.push({item,state,instruction:draftComment(item,state),id:item.id,issue:item.editing?.id,page:sheet.number,
   layer:layerStyle(item).id,saving:savingDrafts.has(item.id),image:draftImageURL(item)});
 }
 return list;
}
function applyAssignments(assignments,change={}){
 const ids=new Set(change.items?.flatMap(i=>[i.id,i.issue,i.item?.taskId]).filter(Boolean));
 const update=item=>{
  const id=item.editing?.id??item.id;
  const moved=ids.has(id)||ids.has(item.taskId);
  const layer=assignments?.[id]??(moved?change.to:change.removed&&item.layer_id===change.removed?'base':null);
  if(!layer||item.layer_id===layer)return false;
  item.layer_id=layer;
  return true;
 };
 for(const i of issues)if(i.revision_id===rev)update(i);
 if(selected?.revision_id===rev)update(selected);
 for(const sheet of sheets){
  const state=draftsForSheet(sheet.number);
  if(!state)continue;
  let changed=false;
  for(const item of state.items)if(update(item))changed=true;
  if(changed)saveSheetDrafts(state);
 }
}
function historyLocked(change){
 if(change.kind==='objects')return change.state.some(entry=>{
  const item=entry.item??activeDrafts.items.find(i=>i.id===entry.id);
  return item&&!drawable(item);
 });
 const item=change.item??activeDrafts.items.find(i=>i.id===change.id);
 return item&&!drawable(item);
}
function markName(shape){
 return isEmojiPin(shape)?shape.label:names[shape.kind]??'Markup';
}
function taskCount(n){
 return n+' markup'+(n===1?'':'s');
}
function partLabel(shape,index){return (index+1)+'. '+markName(shape);}
function usesDrawingLabel(shape){return textKinds.has(shape.kind)||isEmojiPin(shape);}
function markNote(shape){
 // Earlier tasks stored short notes in the optional label on non-text tools.
 return shape.note??(usesDrawingLabel(shape)?'':shape.label??'');
}
function showMarkRow(button,shape,index){
 const heading=partLabel(shape,index);
 const note=markNote(shape).trim()||(!isEmojiPin(shape)&&shape.label?.trim());
 button.replaceChildren(el('span',heading,'mark-kind'));
 if(note)button.append(el('span',note,'mark-description'));
 button.title=note?heading+' · '+note:heading;
}
function chooseTaskMark(item){
 if(gesture||pathDraft||measurement)throw Error('Finish drawing first.');
 setMarkupTool('select');
 selectObjects([item.id]);
 focusIssue({shape:item.shape,anchor:item.shape.points[0]},true);
 $('markNote').focus();
}
$('markPicker').onchange=safe(()=>{
 const item=activeDrafts.items.find(i=>i.id===$('markPicker').value&&i.taskId===draft.taskId);
 $('markPicker').value=draft.id;
 if(item)chooseTaskMark(item);
});
function draftContext({number,item,counts}){
 return item.taskId?sheetSummary(counts):'Sheet '+number+' · '+markName(item.shape);
}
function sheetSummary(counts){
 const values=Object.values(counts);
 return values.length+' sheet'+(values.length===1?'':'s')+' · '+taskCount(values.reduce((a,b)=>a+b,0));
}
function taskSummary(issue){
 if(issue.sheet_counts)return sheetSummary(issue.sheet_counts);
 if(!issue.shape?.additional?.length)return 'Sheet '+issue.page;
 return sheetSummary(Object.fromEntries(taskSheets(issue).map(i=>[i.page,taskShapes(i.shape).length])));
}
// A sheet row shows all its marks together. Only the active sheet needs individual controls.
function sheetRows(groups,active,visit,renderPart){
 const picker=el('div',null,'task-sheets');
 for(const [number,items] of groups){
  const row=action(null,()=>visit(number,items),'task-sheet');
  row.dataset.sheet=number;
  if(active!=null)row.setAttribute('aria-pressed',String(number===active));
  row.append(el('span','Sheet '+number),el('span',taskCount(items.length)));
  picker.append(row);
 }
 const items=groups.get(active);
 if(!items)return [picker];
 const list=el('div',null,'task-parts');
 list.append(...items.map(renderPart));
 const grip=el('div',null,'resize-marks');
 grip.tabIndex=0;
 grip.setAttribute('role','separator');
 grip.setAttribute('aria-orientation','horizontal');
 grip.setAttribute('aria-label','Resize markup list');
 grip.title='Drag to resize the markup list. Double-click to reset.';
 reviewResizer(grip,list);
 return [picker,list,grip];
}
function groupTarget(items){
 const [first,...additional]=items.map(i=>i.shape);
 return {shape:{...first,additional},anchor:first.points[0]};
}
function renderTaskDraft(saving){
 const entries=taskEntries(),groups=new Map();
 for(const {number,item} of entries){
  if(!groups.has(number))groups.set(number,[]);
  groups.get(number).push(item);
 }
 const counts=Object.fromEntries([...groups].map(([n,list])=>[n,list.length]));
 $('taskCount').textContent=sheetSummary(counts);
 $('moreMarks').disabled=saving||entries.length>=maxTaskMarkups;
 // Only build the sheet and markup buttons when the author opens Options.
 if($('taskOptions').getAttribute('aria-expanded')!=='true')return;
 const marks=$('taskMarks');
 marks.replaceChildren(...sheetRows(groups,page.page,async(number,items)=>{
  if(gesture||pathDraft||measurement)throw Error('Finish drawing first.');
  if(!await openPage(number,false,groupTarget(items)))return;
  if(compactLayout.matches)setPanel(reviewToggle,false);
 },(item,index)=>{
  const row=el('div',null,'task-mark');
  const pick=action(null,()=>chooseTaskMark(item));
  showMarkRow(pick,item.shape,index);
  if(item===draft)pick.setAttribute('aria-current','true');
  const remove=iconAction('trash','Remove '+partLabel(item.shape,index),()=>{
   if(gesture||pathDraft||measurement)throw Error('Finish drawing first.');
   selectObjects([item.id]);
   return runCommand('delete');
  });
  remove.disabled=saving||entries.length===1||!!item.shape.locked;
  pick.disabled=saving;
  row.append(pick,remove);
  return row;
 }));
 revealTaskSelection(marks);
}
function revealTaskSelection(marks){
 for(const row of marks.querySelectorAll('[aria-pressed="true"],[aria-current]')){
  const list=row.closest('.task-sheets,.task-parts');
  list.scrollTop=Math.max(0,Math.min(row.offsetTop,row.offsetTop+row.offsetHeight-list.clientHeight));
 }
}
function syncTaskBadges(){
 const counts=new Map();
 if(composingTask()){
  for(const {number} of taskEntries())counts.set(number,(counts.get(number)??0)+1);
 }else if(reviewPanel.dataset.view==='detail'&&selected?.shape?.additional?.length&&selected.revision_id===rev){
  for(const i of taskSheets(selected))counts.set(i.page,taskShapes(i.shape).length);
 }
 for(const sheet of sheets){
  if(!sheet.button||sheet.taskCount===counts.get(sheet.number))continue;
  const n=sheet.taskCount=counts.get(sheet.number);
  sheet.button.querySelector('.task-badge')?.remove();
  if(n)sheet.button.querySelector('.sheet-preview').append(el('span',n,'task-badge'));
  sheet.button.setAttribute('aria-label',sheet.caption+(n?' · '+taskCount(n):''));
 }
}
function syncDraftPicker(){
 // Each task appears once even while a different part is selected.
 const entries=new Map();
 for(const {number} of sheets){
  const state=draftsForSheet(number);
  for(const item of state.items){
   const key=item.taskId??item.id,entry=entries.get(key);
   if(!entry)entries.set(key,{number,item,counts:{[number]:1}});
   else{
    entry.counts[number]=(entry.counts[number]??0)+1;
    if(item===draft)Object.assign(entry,{item,number});
   }
  }
 }
 draftEntries=[...entries.values()];
 const count=draftEntries.length,index=draftEntries.findIndex(entry=>entry.item===draft);
 const multiple=count>1&&index!==-1;
 $('draftPicker').hidden=$('draftContext').hidden=!multiple;
 if(multiple){
  $('draftPosition').textContent=(index+1)+' / '+count;
  $('draftContext').textContent=draftContext(draftEntries[index]);
  $('previousDraft').disabled=index===0;
  $('nextDraft').disabled=index===count-1;
 }
 const view=reviewPanel.dataset.view;
 $('resumeDraft').hidden=!count||view==='draft'||view==='drafts';
 updateBadge('resumeDraft',draft?'Open draft':'View drafts',count);
 if(view==='drafts'){
  if(count)renderDraftList();
  else setReviewView('list');
 }
}
function renderDraftList(){
 $('panelTitle').textContent='All drafts ('+draftEntries.length+')';
 $('draftList').replaceChildren(...draftEntries.map((entry,index)=>{
  const {item}=entry;
  const row=el('li'),button=action(null,()=>openDraft(entry),'draft-card');
  const header=el('span',null,'draft-card-header');
  header.append(el('span',index+1,'draft-index'),el('span',draftContext(entry)),icon('right'));
  const text=draftForm(item,draftsForSheet(entry.number)).instruction?.trim()||item.shape.label;
  button.append(header,el('span',text||'No comment',text?'draft-comment':'meta'));
  if(item===draft)button.setAttribute('aria-current','true');
  row.append(button);
  return row;
 }));
}
function showDraftList(){
 setReviewView('drafts');
 const current=$('draftList').querySelector('[aria-current]')??$('draftList').querySelector('button');
 current?.focus({preventScroll:true});
 current?.scrollIntoView({block:'nearest'});
}
async function openDraft(entry){
 if(!entry)return;
 if(gesture||pathDraft||measurement)throw Error('Finish the active drawing tool first.');
 stopFollowing();
 const {number,item}=entry;
 if(!await openPage(number,false,item))return;
 if(page?.page!==number||!activeDrafts.items.includes(item))return;
 selectDraft(item,true);
 layers?.pick(item);
 saveSheetDrafts(activeDrafts);
 renderOverlay();
 if(!$('draftPicker').contains(document.activeElement)){
  ($('draftPicker').hidden?$('instruction'):$('allDrafts')).focus({preventScroll:true});
 }
}
$('allDrafts').onclick=showDraftList;
for(const [id,step] of [['previousDraft',-1],['nextDraft',1]]){
 $(id).onclick=safe(()=>{
  const index=draftEntries.findIndex(entry=>entry.item===draft);
  if(index>=0)return openDraft(draftEntries[index+step]);
 });
}
function selectDraft(item,reveal=false,ids=item?[item.id]:[],keepPanel=false){
 const previousTask=draft?.taskId;
 draft=item??null;
 if(!draft?.taskId||draft.taskId!==previousTask||$('taskDraft').hidden)showTaskOptions(false);
 const local=draft&&activeDrafts?.items.includes(draft);
 if(!local)ids=[];
 chosen=activeDrafts&&markupTool==='select'?selectedIds(activeDrafts.items,ids):ids;
 vertex=null;
 if(activeDrafts)activeDrafts.selected=local?draft.id:undefined;
 if(draft){
  const form=draftForm();
  $('instruction').value=form.instruction??'';
  setAssigneeOptions(form.assignee);
  $('priority').value=form.priority??'normal';
  $('due').value=form.due??'';
  if(!keepPanel)setReviewView('draft',reveal);
 }else if(reviewPanel.dataset.view==='draft')setReviewView('list');
 syncDraftPicker();
 syncAssignSubmit();
 syncObjectPanel();
 syncViewerControls();
}
function updateDraftDetails(){
 if(!draft)return;
 for(const id of ['instruction','priority','due'])draftForm()[id]=$(id).value;
 saveSheetDrafts(activeDrafts);
}
async function openPage(n,smooth=false,markup=null){
 if(!page)return false;
 cancelSheetScroll();
 const request=++pageLoad,id=rev,shown=manifest,nav=navigation,version=revisionLoad;
 const sheet=sheetByNumber.get(n);
 if(!sheet)return false;
 rememberScroll();
 if(!sheet.spec){
  await ensureSheet(sheet);
  if(request!==pageLoad||id!==rev||shown!==manifest||nav!==navigation||version!==revisionLoad)return false;
 }
 if(markup){
  moveToMarkup(sheet,markup);
  return true;
 }
 const turnsSideways=sheet.rotation%180!==currentSheet.rotation%180;
 if(sheet!==currentSheet)activateSheet(sheet);
 if(fitView&&(singlePage||turnsSideways))fit();
 else scrollToSheet(smooth);
 return true;
}
function setCurrentSheet(sheet,current){
 const nodes={stage:sheet.stage,paper:sheet.paper,tiles:sheet.tiles,overlay:sheet.overlay};
 for(const [id,node] of Object.entries(nodes)){
  if(current)node.id=id;
  else node.removeAttribute('id');
 }
 sheet.button.classList.toggle('selected',current);
 sheet.stage.hidden=singlePage&&!current&&!markupMotion?.across;
 if(current)sheet.button.setAttribute('aria-current','page');
 else sheet.button.removeAttribute('aria-current');
}
function activateSheet(sheet){
 if(sheet!==currentSheet){
  clearTicks();
  $('scaleDialog').close();
  if(measureMode!=='measure')measureMode=null;
 }
 sheetTurn.stop();
 if(sheet!==currentSheet)picker.clear();
 const previous=currentSheet;
 const continuing=previous&&composingTask()?draft:null;
 if(lookahead===sheet)lookahead=null;
 cancelLookahead();
 readingDirection=previous&&previous.index>sheet.index?-1:1;
 queueLookahead(sheet);
 if(previous)setCurrentSheet(previous,false);
 currentSheet=sheet;page=sheet.spec;stage=sheet.stage;overlay=sheet.overlay;
 if(measureMode||markupTool==='dimension')loadTicks();
 setCurrentSheet(sheet,true);
 sheetReviews.activate(sheet);
 chatReview?.sheetChanged?.(sheet.number);
 gesture=null;pathDraft=null;symbolTemplate=null;pendingCommand=null;measurement=null;lastPointer={x:.5,y:.5};
 activeDrafts=draftsForSheet(sheet.number);
 // Members without an eligible recipient can still save notes and edit assigned tasks.
 if(!previous)$('markupMode').options[0].disabled=!assigneeChoices().length;
 $('markupMode').value=$('markupMode').options[0].disabled?'separate':activeDrafts.pdf.mode;
 if(!previous)syncDraftPicker();
 const local=activeDrafts.items.find(item=>item.id===activeDrafts.selected)??activeDrafts.items.at(-1);
 const task=continuing??(!previous&&!local?pdfTask():null);
 const restored=task?activeDrafts.items.findLast(i=>i.taskId===task.taskId)??task:local;
 selectDraft(restored,false,undefined,['chat','detail'].includes(reviewPanel.dataset.view));
 if(reviewPanel.dataset.view==='detail'&&selected?.shape?.additional?.length)refreshTaskOverview();
 if(previous&&visibleSheets.has(previous))renderSheetOverlay(previous);
 renderSheetOverlay(sheet);
}
view.addEventListener('scroll',()=>{
 if(view.scrollTop!==observedScrollTop||view.scrollLeft!==observedScrollLeft)deferDetail();
 observedScrollLeft=view.scrollLeft;
 for(const sheet of visibleSheets)if(sheet.draftBadges?.length){scheduleMarkupControls();break;}
 schedule();
},{passive:true});
new ResizeObserver(()=>{
 if(fitView&&page){
  setZoom(fitZoom());
  fitView=true;
 }else schedule();
}).observe(view);
// The bottom toolbar can wrap on a narrow desktop with both sidebars open.
new ResizeObserver(([entry])=>{
 reviewPanel.style.setProperty('--toolbar-height',entry.borderBoxSize[0].blockSize+'px');
}).observe(document.querySelector('.viewer-bar'));
view.addEventListener('wheel',e=>{
 if(!page||!e.cancelable)return;
 const unit=e.deltaMode===1?16:e.deltaMode===2?view.clientHeight:1;
 if(!e.ctrlKey&&!e.metaKey){
  cancelWheelZoom();
  if(e.shiftKey&&(e.deltaY||e.deltaX)){
   e.preventDefault();
   view.scrollBy(0,(e.deltaY||e.deltaX)*unit);
  }
  return;
 }
 e.preventDefault();
 if(!e.deltaY||(gesture&&!gesture.pan))return;
 deferDetail();
 queueWheelZoom(e,e.deltaY*unit*.008);
},{passive:false});
$('minus').onclick=()=>setZoom(zoom/1.25);
$('plus').onclick=()=>setZoom(zoom*1.25);
$('fit').onclick=fit;
function setupDarkDrawing(){
 const button=$('darkDrawing'),key='mgl-review:dark-drawing:'+me.id;
 function apply(enabled){
  document.documentElement.classList.toggle('dark-drawing',enabled);
  button.setAttribute('aria-pressed',String(enabled));
 }
 let enabled=false;
 try{enabled=localStorage.getItem(key)==='true';}catch{}
 apply(enabled);
 button.onclick=()=>{
  enabled=!enabled;
  apply(enabled);
  try{localStorage.setItem(key,String(enabled));}catch{}
 };
}
$('fullscreen').onclick=safe(()=>document.fullscreenElement?document.exitFullscreen():$('app').requestFullscreen());
$('fullscreen').disabled=!document.fullscreenEnabled;
$('documents').onchange=safe(()=>openDocument($('documents').value));
$('revisions').onchange=safe(()=>openRevision($('revisions').value));
for(const id of ['filter','priorityFilter','employeeFilter'])$(id).onchange=renderList;
function rotateSheets(degrees,all=false){
 if(!page||gesture)return;
 cancelSheetScroll();
 const visible=new Set(singlePage?[]:visibleSheets);
 visible.add(currentSheet);
 // An adjacent sheet can slide into view as the selected one gets shorter.
 if(!singlePage)for(const offset of [-1,1]){
  const neighbor=sheets[currentSheet.index+offset];
  if(neighbor)visible.add(neighbor);
 }
 const motion=[...visible].map(sheet=>{
  const turn=degrees||(sheet.rotation===270?90:-sheet.rotation);
  return {element:sheet.face,degrees:all||sheet===currentSheet?turn:0};
 });
 sheetTurn.run(motion,()=>applyRotation(degrees,all));
}
function applyRotation(degrees,all){
 const angles=all?{}:savedRotations(rev);
 for(const sheet of all?sheets:[currentSheet]){
  sheet.rotation=degrees?(sheet.rotation+degrees+360)%360:0;
  if(sheet.rotation)angles[sheet.number]=sheet.rotation;
  else delete angles[sheet.number];
  layoutSheet(sheet);
 }
 try{
  if(Object.keys(angles).length)localStorage.setItem(rotationKey(rev),JSON.stringify(angles));
  else localStorage.removeItem(rotationKey(rev));
 }catch{} // Keep the current view usable with blocked browser storage.
 fit();
 renderOverlay();
 $('rotationStatus').textContent=all
  ?(degrees?'All sheets rotated 90° '+(degrees>0?'right':'left'):'All sheet rotations reset')
  :'Sheet '+page.page+' · '+currentSheet.rotation+'°';
}
$('rotateLeft').onclick=()=>rotateSheets(-90);
$('rotate').onclick=()=>rotateSheets(90);
$('rotateAllLeft').onclick=()=>rotateSheets(-90,true);
$('rotateAllRight').onclick=()=>rotateSheets(90,true);
$('resetRotations').onclick=()=>rotateSheets(0,true);
$('previousPage').onclick=safe(()=>openAdjacentPage(-1));
$('nextPage').onclick=safe(()=>openAdjacentPage(1));
document.addEventListener('keydown',event=>{
 if(!page||gesture||event.defaultPrevented||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||
    event.isComposing||event.target.closest('input,textarea,select,[contenteditable],aside,dialog,summary')||
    document.querySelector('dialog[open]'))return;
 const control={PageDown:'nextPage',PageUp:'previousPage','[':'rotateLeft',']':'rotate'}[event.key];
 if(!control)return;
 event.preventDefault();
 $(control).click();
});
$('firstPage').onclick=safe(()=>openPage(sheets[0].number));
$('lastPage').onclick=safe(()=>openPage(sheets.at(-1).number));
function setPageLayout(single){
 if(!page||singlePage===single)return;
 cancelSheetScroll();
 singlePage=single;
 sheetFrame.dataset.layout=single?'single':'continuous';
 for(const sheet of sheets)sheet.stage.hidden=single&&sheet!==currentSheet;
 $('singlePage').setAttribute('aria-pressed',String(single));
 $('continuousPages').setAttribute('aria-pressed',String(!single));
 if(fitView)fit();
 else scrollToSheet();
}
$('singlePage').onclick=()=>setPageLayout(true);
$('continuousPages').onclick=()=>setPageLayout(false);
function askViewerValue(forZoom){
 const dialog=$('viewerValueDialog'),input=$('viewerValue');
 dialog.dataset.field=forZoom?'zoom':'page';
 $('viewerValueHeading').textContent=forZoom?'Set zoom':'Go to sheet';
 $('viewerValueLabel').textContent=forZoom?'Zoom (%)':'Sheet (1–'+sheets.length+')';
 input.min=forZoom?5:1;
 input.max=forZoom?800:sheets.length;
 input.value=forZoom?Math.round(zoom*100):page.page;
 dialog.showModal();
 input.select();
}
$('pageNumber').onclick=()=>askViewerValue(false);
$('zoomLevel').onclick=()=>askViewerValue(true);
$('viewerValueForm').onsubmit=safe(async event=>{
 event.preventDefault();
 const dialog=$('viewerValueDialog'),value=$('viewerValue').valueAsNumber;
 dialog.close();
 if(dialog.dataset.field==='zoom')setZoom(value/100);
 else await openPage(value);
});
function namedMatches(query){
 const normalize=value=>value.toLowerCase().replace(/[\s.‐‑–—-]+/g,'');
 const key=normalize(query);
 return key?sheets.filter(sheet=>{
  const label=manifest?.sheet_names?.[sheet.number];
  return label&&normalize(label.number+' '+label.title).includes(key);
 }):[];
}
function sheetResult(sheet){
 return action(sheet.caption,()=>openPage(sheet.number,true));
}
$('search').oninput=()=>{
 $('searchResults').replaceChildren(...namedMatches($('search').value).map(sheetResult));
};
$('searchForm').onsubmit=safe(async e=>{
 e.preventDefault();
 if(!rev)return;
 const shown=rev,query=$('search').value.trim(),results=$('searchResults');
 if(!query){results.replaceChildren();return;}
 const r=browserPDF?await (await pdfRenderer()).search(shown,query):await api('/revisions/'+shown+'/search?q='+encodeURIComponent(query));
 if(rev!==shown||$('search').value.trim()!==query)return;
 const named=namedMatches(query),shownPages=new Set(named.map(sheet=>sheet.number));
 results.replaceChildren(...named.map(sheetResult),...r.matches.filter(x=>!shownPages.has(x.page))
  .map(x=>action((sheetByNumber.get(x.page)?.caption??'Sheet '+x.page)+' · '+x.snippet,()=>openPage(x.page))));
 if(!results.childElementCount)results.append(el('small',r.indexed?'No text matches':'Search index unavailable'));
});
function svg(tag,attrs={}){const e=document.createElementNS('http://www.w3.org/2000/svg',tag);for(const[k,v]of Object.entries(attrs))e.setAttribute(k,v);return e;}
function correctionLabel(number){
 return Number.isSafeInteger(number)&&number>0?String(number).padStart(2,'0'):'';
}
function addCorrectionNumber(mark,shape,spec,number,scale,rotation,proposal=false){
 const digits=correctionLabel(number);
 if(!digits)return;
 const label=proposal?'Draft '+digits:digits;
 const width=12+8*label.length;
 const badge=svg('g',{class:'correction-number',stroke:'none'});
 const text=svg('text',{x:0,y:4,fill:'white','text-anchor':'middle','font-size':12,'font-weight':700,'font-family':'Segoe UI, sans-serif'});
 text.textContent=label;
 badge.append(svg('rect',{x:-width/2,y:-11,width,height:22,rx:11,fill:'#173b58',stroke:'white','stroke-width':1.5}),text);
 // Keep digits upright even inside a mirrored shape or a translated emoji.
 const matrix=mark.transform.baseVal.consolidate()?.matrix.inverse();
 const undo=matrix?'matrix('+[matrix.a,matrix.b,matrix.c,matrix.d,matrix.e,matrix.f].join(' ')+') ':'';
 const anchor=shape.angle||shape.flip?world(shape,spec)[0]:toPage(shape.points[0],spec);
 badge.positionNumber=(scale,angle)=>{
  const [w,h]=dimensions(spec.width*scale,spec.height*scale,angle);
  const [x,y]=forward(anchor.x*scale,anchor.y*scale,spec.width*scale,spec.height*scale,angle);
  // A wider draft label must fit within the focus margin on either side of the anchor.
  const cx=Math.min(w-width/2-2,Math.max(width/2+2,proposal?x:x-width/2-7));
  let cy=Math.min(h-13,Math.max(13,y<36?y+23:y-23));
  const note=mark.noteBounds;
  if(note&&cx+width/2>=note.left&&cx-width/2<=note.right&&cy+11>=note.top&&cy-11<=note.bottom){
   cy=note.top>=28?note.top-15:Math.min(h-13,note.bottom+15);
  }
  const [px,py]=inverse(cx/scale,cy/scale,spec.width,spec.height,angle);
  badge.setAttribute('transform',undo+'translate('+px+' '+py+') rotate('+(-angle)+') scale('+(1/scale)+')');
 };
 badge.positionNumber(scale,rotation);
 mark.append(badge);
}
function shapeElement(shape,color,label,spec=page,image,override,output=false,number){
 const scale=output?1:zoom,rotation=output?0:sheetByNumber.get(spec.page).rotation;
 const mark=isEmojiPin(shape)?emojiPin(shape,label,spec,color,svg,scale,rotation):drawMarkup(shape,color,label,spec,image,scale,rotation);
 if(override&&shape.kind==='highlight')mark.querySelector('rect')?.setAttribute('fill',override);
 if(number)addCorrectionNumber(mark,shape,spec,number,scale,rotation);
 return mark;
}
function draftImageURL(item){
 if(!item.image){
  if(item.shape.image&&item.editing)return publishedImage({id:item.editing.id,status:item.editing.standalone?'markup':'open',shape:item.shape});
  return;
 }
 let url=draftImageURLs.get(item);
 if(!url){
  const bytes=Uint8Array.from(atob(item.image),char=>char.charCodeAt(0));
  url=URL.createObjectURL(new Blob([bytes],{type:'image/jpeg'}));
  draftImageURLs.set(item,url);
 }
 return url;
}
// Keep controls outside the SVG so they stay upright and out of drawing exports.
let controlsFrame,trashTarget,trashPart;
const markupTrash=iconAction('trash','Delete draft',()=>{
 const item=trashSelection();
 if(!item||item!==trashTarget)return;
 if(item===draft)return runCommand('delete');
 if(currentTaskPart(item)===trashPart)deleteSelectedMark(item);
},'markup-trash');
function trashSelection(){
 if(!page||(gesture&&!gesture.pan)||pathDraft||measureMode||savingDrafts.size)return;
 const mode=reviewPanel.dataset.view;
 let issue;
 if(mode==='draft'){
  if(!draft||chosen.length!==1||chosen[0]!==draft.id||!drawable(draft)||draft.shape.locked)return;
  if(!draft.editing||draft.taskId)return draft;
  issue=issues.find(i=>i.id===draft.editing.id&&i.version===draft.editing.version);
 }else if(mode==='detail')issue=selected;
 if(issue&&issue.revision_id===rev&&taskSheets(issue).some(i=>i.page===page.page)&&canDeleteMarkup(issue)){
  if(!issue.shape.additional?.length||canRemoveTaskMark(issue,currentTaskPart(issue)))return issue;
 }
}
function scheduleMarkupControls(){
 if(controlsFrame)return;
 controlsFrame=requestAnimationFrame(()=>{
  controlsFrame=0;
  positionMarkupTrash();
  for(const sheet of visibleSheets)positionDraftBadges(sheet);
 });
}
function clearDraftBadges(sheet){
 for(const badge of sheet.draftBadges??[])badge.remove();
 sheet.draftBadges=[];
}
function positionDraftBadges(sheet){
 if(!sheet.draftBadges?.length)return;
 if(sheet.face.classList.contains('turning')){scheduleMarkupControls();return;}
 const area=sheet.stage.getBoundingClientRect(),viewport=view.getBoundingClientRect(),gap=6;
 const left=Math.max(area.left,viewport.left)+gap,right=Math.min(area.right,viewport.left+view.clientWidth)-gap;
 const top=Math.max(area.top,viewport.top)+gap,bottom=Math.min(area.bottom,viewport.top+view.clientHeight)-gap;
 const trash=markupTrash.parentElement===sheet.stage?markupTrash.getBoundingClientRect():null;
 const occupied=trash?[trash]:[];
 // Read the rendered bounds together, including text, cloud captions and flipped marks.
 const entries=sheet.draftBadges.map(badge=>({badge,box:badge.mark.getBoundingClientRect(),
  width:badge.offsetWidth,height:badge.offsetHeight}));
 for(const {badge,box,width,height} of entries){
  const visible=box.right>=left-gap&&box.left<=right+gap&&box.bottom>=top-gap&&box.top<=bottom+gap;
  badge.style.visibility=visible?'':'hidden';
  if(!visible)continue;
  const clampX=x=>Math.max(left,Math.min(x,right-width));
  const start=clampX(box.left+Math.min(0,(box.width-width)/2));
  const above=box.top-height-gap,below=box.bottom+gap;
  const fits=([x,y])=>y>=top&&y+height<=bottom&&!occupied.some(r=>
   x<r.right+2&&x+width>r.left-2&&y<r.bottom+2&&y+height>r.top-2);
  const choices=[[start,above],[clampX(box.right-width),above],[start,below]];
  if(trash&&trash.top<=below+height&&trash.bottom>=below)choices.push([start,trash.bottom+gap]);
  const [x,y]=choices.find(fits)??[start,Math.max(top,Math.min(above,bottom-height))];
  occupied.push({left:x,right:x+width,top:y,bottom:y+height});
  badge.style.transform='translate('+(x-area.left)+'px,'+(y-area.top)+'px)';
 }
}
function positionMarkupTrash(){
 const item=trashSelection();
 const editing=reviewPanel.dataset.view==='draft';
 const index=item&&!editing?currentTaskPart(item):null;
 const mark=item&&overlay.querySelector(editing?'[data-draft="'+CSS.escape(draft.id)+'"]':
  '[data-issue="'+CSS.escape(item.id)+'"]'+(index===null?'':'[data-part="'+index+'"]'));
 if(!mark){trashTarget=null;markupTrash.remove();return;}
 if(currentSheet.face.classList.contains('turning')){scheduleMarkupControls();return;}
 const outline=mark.dataset.kind==='cloud'&&mark.querySelector('.cloud-outline');
 const box=(outline||mark).getBoundingClientRect(),sheet=stage.getBoundingClientRect();
 const caption=outline&&mark.querySelector('.cloud-comment')?.getBoundingClientRect();
 if(!sheet.width||!sheet.height){markupTrash.remove();return;}
 const label=item===draft?(item.taskId?'Remove from task':'Delete draft'):index!==null?'Delete this markup':'Delete saved markup';
 markupTrash.title=label;
 markupTrash.setAttribute('aria-label',label);
 trashTarget=item;
 trashPart=index;
 if(markupTrash.parentElement!==stage)stage.append(markupTrash);
 const size=markupTrash.offsetWidth,gap=5;
 const x=box.right-sheet.left+gap,y=box.top-sheet.top-size-gap;
 // Keep small marks near the top right corner clickable.
 const below=y<gap&&x+size+gap>sheet.width&&box.bottom-sheet.top<size+gap;
 const left=Math.max(gap,Math.min(x,sheet.width-size-gap));
 let top=Math.max(gap,Math.min(below?box.bottom-sheet.top+gap:y,sheet.height-size-gap));
 if(caption&&caption.right>sheet.left+left&&caption.left<sheet.left+left+size&&
    caption.bottom>sheet.top+top&&caption.top<sheet.top+top+size){
  top=caption.top<box.top?Math.max(gap,caption.top-sheet.top-size-gap)
   :Math.min(sheet.height-size-gap,caption.bottom-sheet.top+gap);
 }
 markupTrash.style.left=left+'px';
 markupTrash.style.top=top+'px';
}
function renderSheetOverlay(sheet){
 const {spec,overlay:layer}=sheet;
 if(!spec)return;
 layer.setAttribute('viewBox',`0 0 ${spec.width} ${spec.height}`);
 layer.replaceChildren();
 clearDraftBadges(sheet);
 const state=draftsForSheet(sheet.number),marks=[],items=state?.items??[];
 const editingTasks=new Set(draftEntries.filter(({item})=>item.taskId&&item.editing).map(({item})=>item.editing.id));
 const editingClouds=new Set(items.filter(item=>item.editing&&item.shape.kind==='cloud'&&layerStyle(item)?.visible!==false)
  .map(item=>item.editing.id));
 const append=(mark,item,style)=>{
  if(style){
   mark.dataset.layer=style.id;
   mark.setAttribute('opacity',style.opacity);
   if(layers.selection.has(item.id))mark.classList.add('layer-selected');
  }
  marks.push({mark,rank:style?.rank??0});
 };
 for(const i of issues){
  if(i.revision_id!==rev||editingTasks.has(i.id)||i.page!==sheet.number&&!i.shape.additional?.length)continue;
  const style=layerStyle(i);
  if(style&&!style.visible)continue;
  const color=style?.color||(i.id===selected?.id?'#2563eb':i.status==='approved'?'#15803d':'#dc2626');
  let sheetIndex=0;
  for(const [index,shape] of taskShapes(i.shape).entries()){
   if((shape.page??i.page)!==sheet.number)continue;
   const partIndex=sheetIndex++;
   const comment=shape.kind==='cloud'&&editingClouds.has(i.id)?'':markComment(shape,i.instruction,index);
   const mark=shapeElement(shape,color,comment,spec,publishedImage(i),style?.color,false,i.correction_number);
   mark.dataset.issue=i.id;
   if(i.shape.additional)mark.dataset.part=index;
   mark.onclick=e=>{
    if(markupTool==='erase'&&!measureMode){
     e.stopPropagation();
     if(!canDeleteMarkup(i))return notify('You cannot delete this markup.');
     if(i.shape.additional?.length)return confirmMarkupDeletion(i,index);
     return confirmMarkupDeletion(i);
    }
    if(markupTool!=='select'||measureMode)return;
    e.stopPropagation();
    if(layers&&(e.ctrlKey||e.metaKey||e.shiftKey)){layers.pick(i,true);renderOverlay();return;}
    safe(()=>openIssue(i,true,'mark',sheet.number,shape,partIndex))();
   };
   if(!index)reactions.badge(mark,i,spec,zoom,sheet.rotation,svg);
   append(mark,i,style);
  }
 }
 for(const item of items){
  const style=layerStyle(item);
  if(style&&!style.visible)continue;
  const color=style?.color||(sheet===currentSheet&&chosen.includes(item.id)?'#2563eb':'#1e40af');
  const mark=shapeElement(item.shape,color,draftComment(item,state),spec,draftImageURL(item),style?.color);
  mark.classList.add('draft-shape');
  mark.dataset.draft=item.id;
  const badge=el('span',draftStatus(item),'draft-status');
  badge.prepend(icon('pen'));
  badge.mark=mark;
  sheet.draftBadges.push(badge);
  sheet.stage.append(badge);
  if(['select','erase'].includes(markupTool)){
   const edge=mark.querySelector(':scope > :is(path,rect,ellipse,polyline,line)');
   if(edge){
    const hit=edge.cloneNode(false);
    hit.setAttribute('vector-effect','non-scaling-stroke');
    hit.setAttribute('stroke-width',10);
    hit.setAttribute('stroke','transparent');
    hit.setAttribute('stroke-dasharray','none');
    hit.setAttribute('fill','none');
    hit.setAttribute('pointer-events','stroke');
    hit.classList.add('draft-hit');
    mark.prepend(hit);
   }
  }
  mark.onclick=event=>{
   if(measureMode||markupTool!=='erase'||event.ctrlKey||event.metaKey||event.shiftKey)return;
   event.stopPropagation();
   if(locked(item))return;
   if(item.shape.locked||savingDrafts.size){notify('Unlock the draft before erasing');return;}
   if(sheet!==currentSheet)activateSheet(sheet);
   selectDraft(item,false,selectedIds(activeDrafts.items,[item.id]));
   runCommand('delete');
  };
  append(mark,item,style);
 }
 for(const {mark} of marks.sort((a,b)=>b.rank-a.rank))layer.append(mark);
 chatReview?.drawFindings(sheet,({shape,instruction},number,active,select)=>{
  const mark=shapeElement(shape,active?'#006b9e':'#396390',instruction,spec);
  mark.dataset.finding=number;
  mark.classList.add('chat-mark');
  if(active)mark.classList.add('current');
  // A cloud's fixed-size comment would obscure adjacent drawings at fit zoom.
  if(!active)mark.querySelector('.cloud-comment')?.remove();
  addCorrectionNumber(mark,shape,spec,number,zoom,sheet.rotation,true);
  mark.onclick=event=>{
   if(markupTool!=='select'||measureMode)return;
   event.stopPropagation();
   select();
  };
  layer.append(mark);
 });
 renderSheetPeers(sheet);
 if(sheet===currentSheet){
  if(markupTool==='select'&&!measureMode&&activeDrafts){
   layer.append(selectionLayer(activeDrafts.items.filter(i=>drawable(i)&&chosen.includes(i.id)),spec,zoom,vertex));
  }
  renderDraftGesture();renderMeasurement();
 }
 if(sheet===currentSheet||sheet.draftBadges.length)scheduleMarkupControls();
}
function renderOverlay(){
 for(const sheet of visibleSheets)renderSheetOverlay(sheet);
 if(currentSheet&&!visibleSheets.has(currentSheet))renderSheetOverlay(currentSheet);
}
function syncObjectPanel(){
 const local=!!draft&&activeDrafts?.items.includes(draft);
 $('objectControls').hidden=!local;
 if(!local)$('linkAddress').disabled=true;
 const recalculate=$('recalculateDimension');
 recalculate.hidden=draft?.shape.kind!=='dimension'||chosen.length!==1;
 recalculate.disabled=!draft||!drawable(draft)||!!draft.shape.locked||savingDrafts.has(draft.id);
 changeEmoji.hidden=!isEmojiPin(draft?.shape);
 if(!changeEmoji.hidden){
  changeEmoji.textContent=draft.shape.label+'  Change emoji';
  changeEmoji.disabled=savingDrafts.has(draft.id)||!drawable(draft)||!!draft.shape.locked;
 }
 if(local&&manifest)showProperties(draft,chosen.length,markupTool==='select',manifest,savingDrafts.has(draft.id)||!drawable(draft),openPage);
 const field=$('labelField');
 const showNote=draft?.taskId&&local&&chosen.length===1;
 $('markNoteField').hidden=!showNote;
 if(showNote){
  const items=activeDrafts.items.filter(i=>i.taskId===draft.taskId);
  options($('markPicker'),items.map((item,index)=>[item.id,partLabel(item.shape,index)]),draft.id);
  $('markPicker').disabled=items.length===1||savingDrafts.has(draft.id);
  const input=$('markNote');
  input.disabled=$('drawingLabel').disabled;
  if(input.value!==markNote(draft.shape))input.value=markNote(draft.shape);
 }
 if(draft?.taskId){
  if(field.parentElement!==$('taskDraft'))$('taskMarks').after(field);
  field.hidden=!showNote||!textKinds.has(draft.shape.kind);
  // Text and destination tools need their own input even with Options closed.
  const text=taskTextTools.has(draft.shape.kind);
  field.classList.toggle('drawing-text',text);
  field.firstChild.textContent='Drawing text';
  $('drawingLabel').placeholder='Text on the drawing';
  $('multiNotice').textContent='Edits apply to the selection. Assigning sends the whole task.';
 }else if(field.parentElement===$('taskDraft')){
  $('urlField').before(field);
  field.classList.remove('drawing-text');
  field.firstChild.textContent='Drawing text';
  $('drawingLabel').placeholder='Use instruction';
  $('multiNotice').textContent='Edits apply to the selection. Save or assign one draft at a time using the picker.';
 }
 if(!changeEmoji.hidden&&chosen.length===1)$('objectCount').textContent='Emoji';
}
function selectObjects(ids,reveal=false){
 if(!ids.length&&draft?.taskId){
  const part=activeDrafts.items.findLast(i=>i.taskId===draft.taskId);
  if(part)ids=[part.id];
 }
 const first=activeDrafts.items.find(i=>i.id===ids[0])??(draft?.taskId?taskItems()[0]:undefined);
 if(ids.length>1){
  const members=new Set(activeDrafts.items.filter(i=>i.taskId===first?.taskId).map(i=>i.id));
  ids=ids.filter(id=>members.has(id));
 }
 selectDraft(first,reveal,ids);
 if(layers){
  layers.pick(first);
  for(const item of activeDrafts.items)if(item!==first&&chosen.includes(item.id))layers.selection.add(item.id);
  layers.render();
 }
 saveSheetDrafts(activeDrafts);
 renderSheetOverlay(currentSheet);
}
function syncPathHint(){
 const use=$('useMeasurement');
 use.hidden=true;
 $('taskDetails').hidden=true;
 if(measurement?.settings){
  const {start,end,settings,reference}=measurement;
  const singleAxis=settings.scaleY===undefined||start.x===end.x||start.y===end.y;
  if(singleAxis){
   $('drawingHint').hidden=false;
   $('finishPath').hidden=true;
   const length=Math.hypot((end.x-start.x)*page.width*settings.scale,
    (end.y-start.y)*page.height*(settings.scaleY??settings.scale));
   const matches=reference&&Math.abs(length-reference.mm)<.05;
   $('drawingTip').textContent=reference?(matches?'Matches PDF label':'PDF label · '+reference.mm):'Known distance?';
   use.textContent=reference?'Calibrate to '+reference.mm+' mm':'Calibrate from this line';
   use.hidden=!!matches;
   return;
  }
 }
 if(measureMode){
  const prompt={measure:'Measure',dimension:'Dimension',area:'Draw viewport',calibrate:'Pick a known length',calibrateY:'Pick a known Y length'};
  $('drawingTip').textContent=prompt[measureMode]+' · '+(measurement?'Choose the other endpoint':'Click two points or drag')+
   (measureMode==='area'?'':' · Shift locks angle'+(ticks.length?' · Alt skips ticks':''));
  $('drawingHint').hidden=false;
  $('finishPath').hidden=true;
  return;
 }
 if(composingTask()&&canCreateMarkup()&&!pendingCommand&&!multi.has(markupTool)){
  $('drawingTip').textContent=$('taskCount').textContent;
  $('taskDetails').hidden=false;
  $('drawingHint').hidden=false;
  $('finishPath').hidden=true;
  return;
 }
 if(markupTool==='pin'&&canCreateMarkup()&&!measureMode&&!pendingCommand&&reviewPanel.dataset.view!=='draft'){
  $('drawingTip').textContent='Click the drawing to add a pin';
  $('drawingHint').hidden=false;
  $('finishPath').hidden=true;
  return;
 }
 if(markupTool==='emoji'&&pendingEmoji&&canCreateMarkup()&&!measureMode){
  $('drawingTip').textContent=pendingEmoji+'  Click the sheet to place your emoji';
  $('drawingHint').hidden=false;
  $('finishPath').hidden=true;
  return;
 }
 if(pendingCommand&&canCreateMarkup()&&!measureMode){
  const pair=['trim','extend','join'].includes(pendingCommand);
  $('drawingHint').hidden=false;
  const label=document.querySelector('[data-modify="'+pendingCommand+'"]').textContent;
  $('drawingTip').textContent=label+' · '+(pair?'Select a line, then Shift-click the second edge':'Select one draft');
  $('finishPath').textContent='Apply';
  $('finishPath').hidden=false;
  $('finishPath').disabled=chosen.length!==(pair?2:1);
  return;
 }
 $('finishPath').textContent='Finish';
 const kind=markupTool,step=pathDraft?.shape.points.length??0;
 const drawing=multi.has(kind)&&canCreateMarkup()&&!measureMode;
 const [min,max]=limits(kind);
 $('drawingHint').hidden=!drawing;
 if(!drawing)return;
 const prompts={arc:['Start','Point on arc','End'],bezier:['Start','First control','Second control','End'],
  cloudCallout:['First corner','Opposite corner','Note position']};
 $('drawingTip').textContent=names[kind]+' · '+(prompts[kind]?.[step]??
   (step?step+' points · Enter or double-click to finish':'Click to add points'));
 $('finishPath').hidden=max!==2048;
 $('finishPath').disabled=step<min;
}
function cancelPath(){
 pathDraft=null;
 syncViewerControls();
 if(overlay)renderDraftGesture();
}
function finishPath(){
 if(!pathDraft)return;
 const {shape,target}=pathDraft;
 if(shape.points.length<limits(shape.kind)[0]){notify('Add more points first');return;}
 pathDraft=null;
 commitDrawing(shape,target);
}
$('objectActions').addEventListener('choose-command',event=>{
 if(composingTask())showTaskOptions(true);
 setMarkupTool('select');
 pendingCommand=event.detail;
 const cmd=$('objectActions').querySelector('[data-command="'+pendingCommand+'"]');
 if(cmd)cmd.closest('details').open=true;
 syncViewerControls();
});
$('finishPath').onclick=()=>{
 if(!pendingCommand)return finishPath();
 runCommand(pendingCommand,pendingCommand==='offset'?$('offsetPoints').valueAsNumber:undefined);
};
$('stopPath').onclick=()=>{
 if(composingTask()&&!measureMode&&!pendingCommand&&!multi.has(markupTool))setReviewView('list');
 setMarkupTool('pan');
};
$('editObjects').onclick=()=>setMarkupTool(markupTool==='select'?'pan':'select');
for(const [id,key] of [['markNote','note'],['drawingLabel','label'],['linkAddress','url'],['linkSheet','sheet']]){
 $(id).oninput=()=>{
  if(!draft||!drawable(draft)||draft.shape.locked||savingDrafts.has(draft.id))return;
  if(key==='note'&&($('markNoteField').hidden||$('markPicker').value!==draft.id))return;
  draft.shape[key]=key==='sheet'?Number($(id).value):$(id).value;
  if(key==='note'){
   if(!usesDrawingLabel(draft.shape))delete draft.shape.label;
   if(!draft.shape.note)delete draft.shape.note;
  }
  if(draft.taskId&&(key==='label'||key==='note')){
   const pick=$('taskMarks').querySelector('[aria-current]');
   if(pick)showMarkRow(pick,draft.shape,$('markPicker').selectedIndex);
  }
  if(key==='note'){
   saveSheetDrafts(activeDrafts);
   if(draft.shape.kind==='cloud')renderSheetOverlay(currentSheet);
   return;
  }
  const link=navigationControl(draft.shape,openPage);
  $('draftLink').replaceChildren(...(link?[link]:[]));
  saveSheetDrafts(activeDrafts);renderSheetOverlay(currentSheet);
 };
}
$('moreTools').parentElement.addEventListener('toggle',event=>{
 if(!event.target.open||!page)return;
 const list=$('bookmarkList');
 list.replaceChildren(el('h4','Bookmarks'));
 const bookmarks=issues.filter(i=>i.revision_id===rev).flatMap(i=>taskShapes(i.shape)
  .filter(shape=>shape.kind==='bookmark').map(shape=>({...i,page:shape.page??i.page,shape})));
 for(const sheet of sheets){
  for(const item of draftsForSheet(sheet.number)?.items??[]){
   if(item.shape.kind==='bookmark')bookmarks.push({...item,page:sheet.number,local:true});
  }
 }
 list.hidden=!bookmarks.length;
 for(const entry of bookmarks.sort((a,b)=>a.page-b.page)){
  list.append(action('Sheet '+entry.page+' · '+(entry.shape.label||entry.instruction||'Bookmark').slice(0,50),async()=>{
   if(!entry.local){
    await openIssue(entry);
    if(selected?.id!==entry.id)return;
   }else{
    if(!await openPage(entry.page))return;
    selectObjects([entry.id]);
   }
   centerOn(entry.shape.points[0].x,entry.shape.points[0].y);
  }));
 }
});
function renderDraftGesture(){
 overlay.querySelector('.draft-gesture')?.remove();
 const pending=gesture?.shape?gesture:pathDraft;
 if(!pending)return;
 const shape=pending.hover?{...pending.shape,points:[...pending.shape.points,pending.hover]}:pending.shape;
 const mark=shapeElement(shape,'#2563eb',pending.target?.instruction);
 if(multi.has(shape.kind)){
  for(const p of pending.shape.points)mark.append(svg('circle',{cx:p.x*page.width,cy:p.y*page.height,r:3/zoom,fill:'#2563eb',stroke:'none'}));
 }
 mark.classList.add('draft-gesture');
 mark.setAttribute('pointer-events','none');
 overlay.append(mark);
}
function point(e){
 const b=stage.getBoundingClientRect(),[x,y]=inverse((e.clientX-b.left)/zoom,(e.clientY-b.top)/zoom,page.width,page.height,currentSheet.rotation);
 return {x:Math.max(0,Math.min(1,x/page.width)),y:Math.max(0,Math.min(1,y/page.height))};
}
function penPressure(event){return event.pointerType==='pen'?Math.round(event.pressure*1000)/1000:.5;}
function startSelection(e,hit){
 const p=toPage(point(e),page),handle=e.target.closest('[data-vertex]');
 const additive=e.shiftKey||e.ctrlKey||e.metaKey;
 if(handle){
  if(e.altKey)return {edit:'move',start:p,original:[draft],copy:true};
  vertex=Number(handle.dataset.vertex);
  return {edit:'vertex',start:p,original:[draft],index:vertex};
 }
 if(!hit&&!additive)layers?.pick(null);
 if(!hit)return {edit:'window',start:p,ids:additive?chosen:[]};
 const ids=selectedIds(activeDrafts.items,[hit]);
 if(additive){
  const keep=chosen.filter(id=>!ids.includes(id)),firstVertex=vertex;
  selectObjects(chosen.includes(hit)?keep:[...keep,...ids]);
  if(chosen[0]===keep[0])vertex=firstVertex;
  return;
 }
 if(!chosen.includes(hit))selectObjects(ids);
 const original=activeDrafts.items.filter(i=>chosen.includes(i.id));
 if(original.some(i=>!drawable(i)))return;
 return {edit:'move',start:p,original,copy:e.altKey};
}
function previewSelection(g,e){
 const p=toPage(point(e),page),delta={x:p.x-g.start.x,y:p.y-g.start.y};
 if(!g.moved&&Math.hypot(delta.x,delta.y)*zoom<3)return;
 g.moved=true;
 const layer=overlay.querySelector('.selection-overlay');
 if(!layer)return;
 layer.replaceChildren();
 g.preview=null;
 if(g.edit==='window'){
  const b=bounds([p,g.start]);
  g.window=b;
  layer.append(svg('rect',{x:b.left,y:b.top,width:b.width,height:b.height,fill:'#0c85bd','fill-opacity':.09,
    stroke:'#0075aa','stroke-width':1/zoom}));
  return;
 }
 if(g.original.some(i=>i.shape.locked)){notify('Unlock selected objects first');return;}
 try{
  g.preview=g.edit==='vertex'?[{...g.original[0],shape:moveVertex(g.original[0].shape,g.index,p,page)}]:
    dragItems(g.original,delta,page);
  for(const item of g.preview){
   const original=g.original.find(i=>i.id===item.id);
   layer.append(shapeElement(item.shape,'#0284c7',draftComment(original),page,draftImageURL(original)));
  }
 }catch(error){notify(error.message);}
}
function finishSelection(g){
 if(!activeDrafts||savingDrafts.size)return;
 const items=activeDrafts.items;
 if(g.original?.some(i=>!drawable(i)))return;
 if(g.edit==='window'){
  const w=g.window;
  const ids=w?items.filter(i=>{
   if(!drawable(i))return false;
   const b=bounds(world(i.shape,page,true));
   return b.left>=w.left&&b.right<=w.right&&b.top>=w.top&&b.bottom<=w.bottom;
  }).map(i=>i.id):[];
  selectObjects([...new Set([...g.ids,...ids])]);
 }else if(g.preview){
  try{
   const changed=g.copy?duplicate(g.preview):g.preview;
   const next=g.copy?items.concat(changed):items.map(i=>changed.find(c=>c.id===i.id)??i);
   applyObjects({items:next,ids:changed.map(i=>i.id)});
  }catch(error){notify(error.message);}
 }else if(!g.moved&&g.edit==='move'){
  selectObjects(chosen,true);
  if(chosen.length===1&&draft.taskId&&!compactLayout.matches)$('markNote').focus();
  if(chosen.length===1&&!draft.taskId&&!draft.editing&&!draft.shape.label&&commentTools.has(draft.shape.kind)){
   $('instruction').focus({preventScroll:true});
  }
 }
 if(g.edit==='vertex')vertex=g.index;
}
function commitDrawing(shape,target){
 if(!canCreateMarkup()||target&&(!activeDrafts.items.includes(target)||savingDrafts.has(target.id)||target.shape.locked))return;
 if(shape.kind==='image'&&(shape.points[0].x===shape.points[1].x||shape.points[0].y===shape.points[1].y)){
  notify('Drag to select the image area');
 }else if(shape.points.length>=limits(shape.kind)[0]){
  const item=target?{...target}:{id:crypto.randomUUID(),layer_id:layers?.current,fromSheet:true};
  const task=!target&&pdfTask();
  if(task){
   const parts=taskItems(task);
   if(parts.length>=maxTaskMarkups){notify('A task can contain up to '+maxTaskMarkups+' markups');renderSheetOverlay(currentSheet);return;}
   if(shape.kind==='image'&&(task.editing||parts.some(i=>i.shape.kind==='image'))){
    notify('A new task supports one image.');setMarkupTool('pan');renderSheetOverlay(currentSheet);return;
   }
   Object.assign(item,{taskId:task.taskId,layer_id:task.layer_id,editing:task.editing});
  }else if(!target&&$('markupMode').value==='task'){
   item.taskId=crypto.randomUUID();
   activeDrafts.tasks[item.taskId]={fromSheet:true,sourcePage:page.page,first:item.id};
  }
  if(!drawable(item)){notify('Choose a visible, unlocked markup layer in Layers');return;}
  if(shape.kind==='region')shape.sheet=target?.shape.sheet??page.page;
  if(target)for(const key of ['label','url','image'])if(target.shape[key]!=null)shape[key]=target.shape[key];
  if(shape.kind==='image'){
   if(!target)item.image=pendingMarkupImage;
   pendingMarkupImage=null;
  }
  item.shape=shape;
  sharedDrafts.add(item);
  if(!target){
   activeDrafts.items.push(item);
   recordDraftChange({kind:'add',id:item.id});
   selectDraft(item,!item.taskId||!compactLayout.matches);layers?.pick(item);saveSheetDrafts(activeDrafts);
  }else applyObjects({items:activeDrafts.items.map(i=>i===target?item:i),ids:[item.id]},true);
  if(shape.kind==='image')setMarkupTool('select');
  if(item.taskId){
   if(isEmojiPin(shape))setMarkupTool('pan');
   if(!compactLayout.matches&&taskTextTools.has(shape.kind))$('drawingLabel').focus();
  }else if(isEmojiPin(shape)||(!target&&commentTools.has(shape.kind))){
   setMarkupTool('pan');
   $('instruction').focus({preventScroll:true});
  }
 }
 syncViewerControls();
 renderSheetOverlay(currentSheet);
}
function symbolAt(start,end){
 const b=bounds(symbolTemplate);
 return symbolTemplate.map(p=>({x:start.x+(p.x-b.left)/(b.width||1)*(end.x-start.x),
  y:start.y+(p.y-b.top)/(b.height||1)*(end.y-start.y)}));
}
view.addEventListener('pointerdown',e=>{
 const layer=e.target.closest('.sheet-overlay');
 if(!layer||e.button!==0||gesture)return;
 const sheet=sheetByNumber.get(Number(layer.closest('.sheet-stage').dataset.sheet));
 if(!sheet?.spec)return;
 const kind=measureMode?null:markupTool;
 const navigate=kind==='pan'||kind==='pdf';
 if(kind==='erase'||kind==='select'&&e.target.closest('[data-issue],.chat-mark'))return;
 if(kind==='pan'&&e.pointerType==='touch')return;
 if(!navigate)picker.clear();
 if(!navigate&&!measureMode&&(!canCreateMarkup()||savingDrafts.size))return;
 const hit=kind==='select'?e.target.closest('[data-draft]')?.dataset.draft:null;
 if(sheet!==currentSheet&&measureMode&&(measureMode!=='measure'||measurement)){
  setMarkupTool('pan');notify('Pick both points on one sheet.');return;
 }
 if(sheet!==currentSheet&&kind!=='pan')activateSheet(sheet);
 if(!navigate&&!measureMode&&!canCreateMarkup())return;
 if((measureMode==='measure'||kind==='dimension')&&!sheetScale()){
  openScale(measureMode??'dimension');return;
 }
 rememberScroll();
 trackSheet=false;
 if(measureMode){
  beginSegment(e);
 }else if(navigate){
  gesture={pan:true,pickPdf:kind==='pdf',x:e.clientX,y:e.clientY,left:view.scrollLeft,top:view.scrollTop};
 }else if(kind==='select'){
  gesture=startSelection(e,hit);
  if(!gesture)return;
 }else{
  const p=point(e);
  const target=!draft?.taskId&&draft?.editing&&draft.shape.kind===kind?draft:null;
  if(!drawable(composingTask()?draft:target??{layer_id:layers?.current})){notify('Choose a visible, unlocked markup layer in Layers');return;}
  if(target?.shape.locked){notify('Unlock the draft before editing');return;}
  if(kind==='image'&&!pendingMarkupImage&&!target)return;
  if(kind==='dimension'){
   measureMode='dimension';
   beginSegment(e,target);
   layer.setPointerCapture(e.pointerId);
   syncViewerControls();renderSheetOverlay(sheet);
   return;
  }
  if(multi.has(kind)){
   pathDraft??={shape:{kind,points:[]},target};
   const pts=pathDraft.shape.points,prev=pts.at(-1);
   pathDraft.hover=null;
   if(!prev||Math.hypot((prev.x-p.x)*page.width,(prev.y-p.y)*page.height)*zoom>1)pts.push(p);
   if(pts.length===limits(kind)[1])finishPath();
   else{syncViewerControls();renderDraftGesture();}
   return;
  }
  const shape=kind==='emoji'?{kind:'pin',points:[p],label:pendingEmoji}
   :{kind,points:single.has(kind)||freehand.has(kind)?[p]:[p,p]};
  if(kind==='brush')shape.pressure=[penPressure(e)];
  gesture={shape,target,start:p};
 }
 gesture.pointerId=e.pointerId;
 layer.setPointerCapture(e.pointerId);
 if(!navigate){syncViewerControls();renderSheetOverlay(sheet);}
});
view.addEventListener('dblclick',()=>{if(pathDraft)finishPath();});
function sampleStroke(g,e){
 const {kind,points,pressure}=g.shape,p=point(e);
 if(isEmojiPin(g.shape)){points[0]=p;return;}
 if(kind==='symbol'&&symbolTemplate){g.shape.points=symbolAt(g.start,p);return;}
 if(freehand.has(kind)){
  const prev=points.at(-1);
  if(points.length<2048&&Math.hypot((prev.x-p.x)*page.width,(prev.y-p.y)*page.height)*zoom>.4){
   points.push({x:Math.round(p.x*1e8)/1e8,y:Math.round(p.y*1e8)/1e8});
   if(pressure)pressure.push(e.type==='pointerup'?pressure.at(-1):penPressure(e));
  }
 }else if(points.length===2)points[1]=p;
}
view.addEventListener('pointermove',e=>{
 if(page&&e.target.closest('.sheet-overlay')===overlay){
  lastPointer=point(e);
  if(measureMode&&measurement&&!gesture)moveSegment(e);
  if(pathDraft){pathDraft.hover=lastPointer;renderDraftGesture();}
 }
 if(gesture?.pointerId!==e.pointerId)return;
 if(gesture.measure)moveSegment(e);
 else if(gesture.pan){
  if(gesture.pickPdf&&Math.hypot(gesture.x-e.clientX,gesture.y-e.clientY)>4)gesture.moved=true;
  view.scrollLeft=gesture.left+gesture.x-e.clientX;
  view.scrollTop=gesture.top+gesture.y-e.clientY;
 }else if(gesture.edit)previewSelection(gesture,e);
 else if(gesture.shape){
  if(gesture.shape.kind==='brush'&&e.pointerType==='pen'){
   for(const sample of e.getCoalescedEvents?.()??[])sampleStroke(gesture,sample);
  }
  sampleStroke(gesture,e);
  renderDraftGesture();
 }
});
view.addEventListener('pointerup',e=>{
 if(gesture?.pointerId!==e.pointerId)return;
 const g=gesture;
 gesture=null;
 if(g.pickPdf&&markupTool==='pdf'&&!g.moved&&Math.hypot(e.clientX-g.x,e.clientY-g.y)<=4)pickDrawing(e);
 else if(g.measure)finishMeasurement(g,e);
 else if(g.edit){
  previewSelection(g,e);finishSelection(g);
  if(g.edit==='window'&&!g.moved)pickDrawing(e);
  syncViewerControls();renderSheetOverlay(currentSheet);
 }else if(g.shape){sampleStroke(g,e);commitDrawing(g.shape,g.target);}
 schedule();
});
function cancelGesture(e){
 if(gesture?.pointerId!==e.pointerId)return;
 const {measure}=gesture;
 gesture=null;
 if(measure)measurement=measureMode=null;
 syncViewerControls();
 renderSheetOverlay(currentSheet);
 schedule();
}
view.addEventListener('pointercancel',cancelGesture);
view.addEventListener('lostpointercapture',cancelGesture);

// Store only changed geometry and removed drafts. Form edits survive geometry undo.
function snapshot(items,next,ids){
 const before=new Map(items.map(i=>[i.id,i])),after=new Map(next.map(i=>[i.id,i]));
 const state=[];
 for(const [id,i] of before){
  if(!after.has(id))state.push({id,item:i});
  else if(after.get(id)!==i)state.push({id,shape:i.shape,group:i.group});
 }
 for(const id of after.keys())if(!before.has(id))state.push({id,added:true});
 const order=items.map(i=>i.id);
 return {kind:'objects',state,order,ids};
}
function applyObjects({items,ids},reveal=false){
 const old=activeDrafts.items;
 if(items!==old){
  if(draft?.taskId){
   const parts=taskEntries().filter(entry=>entry.state!==activeDrafts).map(entry=>entry.item)
    .concat(items.filter(i=>i.taskId===draft.taskId));
   if(parts.length>maxTaskMarkups)throw Error('A task can contain up to '+maxTaskMarkups+' markups');
   if(parts.filter(i=>i.shape.kind==='image').length>1)throw Error('A task supports one image.');
  }
  recordDraftChange(snapshot(old,items,chosen));
  for(const item of old)if(!items.includes(item))releaseDraftImage(item);
  activeDrafts.items=items;
 }
 selectObjects(ids,reveal);
}
function restoreObjects(change,to){
 const items=activeDrafts.items,lookup=new Map(items.map(i=>[i.id,i]));
 for(const entry of change.state){
  const i=lookup.get(entry.id);
  if(entry.added)lookup.delete(entry.id);
  else if(entry.item)lookup.set(entry.id,entry.item);
  else{
   // Geometry undo must keep notes typed after moving or resizing the mark.
   const shape={...entry.shape};
   if(i.taskId){
    if(i.shape.note)shape.note=i.shape.note;
    else delete shape.note;
   }
   lookup.set(entry.id,{...i,shape,group:entry.group});
  }
  if(i)releaseDraftImage(i);
 }
 const next=change.order.map(id=>lookup.get(id)).filter(Boolean);
 const ordered=new Set(change.order);
 for(const item of lookup.values())if(!ordered.has(item.id))next.push(item);
 to.push(snapshot(items,next,chosen));
 activeDrafts.items=next;
 selectObjects(change.ids);
}
async function runCommand(command,value){
 if(!canCreateMarkup()||savingDrafts.size||gesture||!activeDrafts||pathDraft)return;
 try{
  if(command==='repeat'){
   if(!lastCommand)throw Error('Choose a drawing tool or edit command first');
   if(lastCommand.tool)return chooseMarkupTool(lastCommand.tool);
   ({command,value}=lastCommand);
  }
  if(command==='reuse'&&draft?.shape.kind==='symbol'){
   symbolTemplate=structuredClone(draft.shape.points);setMarkupTool('symbol');
   notify('Drag to place a copy of your symbol');return;
  }
  const state=activeDrafts,items=state.items,ids=chosen;
  if(draft?.taskId&&command==='group')throw Error('These markups already belong to one task.');
  if(items.some(i=>ids.includes(i.id)&&!drawable(i)))throw Error('Choose a visible, unlocked layer');
  if(command==='convert'&&value==='dimension'&&!sheetScale()){
   openScale(()=>runCommand(command,value));return;
  }
  const result=await manipulate(items,ids,command,page,{value,index:vertex,scale:dimensionScale});
  if(state!==activeDrafts||state.items!==items||chosen!==ids||savingDrafts.size)return;
  pendingCommand=null;
  if(command==='similar')result.ids=result.ids.filter(id=>items.some(i=>i.id===id&&i.taskId===draft?.taskId&&drawable(i)));
  applyObjects(result);
  if(command!=='delete')lastCommand={command,value};
  notify('');
 }catch(error){notify(error.message);}
}
setupCommands(runCommand);
$('objectActions').addEventListener('keydown',event=>{
 if(event.key!=='Enter'||event.target.type!=='number')return;
 event.preventDefault();
 runCommand(event.target.id==='turnDegrees'?'rotate':'offset',event.target.valueAsNumber);
});
function clearDraftRedo(state=activeDrafts){
 for(const {item} of state.redo)if(item)releaseDraftImage(item);
 state.redo=[];
}
function recordDraftChange(change,state=activeDrafts){
 state.undo.push(change);
 if(state.undo.length>100)state.undo.shift();
 clearDraftRedo(state);
}
function changeDraftHistory(undoing){
 const {items,undo,redo}=activeDrafts;
 if(savingDrafts.size||gesture||pathDraft)return;
 const change=(undoing?undo:redo).pop();
 if(!change)return;
 if(change.kind==='objects')return restoreObjects(change,undoing?redo:undo);
 const insert=undoing===(change.kind==='remove');
 let item;
 if(insert){
  ({item}=change);
  items.splice(change.index,0,item);
  (undoing?redo:undo).push({kind:change.kind,id:change.id});
 }else{
  const index=items.findIndex(entry=>entry.id===change.id);
  if(index<0){syncViewerControls();return;}
  [item]=items.splice(index,1);
  (undoing?redo:undo).push({...change,item,index});
 }
 const sibling=item.taskId&&(items.findLast(i=>i.taskId===item.taskId)??taskItems(item)[0]);
 selectDraft(insert?item:draft===item?sibling||items.at(-1):draft,!undoing&&insert);
 saveSheetDrafts(activeDrafts);
 layers?.render();
 renderOverlay();
}
$('undo').onclick=()=>changeDraftHistory(true);
$('redo').onclick=()=>changeDraftHistory(false);
$('instruction').parentElement.after(quickComments($('instruction')));
$('reviewDecision').append(quickComments($('reviewNote')));
$('instruction').oninput=()=>{
 updateDraftDetails();
 if(draft)renderSheetOverlay(currentSheet);
};
for(const id of ['priority','due'])$(id).onchange=()=>{updateDraftDetails();syncAssignSubmit();};

function releaseDraftImage(item){
 const url=draftImageURLs.get(item);
 if(url)URL.revokeObjectURL(url);
 draftImageURLs.delete(item);
}
function removeDraft(state,item){
 if(item.taskId){
  delete state.tasks[item.taskId];
  for(const sheet of state.pdf.sheets.values())removeSheetParts(sheet,item);
 }else removeSheetParts(state,item);
}
function removeSheetParts(state,item){
 const removed=new Set(item.taskId?state.items.filter(i=>i.taskId===item.taskId):[item]);
 for(const part of removed)releaseDraftImage(part);
 state.items=state.items.filter(entry=>!removed.has(entry));
 const ids=new Set([...removed].map(part=>part.id));
 if(item.taskId){
  // Deleted or undone members can also be in the history without being on the sheet.
  for(const change of [...state.undo,...state.redo]){
   for(const entry of change.state??[change])if(entry.item?.taskId===item.taskId)ids.add(entry.id);
  }
 }
 if(!ids.size)return;
 // A join/union may also have consumed other drafts. Walk dependencies backwards
 // so undo cannot restore a consumed object or drop an unrelated survivor.
 for(const key of ['undo','redo']){
  const unavailable=new Set(ids);
  const kept=[];
  for(const change of state[key].toReversed()){
   if(unavailable.has(change.id))continue;
   if(change.kind==='objects'){
    if(change.state.some(entry=>unavailable.has(entry.id))){
     for(const entry of change.state)if(entry.item)unavailable.add(entry.id);
     continue;
    }
    change.order=change.order.filter(id=>!unavailable.has(id));
    change.ids=change.ids.filter(id=>!unavailable.has(id));
   }
   kept.push(change);
  }
  state[key]=kept.reverse();
 }
 if(ids.has(state.selected))state.selected=state.items.at(-1)?.id;
 saveSheetDrafts(state);
}
function draftContent({shape,instruction,priority='normal',due,image},standalone){
 const payload=standalone?{shape,instruction}:{shape,instruction,priority,due:due||null};
 if(shape.kind==='image'&&image)payload.image=image;
 return payload;
}
function publishDraft(item,revision,sheet){
 const {assignee}=item,standalone=!assignee;
 return api('/documents/'+doc.id+(standalone?'/markups':'/issues'),{method:'POST',body:{
  ...draftContent(item,standalone),revision,page:sheet,...(standalone?{}:{assignee}),
  ...(layers?{layer_id:layerStyle(item).id}:{})}});
}
$('assignForm').onsubmit=safe(async event=>{
 event.preventDefault();
 if(!draft||!drawable(draft)||savingDrafts.has(draft.id))return;
 updateDraftDetails();
 const item=draft, state=activeDrafts;
 const {editing}=item,entries=taskEntries(),parts=entries.map(entry=>entry.item);
 if(parts.some(i=>!drawable(i)||i.layer_id!==item.layer_id))throw Error('Choose one visible, unlocked layer for this task.');
 if(item.taskId&&(gesture||pathDraft||measurement))throw Error('Finish drawing first.');
 const form=draftForm();
 if(item.taskId&&!form.assignee)throw Error('Select a person for this task.');
 // The existing attachment endpoint authorizes the image on the primary shape.
 const first=entries.find(e=>e.item.shape.kind==='image')??entries.find(e=>e.item.id===form.first)??entries[0];
 const onSheet=entry=>({...entry.item.shape,page:entry.number});
 const content=item.taskId?{...first.item,...form,shape:{...onSheet(first),additional:entries.filter(e=>e!==first).map(onSheet)}}:item;
 checkedTaskShape(content.shape,manifest.pages.length);
 if(item.taskId&&form.instruction?.trim()==='')throw Error('Add task instructions first.');
 const standalone=standaloneDraft();
 for(const part of parts)savingDrafts.add(part.id);
 syncObjectPanel();
 syncAssignSubmit();
 syncViewerControls();
 try{
  const result=editing
   ?await api(standalone?'/markups/'+editing.id:'/issues/'+editing.id+'/markup',{method:'PATCH',body:{
    ...draftContent(content,standalone),version:editing.version}})
   :await publishDraft(content,rev,first.number);
  removeDraft(state,item);
  if(state.pdf===activeDrafts?.pdf&&parts.includes(draft)){
   selectDraft(activeDrafts.items.at(-1));
   if(!draft||item.taskId){
    setMarkupTool('pan');
    selected=result;
    renderDetail();
    setReviewView('detail');
   }
  }else syncDraftPicker();
  applyIssue(result);
  if(result.revision_id===rev)layers?.pick(result);
  if(standalone)return;
  refreshInbox().catch(()=>{});
  refreshWork().catch(()=>{});
 }finally{
  for(const part of parts)savingDrafts.delete(part.id);
  syncObjectPanel();
  syncAssignSubmit();
  syncViewerControls();
 }
});
async function editMarkup(i){
 if(!canEditMarkup(i))return;
 const picked=$('detail').querySelector('.task-mark [aria-current]');
 const markIndex=selected?.id===i.id&&picked?Number(picked.dataset.index):0;
 if(rev!==i.revision_id||!taskSheets(i).some(sheet=>sheet.page===page?.page))await openIssue(i,false);
 if(rev!==i.revision_id||!activeDrafts)return;
 let item=activeDrafts.items.find(entry=>entry.editing?.id===i.id);
 if(!item){
  const existing=draftEntries.find(entry=>entry.item.editing?.id===i.id);
  if(existing)return openDraft(existing);
  const form={instruction:i.instruction,assignee:i.assignee,priority:i.priority,due:i.due};
  const editing={id:i.id,version:i.version,standalone:i.status==='markup'};
  const taskId=i.shape.additional?crypto.randomUUID():null;
  if(taskId)activeDrafts.tasks[taskId]=form;
  for(const sheet of taskSheets(structuredClone(i))){
   const state=draftsForSheet(sheet.page);
   const parts=taskShapes(sheet.shape).map(({page,...shape})=>({
    id:crypto.randomUUID(),layer_id:i.layer_id,editing,shape,...(taskId?{taskId}:form)
   }));
   if(state===activeDrafts)item=parts[markIndex]??parts[0];
   if(taskId&&sheet.page===i.page)form.first=parts[0].id;
   // Opening a task edit is one operation. Undo on one sheet must never
   // implicitly drop that sheet from a later save.
   if(!taskId)recordDraftChange({kind:'add',id:item.id},state);
   state.items.push(...parts);
   saveSheetDrafts(state);
  }
 }
 selectDraft(item,true);
 setMarkupTool('select');
 saveSheetDrafts(activeDrafts);
 renderOverlay();
}
$('cancelDraft').onclick=()=>{
 if(!draft||!drawable(draft)||savingDrafts.has(draft.id))return;
 if(draft.taskId&&taskItems().length>1&&!confirm('Discard this task draft and all its markups?'))return;
 removeDraft(activeDrafts,draft);
 selectDraft(activeDrafts.items.at(-1));
 setMarkupTool('pan');
 if(!draft)setReviewView(selected?'detail':'list');
 layers?.pick(draft);
 renderOverlay();
};
const statusIcons={markup:'pen',open:'open',in_progress:'play',pending_approval:'clock',approved:'check',revision_requested:'revise'};
function statusChip(status){
 const chip=setIcon(el('span',null,'status-chip'),statusIcons[status]??'open',fmt(status));
 chip.setAttribute('role','img');
 chip.dataset.status=status;
 return chip;
}
function iconValue(name,label,value){
 const item=el('small',null,'meta');
 item.title=label;
 item.append(icon(name),document.createTextNode(value));
 return item;
}
let personalMarkups=false;
for(const id of ['myMarkups','allMarkups'])$(id).onclick=()=>{
 personalMarkups=id==='myMarkups';
 if($('filter').value==='mine')$('filter').value='all';
 renderList();
};
function renderList(){
 const filter=$('filter').value,priority=$('priorityFilter').value,employee=$('employeeFilter').value;
 $('myMarkups').setAttribute('aria-pressed',String(personalMarkups));
 $('allMarkups').setAttribute('aria-pressed',String(!personalMarkups));
 const scoped=personalMarkups?issues.filter(i=>i.assignee===me.id||i.reviewer===me.id||i.author===me.id||i.history?.[0]?.actor===me.id):issues;
 const total=scoped.filter(i=>i.status!=='markup').length;
 const approved=scoped.filter(i=>i.status==='approved').length;
 const waiting=scoped.filter(i=>i.status==='pending_approval').length;
 $('markupProgress').hidden=!total;
 $('markupSummary').textContent=approved+' of '+total+' approved'+(waiting?' · '+waiting+' in review':'');
 $('markupMeter').max=total||1;
 $('markupMeter').value=approved;
 const visible=scoped.filter(i=>(filter==='all'||(filter==='mine'?i.assignee===me.id:i.status===filter))&&
  (priority==='all'||i.priority===priority)&&(employee==='all'||i.assignee===employee));
 $('markupEmpty').hidden=!!visible.length;
 $('markupEmpty').textContent=scoped.length?'No markups match these filters.':
  personalMarkups?'No markups created by you or assigned to you in this PDF.':'No markups in this PDF yet.';
 $('issueCount').textContent=visible.length;
 $('toggleFilters').dataset.active=filter!=='all'||priority!=='all'||employee!=='all';
 visible.sort((a,b)=>Number(a.status==='approved')-Number(b.status==='approved')||
  (a.correction_number??Infinity)-(b.correction_number??Infinity));
 $('issueList').replaceChildren(...visible.map(i=>{
  const button=action(null,()=>openIssue(i,true,'sidebar'),'issue');
  button.dataset.status=i.status;
  const info=el('span',null,'issue-info');
  info.append(correctionStatus(i),iconValue('pages','Sheets',taskSummary(i)));
  const owner=el('span',null,'issue-info');
  if(i.status==='markup')owner.append(iconValue('user','Author',i.author===me.id?'You':name(i.author)));
  else owner.append(iconValue('user','Assignee',i.assignee===me.id?'You':name(i.assignee)),iconValue('flag','Priority',i.priority));
  button.append(info,el('span',markupTitle(i),'issue-title'),owner);
  button.classList.toggle('selected',i.id===selected?.id);
  let card=button;
  if(canDeleteMarkup(i)){
   card=el('div',null,'issue-with-delete');
   const label=i.shape.additional?'Delete task':'Delete markup';
   card.append(button,iconAction('trash',label,()=>confirmMarkupDeletion(i),'issue-delete danger'));
  }
  if(i.revit){
   const row=el('div',null,'linked-issue');
   row.append(card,revitActions(i,true));
   return row;
  }
  return card;
 }));
}
async function openIssue(i,followRevit=true,source,number=i.page,part=null,partIndex=null){
 const request=++issueLoad;
 let detail;
 if(doc?.id!==i.document_id){
  $('documents').value=i.document_id;
  if(!await openDocument(i.document_id,i.revision_id,number))return;
  detail=issues.find(x=>x.id===i.id);
 }else if(rev!==i.revision_id){
  $('revisions').value=i.revision_id;
  if(!await openRevision(i.revision_id,number))return;
 }
 if(request!==issueLoad||!page)return;
 // The authorized list already has the shape. Start moving while details load.
 const fromList=source==='sidebar'||!!part;
 const target=part?{shape:part,anchor:part.points[0]}:taskSheets(i).find(sheet=>sheet.page===number);
 if((fromList||page.page!==number)&&!await openPage(number,false,fromList?target:null))return;
 if(request!==issueLoad)return;
 const nav=navigation,rid=rev;
 detail=detail??(i.status==='markup'?issues.find(item=>item.id===i.id):await api('/issues/'+i.id));
 if(!detail||request!==issueLoad||nav!==navigation||rid!==rev||page?.page!==number)return;
 showIssue(detail,followRevit,!fromList);
 if(partIndex!=null&&selected?.id===i.id&&detail.version===i.version){
  const marks=$('detail').querySelector('.task-marks');
  const row=marks?.querySelector('[data-index="'+partIndex+'"]');
  if(row){
   row.setAttribute('aria-current','true');
   revealTaskSelection(marks);
   scheduleMarkupControls();
  }
 }
}
function showIssue(issue,followRevit=true,focus=true){
 if(deletedMarkups.has(issue.id))return;
 layers?.pick(issue);
 selected=issue;renderList();renderOverlay();renderDetail();setReviewView('detail',true);
 if(focus)focusIssue(taskSheets(issue).find(sheet=>sheet.page===page.page));
 if(followRevit)smartSync.opened(issue,()=>selected?.id===issue.id&&sameTarget(selected.revit,issue.revit)&&
  rev===issue.revision_id&&taskSheets(issue).some(i=>i.page===page?.page)&&reviewPanel.dataset.view==='detail');
 const url=new URL(location.href);
 if(issue.status==='markup')url.searchParams.delete('issue');
 else url.searchParams.set('issue',issue.id);
 history.replaceState(null,'',url);
}
function centerOn(x,y){
 sheetTurn.stop();
 cancelSheetScroll(false);
 fitView=false;
 layoutSheets();
 view.scrollBy(...sheetOffset(currentSheet,x,y));
 rememberScroll();
 trackSheet=false;
 schedule();
}
function markupTarget(i,fitBounds){
 const pts=i.shape?taskShapes(i.shape).flatMap(shape=>world(shape,page,true)):[toPage(i.anchor,page)];
 const box=bounds(pts);
 if(i.shape?.additional?.length)fitBounds=true;
 const spanX=Math.max(160,box.width),spanY=Math.max(120,box.height);
 const [w,h]=dimensions(spanX,spanY,currentSheet.rotation);
 // Keep the fixed-size draft number visible beyond the shape's bounds.
 const padding=fitBounds?96:48;
 const focusZoom=Math.min(2.5,(view.clientWidth-padding)/w,(view.clientHeight-padding)/h);
 return {x:box.x/page.width,y:box.y/page.height,scale:fitBounds?Math.max(.05,focusZoom):Math.max(zoom,focusZoom)};
}
function focusIssue(i,fitBounds=false){
 if(!page||!i?.anchor)return;
 const {x,y,scale}=markupTarget(i,fitBounds);
 zoom=scale;
 centerOn(x,y);
}

// Measure in viewport pixels after layout, so different sheet sizes, rotation,
// fixed gaps and the appearance of scrollbars cannot shift the final point.
function sheetOffset(sheet,x=.5,y=.5){
 const b=sheet.stage.getBoundingClientRect(),v=view.getBoundingClientRect();
 const [rx,ry]=forward(x,y,1,1,sheet.rotation);
 return [b.left+b.width*rx-v.left-view.clientWidth/2,b.top+b.height*ry-v.top-view.clientHeight/2];
}
function showTravelSheets(show,anchor){
 const [x,y]=sheetOffset(anchor);
 for(const sheet of sheets)sheet.stage.hidden=!show&&sheet!==anchor;
 const [afterX,afterY]=sheetOffset(anchor);
 view.scrollBy(afterX-x,afterY-y);
 rememberScroll();
}
function finishMarkupMotion(interrupted){
 const {across,target}=markupMotion;
 const nearest=interrupted&&across?sheetAt(view.getBoundingClientRect().top+view.clientHeight/2):target;
 markupMotion=null;
 if(nearest?.spec&&nearest!==currentSheet)activateSheet(nearest);
 if(singlePage&&across)showTravelSheets(false,currentSheet);
 if(interrupted&&target!==currentSheet&&!visibleSheets.has(target)&&!target.preparedImage?.ready)clearTiles(target,true);
 resumeDetail();
 schedule();
}
function moveToMarkup(target,item){
 cancelWheelZoom();
 sheetTurn.stop();
 const source=currentSheet,across=source!==target;
 const animate=!matchMedia('(prefers-reduced-motion: reduce)').matches;
 // Temporarily expose the stack in single-page mode, anchored to the old
 // sheet. Restore the chosen layout even if the user interrupts the trip.
 if(animate)markupMotion={across,target};
 if(animate&&singlePage&&across)showTravelSheets(true,source);
 if(across)activateSheet(target);
 const {x,y,scale}=markupTarget(item,true);
 if(!animate){
  zoom=scale;
  centerOn(x,y);
  return;
 }
 trackSheet=fitView=false;
 rememberScroll();
 if(browserPDF&&target.spec.prepared)showPreparedSheet(target,true);
 const steps=markupSteps(zoom,scale,across?fitZoom():zoom,Math.abs(source.index-target.index));
 function next(start){
  const step=steps.shift(),initial=zoom;
  const offset=()=>step.point==='mark'?sheetOffset(target,x,y):sheetOffset(step.point==='source'?source:target);
  const [dx,dy]=offset();
  function move(now){
   const pose=markupFrame(initial,step,now-start);
   if(zoom!==pose.zoom){
    zoom=pose.zoom;
    layoutSheets();
   }
   const [left,top]=offset();
   view.scrollBy(left-dx*(1-pose.progress),top-dy*(1-pose.progress));
   rememberScroll();
   deferDetail();
   schedule();
   if(pose.progress<1)sheetScroll=requestAnimationFrame(move);
   else if(steps.length)next(now);
   else{
    sheetScroll=0;
    finishMarkupMotion(false);
   }
  }
  sheetScroll=requestAnimationFrame(move);
 }
 next(performance.now());
}
const deletedMarkups=new Set();
const deleteMarkupDialog=$('deleteMarkupDialog');
let markupToDelete;

function markupTitle(item){
 if(isEmojiPin(item.shape))return [item.shape.label,item.instruction].filter(Boolean).join(' ');
 return item.instruction||item.shape.label||toolButtons.find(b=>b.dataset.tool===item.shape.kind)?.getAttribute('aria-label')||'Markup';
}
function canDeleteMarkup(issue){
 if(!issue||!drawable(issue)||deletedMarkups.has(issue.id))return false;
 if(issue.status==='markup')return issue.author===me.id;
 return me.role==='reviewer'&&issue.reviewer===me.id||
  issue.status==='open'&&issue.history?.[0]?.version===0&&issue.history[0].actor===me.id;
}
function canEditMarkup(issue){
 if(issue.status==='markup')return canDeleteMarkup(issue);
 if(issue.status==='open'&&issue.reviewer===me.id)return me.role==='reviewer'&&canDeleteMarkup(issue);
 return issue.assignee===me.id&&canReceiveCorrection(me)&&activeCorrection.has(issue.status)&&drawable(issue)&&!deletedMarkups.has(issue.id);
}
function currentTaskPart(issue){
 if(selected?.id!==issue.id||!issue.shape.additional?.length)return null;
 const row=$('detail').querySelector('.task-mark [aria-current][data-part]');
 return row?Number(row.dataset.part):null;
}
function canRemoveTaskMark(issue,index){
 if(!canDeleteMarkup(issue)||issue.status!=='open'||!issue.shape.additional?.length||!Number.isInteger(index))return false;
 const mark=index===0?issue.shape:issue.shape.additional[index-1];
 return !!mark&&!mark.locked;
}
function deleteSelectedMark(issue){
 if(!issue.shape.additional?.length)return confirmMarkupDeletion(issue);
 const index=currentTaskPart(issue);
 if(index===null)return notify('Select the markup you want to delete.');
 confirmMarkupDeletion(issue,index);
}
function confirmMarkupDeletion(issue,index=null){
 if(!canDeleteMarkup(issue)||document.querySelector('dialog[open]'))return;
 if(index!==null&&!canRemoveTaskMark(issue,index))return notify('This markup cannot be removed. Check its lock and task status.');
 if(index!==null&&draftEntries.some(({item})=>item.editing?.id===issue.id)){
  return notify('Finish or discard your task edits first.');
 }
 markupToDelete={issue,index};
 const wholeTask=index===null&&!!issue.shape.additional;
 const submit=$('confirmDeleteMarkup');
 submit.disabled=false;
 submit.textContent=wholeTask?'Delete task':'Delete markup';
 $('deleteMarkupHeading').textContent=wholeTask?'Delete entire task?':index===null?'Delete markup?':'Delete this markup?';
 if(index!==null){
  const parts=taskShapes(issue.shape),part=parts[index],sheet=part.page??issue.page;
  const local=parts.slice(0,index).filter(p=>(p.page??issue.page)===sheet).length;
  const note=markNote(part).trim()||(!isEmojiPin(part)&&part.label);
  $('deleteMarkupDescription').textContent='Sheet '+sheet+' · '+partLabel(part,local)+(note?'\n'+note:'');
  $('deleteMarkupEffect').textContent='Only this markup will be removed. The task will stay assigned with '+taskCount(parts.length-1)+'.';
 }else{
  $('deleteMarkupDescription').textContent=markupTitle(issue);
  const effect=$('deleteMarkupEffect');
  if(wholeTask&&issue.shape.additional.length){
   effect.textContent='This deletes the task and all '+taskCount(issue.shape.additional.length+1)+' for everyone. To delete just one, cancel and use the trash icon beside that markup inside the task.';
  }else if(wholeTask)effect.textContent='This deletes the task and its last markup for everyone.';
  else effect.textContent=issue.status==='markup'?'This removes the markup from the drawing for everyone.':'This removes the markup and its correction from the drawing and My work.';
 }
 $('deleteMarkupError').textContent='';
 deleteMarkupDialog.showModal();
}
$('deleteMarkupForm').onsubmit=async event=>{
 event.preventDefault();
 if(!markupToDelete)return;
 const {issue,index}=markupToDelete;
 if(!canDeleteMarkup(issue)||pendingActions.has(issue.id))return;
 const buttons=[...event.currentTarget.querySelectorAll('button')];
 buttons.forEach(button=>button.disabled=true);
 pendingActions.add(issue.id);
 $('deleteMarkupError').textContent='';
 try{
  const path=issue.status==='markup'?'/markups/'+issue.id:'/issues/'+issue.id+(index===null?'/markup':'/task-mark');
  const body={version:issue.version};
  if(index!==null)body.index=index;
  const result=await api(path,{method:'DELETE',body});
  applyIssue(result);
  deleteMarkupDialog.close();
  if(index!==null)scheduleCounters();
  notify(index===null&&issue.shape.additional?'Task deleted':'Markup deleted');
 }catch(error){
  if(error.status===409){
   try{
    const latest=issue.status==='markup'?(await api('/documents/'+issue.document_id+'/markups?id='+issue.id))[0]:await api('/issues/'+issue.id);
    if(latest)applyIssue(latest);
   }catch{}
   markupToDelete=null;
   $('deleteMarkupError').textContent='This markup changed. Close this window and select it again.';
  }else $('deleteMarkupError').textContent=error.message;
 }finally{
  pendingActions.delete(issue.id);
  buttons.forEach(button=>button.disabled=false);
  if(!markupToDelete)$('confirmDeleteMarkup').disabled=true;
 }
};
deleteMarkupDialog.addEventListener('cancel',event=>{
 if(markupToDelete&&pendingActions.has(markupToDelete.issue.id))event.preventDefault();
});
deleteMarkupDialog.addEventListener('close',()=>{
 if(deleteMarkupDialog.open)return;
 markupToDelete=null;
 if(markupTool==='select')document.querySelector('[data-tool="select"]')?.focus({preventScroll:true});
});

function rememberMarkupDeletion(id){
 if(deletedMarkups.has(id))return;
 deletedMarkups.add(id);
 replyDrafts.delete(id);
 setReplyScreenshot(id,null);
 if(selected?.id===id){
  selected=null;
  ++issueLoad;
  renderDetail();
  if(reviewPanel.dataset.view==='detail')setReviewView('list');
  const url=new URL(location.href);
  if(url.searchParams.get('issue')===id){
   url.searchParams.delete('issue');
   history.replaceState(null,'',url);
  }
 }
 for(const state of sheetDrafts.values()){
  const item=state.items.find(entry=>entry.editing?.id===id);
  if(item){
   const active=taskItems(item,state).includes(draft);
   removeDraft(state,item);
   if(active){
    selectDraft(activeDrafts.items.at(-1));
    setMarkupTool('pan');
    if(!draft)setReviewView('list');
   }else syncDraftPicker();
  }
 }
 for(const view of workViews??[]){
  if(view.items)view.items=view.items.filter(item=>item.id!==id);
  if(view.selection?.id===id)view.selection=view.issue=null;
 }
 if(workItems)workItems=workItems.filter(item=>item.id!==id);
 if(workDialog.open&&workSelection?.id===id){
  workRequest?.abort();
  workRequest=null;
  workSelection=workIssue=null;
  workDialog.dataset.thread='false';
  workDetail.replaceChildren();
 }
 if(workDialog.open&&workHistory!==undefined)renderWorkItems();
 scheduleCounters();
}

function applyIssue(item){
 smartSync.changed();
 if(item.deleted_at){
  rememberMarkupDeletion(item.id);
  if(doc?.id===item.document_id){
   issues=issues.filter(issue=>issue.id!==item.id);
   renderList();
   renderOverlay();
  }
  return;
 }
 if(deletedMarkups.has(item.id))return;
 if(item.status!=='markup')updateWorkThread(item);
 if(doc?.id!==item.document_id)return;
 const existing=issues.find(issue=>issue.id===item.id);
 if(existing&&existing.version>item.version)return;
 issues=existing?issues.map(issue=>issue.id===item.id?item:issue):[...issues,item];
 if(selected?.id===item.id){selected=item;renderDetail();syncTaskBadges();}
 renderList();
 renderOverlay();
}

const pendingActions=new Set();
async function change(i,target,extra={},onSaved){
 if(pendingActions.has(i.id))return;
 pendingActions.add(i.id);
 const buttons=()=>selected?.id===i.id?$('detail').querySelectorAll('button'):[];
 for(const button of buttons())button.disabled=true;
 try{
  const result=await api('/issues/'+i.id+'/transition',{method:'POST',body:{version:i.version,target,...extra}});
  onSaved?.();
  applyIssue(result);
  (workDialog.open?refreshWorkPanel():refreshWork()).catch(()=>{});
  if(workDialog.open&&workHistory)refreshWork().catch(()=>{});
  refreshInbox().catch(()=>{});
  return result;
 }catch(error){
  try{applyIssue(await api('/issues/'+i.id));}catch{}
  throw error;
 }finally{
  pendingActions.delete(i.id);
  for(const button of buttons())button.disabled=false;
 }
}

const correctionStatuses = {
 open:'To do', in_progress:'In progress', pending_approval:'Awaiting review',
 approved:'Done', revision_requested:'Changes requested'
};
const activeCorrection = new Set(['open','in_progress','revision_requested']);
const replyDrafts = new Map(), sendingReplies = new Set();
const replyScreenshots = new Map();

function screenshotPreview(src){
 const image=el('img');
 image.src=src;
 image.alt='Drawing screenshot';
 image.loading='lazy';
 const button=action(null,()=>{
  const dialog=el('dialog',null,'screenshot-view');
  dialog.setAttribute('aria-label','Drawing screenshot');
  const full=new Image();
  full.alt=image.alt;
  full.src=src;
  const close=iconAction('close','Close screenshot',()=>dialog.close());
  dialog.append(close,full);
  dialog.onclose=()=>dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
 },'screenshot-preview');
 button.title='Enlarge screenshot';
 button.setAttribute('aria-label',button.title);
 button.append(image);
 return button;
}
function setReplyScreenshot(id,blob){
 const previous=replyScreenshots.get(id);
 if(previous)URL.revokeObjectURL(previous.url);
 if(blob)replyScreenshots.set(id,{blob,url:URL.createObjectURL(blob)});
 else replyScreenshots.delete(id);
 for(const thread of document.querySelectorAll('.correction-thread')){
  if(thread.dataset.issue===id)thread.renderScreenshot();
 }
}
async function captureReply(i,fromWork){
 const active=()=>!deletedMarkups.has(i.id)&&(fromWork?workDialog.open&&workSelection?.id===i.id:selected?.id===i.id);
 const correctDrawing=()=>doc?.id===i.document_id&&rev===i.revision_id&&page;
 if(!correctDrawing()||fromWork&&(selected?.id!==i.id||!taskSheets(i).some(sheet=>sheet.page===page.page))){
  await openIssue(i,false);
 }
 if(!active())return;
 if(!correctDrawing())throw Error('Open the drawing before capturing a screenshot.');
 const valid=()=>active()&&correctDrawing();
 sheetTurn.stop();
 const blob=await selectScreenshot({viewport:view,sheets:()=>visibleSheets,valid});
 if(!valid())return;
 if(blob)setReplyScreenshot(i.id,blob);
 const parent=fromWork?workDetail:$('detail');
 const field=parent.querySelector('.correction-compose textarea');
 field?.focus({preventScroll:true});
 field?.closest('form').scrollIntoView({block:'nearest'});
}

function correctionStatus({status,correction_number}){
 const badge=el('span',null,'correction-status');
 badge.dataset.status=status;
 const label=correctionLabel(correction_number);
 if(label)badge.append(el('strong',label,'correction-ref'));
 badge.append(statusChip(status),el('span',correctionStatuses[status]??fmt(status)));
 return badge;
}
function evidenceLink(issueId,id,label){
 const link=el('a',label);
 link.href='/api/issues/'+issueId+'/attachments/'+id;
 return link;
}
const workMessageTime=new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
function correctionMessage(actor,text,at,label){
 const entry=el('article',null,'correction-message');
 entry.classList.toggle('own-message',actor===me.id);
 const byline=el('div',null,'message-byline');
 byline.append(el('strong',name(actor)));
 if(label)byline.append(el('span',label,'meta'));
 if(at){
  const date=new Date(at);
  const time=el('time',Number.isNaN(date.valueOf())?at:workMessageTime.format(date));
  time.dateTime=at;
  time.title=date.toLocaleString();
  byline.append(time);
 }
 entry.append(byline);
 if(text)entry.append(el('p',text));
 return entry;
}
// Keep edits separate from the unsent reply and from live updates to either thread.
function commentDialog(issue,comment,remove){
 const dialog=el('dialog',null,'comment-dialog'),form=el('form');
 const title=remove?'Delete comment?':'Edit comment';
 dialog.setAttribute('aria-label',title);
 form.append(el('h2',title));
 const feedback=el('p',null,'correction-feedback');
 feedback.setAttribute('role','alert');
 const cancel=action('Cancel',()=>dialog.close());
 const submit=el('button',remove?'Delete':'Save',remove?'danger':'primary');
 submit.type='submit';
 let input,editor;
 if(remove){
  if(comment.text)form.append(el('p',comment.text,'comment-preview'));
  form.append(el('p','This will remove your comment from the conversation for everyone.','meta'));
 }else{
  input=el('textarea');
  input.setAttribute('aria-label','Comment');
  input.maxLength=4000;
  input.rows=5;
  editor=mentionEditor({input,el,feedback,draft:{text:comment.text,refs:comment.mentions},save:()=>{},
   load:()=>api('/documents/'+issue.document_id+'/mentionable')});
  form.append(editor.field);
 }
 if(comment.screenshot){
  const evidence=issue.history.some(event=>event.evidence_attachment===comment.screenshot);
  const hint=remove?(evidence?'The screenshot will remain available as submitted evidence.':
   'The screenshot will also be removed.'):'The screenshot will stay attached.';
  form.append(el('p',hint,'meta'));
 }
 const controls=el('div',null,'form-actions');
 controls.append(cancel,submit);
 form.append(feedback,controls);
 dialog.oncancel=event=>{if(cancel.disabled)event.preventDefault();};
 form.onsubmit=async event=>{
  event.preventDefault();
  if(submit.disabled)return;
  const text=input?.value.trim();
  if(!remove&&!text&&!comment.screenshot){
   feedback.textContent='Enter a comment or use Delete to remove it.';
   input.focus();
   return;
  }
  cancel.disabled=submit.disabled=true;
  if(input)input.readOnly=true;
  feedback.textContent='';
  try{
   const body={version:comment.version};
   if(!remove){
    body.text=text;
    body.mentions=await editor.collect();
   }
   const result=await api('/issues/'+issue.id+'/comments/'+comment.id,{method:remove?'DELETE':'PATCH',body});
   dialog.close();
   applyIssue(result);
  }catch(error){
   const stale=error.status===409||error.status===404;
   if(stale){
    feedback.textContent='This comment changed or was removed. Close this window to see the latest conversation.';
    try{applyIssue(await api('/issues/'+issue.id));}catch{}
   }else feedback.textContent=error.message;
   if(input)input.readOnly=stale;
   submit.disabled=stale;
   cancel.disabled=false;
  }
 };
 dialog.onclose=()=>dialog.remove();
 dialog.append(form);
 document.body.append(dialog);
 dialog.showModal();
 (input??cancel).focus();
}
function renderCorrectionMessages(messages,i){
 const previousTop=messages.scrollTop;
 const atEnd=messages.scrollHeight-messages.clientHeight-previousTop<32;
 const timeline=[
  ...i.comments.map(comment=>{
   const node=markMentions(correctionMessage(comment.actor,comment.text,comment.created),comment,el);
   const byline=node.querySelector('.message-byline');
   if(comment.edited_at){
    const label=el('span','Edited','meta');
    label.title=new Date(comment.edited_at).toLocaleString();
    byline.append(label);
   }
   if(comment.actor===me.id&&Number.isSafeInteger(comment.version)){
    const actions=el('span',null,'comment-actions');
    actions.append(iconAction('pen','Edit comment',()=>commentDialog(i,comment,false)),
     iconAction('trash','Delete comment',()=>commentDialog(i,comment,true),'danger'));
    byline.append(actions);
   }
   if(comment.screenshot)node.append(screenshotPreview('/api/issues/'+i.id+'/attachments/'+comment.screenshot+'?inline'));
   return {at:comment.created,node};
  }),
  ...i.history.filter(event=>!event.kind?.startsWith('revit_')&&['pending_approval','revision_requested','approved'].includes(event.after)).map(event=>{
   const submitted=event.after==='pending_approval';
   const label=submitted?'Marked done':correctionStatuses[event.after];
   const node=correctionMessage(event.actor,event.note||event.reason,event.at,label);
   if(submitted&&event.evidence_revision){
    const pdf=el('a','Corrected PDF');
    pdf.href='/api/revisions/'+event.evidence_revision+'/original';
    pdf.target='_blank';
    pdf.rel='noopener';
    node.append(pdf);
   }
   if(submitted&&event.evidence_attachment)node.append(evidenceLink(i.id,event.evidence_attachment,'Supporting file'));
   return {at:event.at,node};
  })
 ].sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
 messages.replaceChildren(...timeline.map(entry=>entry.node));
 if(!timeline.length)messages.append(el('p','No replies yet','meta'));
 messages.scrollTop=atEnd?messages.scrollHeight:previousTop;
}
function correctionThread(i,previous){
 const thread=el('div',null,'correction-thread');
 thread.dataset.issue=i.id;
 const messages=el('div',null,'correction-messages');
 messages.setAttribute('aria-label','Messages');
 messages.setAttribute('tabindex','0');
 renderCorrectionMessages(messages,i);
 thread.append(messages);

 const form=el('form',null,'correction-compose');
 const input=el('textarea');
 input.setAttribute('aria-label','Reply or completion note');
 input.placeholder=i.assignee===me.id&&activeCorrection.has(i.status)
  ?'Reply, or describe what you changed and why.' : 'Write a reply…';
 input.maxLength=4000;
 input.rows=2;
 const feedback=el('p',null,'correction-feedback');
 const editor=mentionEditor({input,feedback,el,draft:replyDrafts.get(i.id),
  save:draft=>draft.text?replyDrafts.set(i.id,draft):replyDrafts.delete(i.id),load:()=>api('/documents/'+i.document_id+'/mentionable')});
 feedback.setAttribute('role','status');
 const controls=el('div',null,'correction-controls');
 const reply=el('button','Send reply','reply-action');
 reply.prepend(icon('send'));
 reply.type='submit';
 reply.setAttribute('aria-keyshortcuts','Enter');
 reply.title='Send reply (Enter). Shift+Enter adds a line.';
 input.enterKeyHint='send';
 input.addEventListener('keydown',event=>{
  if(event.defaultPrevented||event.key!=='Enter'||event.shiftKey||event.altKey||event.ctrlKey||event.metaKey||
    event.isComposing||event.keyCode===229)return;
  event.preventDefault();
  if(!event.repeat&&!reply.disabled)form.requestSubmit(reply);
 });
 controls.append(reply);
 let done;
 if(i.assignee===me.id&&activeCorrection.has(i.status)){
  done=el('button','Mark done','primary complete-action');
  done.prepend(icon('check'));
  done.type='button';
  done.onclick=()=>void send(true);
  controls.append(done);
  form.append(el('small','Add a note, then mark done to send it for review.','completion-hint'));
 }else if(i.status==='pending_approval'||i.status==='approved'){
  const approved=i.status==='approved';
  const receipt=el('div',null,'completion-receipt');
  receipt.dataset.status=i.status;
  receipt.setAttribute('role','status');
  receipt.append(icon(approved?'check':'clock'),el('strong',approved?'Approved by '+name(i.reviewer):
   i.reviewer===me.id?'Ready for your review':'Sent to '+name(i.reviewer)+' for review'));
  form.append(receipt);
 }
 const screenshot=el('div',null,'reply-screenshot');
 const capture=action('Screenshot',async()=>{
  const fromWork=workDetail.contains(thread);
  capture.disabled=true;
  feedback.textContent='Opening drawing…';
  try{
   await captureReply(i,fromWork);
   feedback.textContent='';
  }catch(error){feedback.textContent=error.message;}
  finally{capture.disabled=false;}
 },'screenshot-action');
 capture.prepend(icon('image'));
 capture.title='Reply with Screenshot';
 capture.setAttribute('aria-label',capture.title);
 capture.setAttribute('aria-haspopup','dialog');
 thread.renderScreenshot=()=>{
  const shot=replyScreenshots.get(i.id);
  screenshot.replaceChildren(capture);
  if(shot){
   screenshot.prepend(screenshotPreview(shot.url));
   screenshot.append(iconAction('close','Remove screenshot',()=>{
    setReplyScreenshot(i.id,null);
    feedback.textContent='';
    input.focus();
   }));
  }
 };
 thread.renderScreenshot();
 form.append(editor.field,screenshot,quickComments(input),controls,feedback);
 form.onsubmit=event=>{event.preventDefault();void send(false);};
 thread.append(form);

 function setSending(busy){
  input.readOnly=reply.disabled=busy;
  for(const button of screenshot.querySelectorAll('button'))button.disabled=busy;
  if(done)done.disabled=busy;
 }
 const oldMessages=previous?.querySelector('.correction-messages');
 const oldInput=previous?.querySelector('textarea');
 const same=previous?.dataset.issue===i.id;
 const focusedShot=same&&oldMessages?.contains(document.activeElement)&&
  document.activeElement.closest('.screenshot-preview')?.closest('[data-comment]')?.dataset.comment;
 const stickToBottom=!same||!oldMessages||oldMessages.scrollHeight-oldMessages.clientHeight-oldMessages.scrollTop<32;
 const scrollTop=oldMessages?.scrollTop??0;
 const restore=Boolean(same&&oldInput&&document.activeElement===oldInput);
 const caret=restore?[oldInput.selectionStart,oldInput.selectionEnd]:null;
 requestAnimationFrame(()=>{
  if(!thread.isConnected)return;
  messages.scrollTop=stickToBottom?messages.scrollHeight:scrollTop;
  if(caret){input.focus({preventScroll:true});input.setSelectionRange(...caret);}
  if(focusedShot)messages.querySelector('[data-comment="'+CSS.escape(focusedShot)+'"] .screenshot-preview')?.focus({preventScroll:true});
 });
 setSending(sendingReplies.has(i.id));
 async function send(complete){
  if(sendingReplies.has(i.id)||pendingActions.has(i.id))return;
  const text=input.value.trim(),shot=replyScreenshots.get(i.id);
  if(complete&&shot){
   feedback.textContent='Send the screenshot as a reply or remove it before marking done.';
   return;
  }
  if(!text&&!shot){
   feedback.textContent=complete?'Describe what you changed before marking it done.':'Write a reply first.';
   input.focus();
   return;
  }
  const savedDraft=input.value;
  const clearDraft=()=>{
   if(shot&&replyScreenshots.get(i.id)===shot)setReplyScreenshot(i.id,null);
   if(replyDrafts.get(i.id)?.text!==savedDraft)return;
   replyDrafts.delete(i.id);
   for(const active of document.querySelectorAll('.correction-thread')){
    if(active.dataset.issue!==i.id)continue;
    const field=active.querySelector('textarea');
    if(field.value===savedDraft){field.value='';field.dispatchEvent(new Event('input'));}
   }
  };
  sendingReplies.add(i.id);
  setSending(true);
  feedback.textContent=complete?'Sending for review…':'Sending reply…';
  feedback.dataset.sending='true';
  try{
   const mentions=await editor.collect();
   if(complete&&mentions.length)throw Error('Хүн дуудахын тулд эхлээд “Send reply” дарж зурвасаа илгээнэ үү.');
   if(complete)await change(i,'pending_approval',{note:text},clearDraft);
   else{
    const body={text,mentions};
    if(shot)body.screenshot=(await dataURL(shot.blob)).split(',')[1];
    const result=await api('/issues/'+i.id+(shot?'/screenshots':'/comments'),{method:'POST',body});
    clearDraft();
    applyIssue(result);
   }
  }catch(error){
   for(const active of document.querySelectorAll('.correction-thread')){
    if(active.dataset.issue===i.id){
     const message=active.querySelector('.correction-feedback');
     message.dataset.sending='false';
     message.textContent=error.message;
    }
   }
  }finally{
   sendingReplies.delete(i.id);
   for(const active of document.querySelectorAll('.correction-thread')){
    if(active.dataset.issue!==i.id)continue;
    active.querySelector('textarea').readOnly=false;
    const message=active.querySelector('.correction-feedback');
    if(message.dataset.sending==='true'){message.textContent='';delete message.dataset.sending;}
    for(const button of active.querySelectorAll('button'))button.disabled=false;
   }
  }
 }
 return thread;
}

const picker=createPicker({el,svg,area:view.closest('.drawing-area'),hosted:browserPDF,
 readLabel:browserPDF?async(id,number,signal)=>(await pdfRenderer()).revitLabel(id,number,signal):null,
 hitTest:async(id,number,p,scale,signal)=>browserPDF?
  (await pdfRenderer()).pickObject(id,number,p,scale,signal):
  api('/revisions/'+id+'/pick/'+number+'?'+new URLSearchParams({...p,tolerance:Math.min(24,5/scale)}),{signal})});
function pickDrawing(e){
 if(!page||e.shiftKey||e.ctrlKey||e.metaKey||e.altKey)return;
 picker.pick({paper:currentSheet.paper,point:point(e),page,zoom,revision:rev,
  sheetNames:manifest.sheet_names,clientY:e.clientY});
}
async function findRevit(target){
 const replies=await probeRevit(revitPorts,target?'model':'selection');
 const found=replies.filter(({value})=>target?value===target.model:/^[a-f0-9]{64}\|[a-f0-9-]+\|[a-f0-9-]+$/.test(value));
 if(found.length>1)throw Error('Хэд хэдэн Revit цонх таарч байна. Нэг цонхонд төслөө идэвхжүүлээд дахин оролдоно уу.');
 if(!found.length){
  if(target&&replies.some(r=>/^[a-f0-9]{64}$/.test(r.value)))throw bridgeError('wrong-model');
  throw bridgeError(replies[0]?.value??await offlineReason());
 }
 return found[0];
}
async function goToRevit(issue,pairedPort,valid=()=>true){
 const latest=await api('/issues/'+issue.id);
 if(!valid())return;
 if(!sameTarget(latest.revit,issue.revit)){
  applyIssue(latest);
  throw Error('Revit холбоос өөрчлөгдсөн байна. Засвараа дахин шалгана уу.');
 }
 const {model,view,element}=latest.revit;
 const port=pairedPort??(await findRevit(latest.revit)).port;
 if(!valid())return;
 const answer=await sendToRevit(port,['open',model,view,element].join('|'));
 if(answer!=='opened')throw bridgeError(answer);
 return 'Selected in Revit '+year(port);
}
// The paired tab may follow corrections until the user disconnects.
const smartSync=createSmartSync({$,api,user:()=>me,hosted:browserPDF,notify,change,applyIssue,goTo:goToRevit,
 openPdf:async issue=>{
  if(draft||gesture||document.querySelector('dialog[open]:not(#workDialog)'))throw Error('Одоогийн үйлдлээ дуусгаад PDF-ийг дахин нээнэ үү.');
  if(!docs.some(d=>d.id===issue.document_id)){
   docs=await api('/documents');
   options($('documents'),docs.map(d=>[d.id,d.title]),doc?.id);
  }
  workDialog.close();
  await openIssue(issue,false);
 }});
function revitActions(issue,quick=false){
 const block=el('div',null,'revit-actions'),status=el('span',null,'revit-status');
 const editable=!quick&&issue.status!=='approved'&&
  (me.id===issue.assignee||(me.role==='reviewer'&&me.id===issue.reviewer));
 const unlinked=!issue.revit&&issue.history?.some(e=>e.kind==='revit_unlinked');
 if(!editable&&!issue.revit&&!unlinked)return document.createDocumentFragment();
 if(unlinked)block.append(el('span','Revit холбоосыг салгасан байна.','sync-warning'));
 status.setAttribute('role','status');
 function control(label,run,cls){
  const button=el('button',label,cls);
  button.type='button';
  button.onclick=async()=>{
   if(pendingActions.has(issue.id))return;
   pendingActions.add(issue.id);
   for(const b of block.querySelectorAll('button'))b.disabled=true;
   status.textContent='Revit-тэй холбогдож байна…';
   try{status.textContent=await run()??'';}
   catch(error){
    status.textContent=error.message;
    if(error.bridgeCode && block.isConnected){
     const retry=()=>{if(block.isConnected)button.click();};
     const again=el('button','Дахин оролдох');
     again.type='button';
     again.onclick=retry;
     status.append(again);
     if(error.bridgeCode==='offline'||error.bridgeCode==='upgrade'){
      showBridgeGuide({el,hosted:browserPDF,reason:error.bridgeCode,retry,launch:port=>{
       status.textContent='Revit '+year(port)+' дээр холбох төслөө (.rvt) нээгээд дахин оролдоно уу.';
       status.append(again);
      }});
     }
    }
    if(error.status===409){
     try{applyIssue(await api('/issues/'+issue.id));}catch{}
     notify('Correction changed. Check its current link.');
    }
   }finally{
    pendingActions.delete(issue.id);
    for(const b of block.querySelectorAll('button'))b.disabled=false;
   }
  };
  block.append(button);
  return button;
 }
 const save=async target=>{
  if(!block.isConnected)return;
  const result=await api('/issues/'+issue.id+'/revit',{method:'PUT',body:{version:issue.version,target}});
  applyIssue(result);
  notify(target?'Revit selection linked':'Revit link removed');
 };
 if(issue.revit){
  control('Open in Revit',()=>goToRevit(issue,undefined,()=>block.isConnected),'revit-open').prepend(icon('link'));
 }
 if(editable){
  control(issue.revit?'Relink':'Link Revit selection',async()=>{
   const {value}=await findRevit();
   const [model,view,element]=value.split('|');
   if(issue.revit&&!confirm('Replace the shared Revit link with your current selection?'))return;
   await save({model,view,element});
  }).title='Select one element in the correct Revit view, then link it here';
  if(issue.revit)control('Unlink',async()=>{
   if(confirm('Remove the Revit link for everyone?'))await save(null);
  });
 }
 if(!quick){
  block.append(smartSync.button());
  const help=el('details');
  help.append(el('summary','Revit Live Bridge'),el('p','Revit 2021, 2024 эсвэл 2027 дээр зөв төслөө нээнэ үү. Засвартай холбохдоо нэг элемент сонгоод Link Revit selection дарна уу.'));
  if(browserPDF){
   const download=el('a','Live Bridge татах');
   download.href='/api/revit/MglReviewBridge.zip';
   download.download='MglReviewBridge.zip';
   help.append(download,el('p','ZIP файлыг задалж Install.ps1 дээр баруун товчийг дараад Run with PowerShell сонгоно уу. Суулгахдаа Revit-ээ хаасан байх шаардлагатай.'));
  }
  block.append(help);
 }
 block.append(status);
 return block;
}

function refreshTaskOverview(){
 const panel=$('detail').querySelector('.task-overview');
 if(!panel||!selected)return;
 panel.replaceWith(taskOverview(selected));
 revealTaskSelection($('detail').querySelector('.task-marks'));
 syncTaskBadges();
}
function taskOverview(issue,fromWork=false){
 const panel=el('section',null,'task-overview');
 const marks=el('div',null,'task-marks');
 const groups=new Map(taskSheets(issue).map(i=>[i.page,taskShapes(i.shape)]));
 const active=fromWork?null:page?.page;
 // Visible row numbers restart per sheet. The API index refers to the versioned whole task.
 const indices=taskShapes(issue.shape).flatMap((s,index)=>(s.page??issue.page)===active?[index]:[]);
 const visit=async(number,shape)=>{
  if(fromWork){
   workDialog.close();
   await openIssue(issue,false,'sidebar',number,shape);
   if(compactLayout.matches&&selected?.id===issue.id)setPanel(reviewToggle,false);
  }else{
   if(selected?.id!==issue.id||issue.revision_id!==rev)return;
   if(compactLayout.matches)setPanel(reviewToggle,false);
   const sheet=taskSheets(issue).find(i=>i.page===number);
   await openPage(number,false,shape?{shape,anchor:shape.points[0]}:sheet);
  }
 };
 const header=el('div',null,'task-summary');
 header.append(el('strong',fromWork?'Open a sheet':taskSummary(issue)));
 if(!fromWork&&groups.has(active))header.append(action('Show all',()=>{
  marks.querySelector('[aria-current]')?.removeAttribute('aria-current');
  scheduleMarkupControls();
  return visit(active);
 }));
 marks.append(...sheetRows(groups,active,number=>visit(number),(shape,index)=>{
  const row=el('div',null,'task-mark');
  const pick=action(null,()=>{
   marks.querySelector('[aria-current]')?.removeAttribute('aria-current');
   pick.setAttribute('aria-current','true');
   scheduleMarkupControls();
   return visit(active,shape);
  });
  showMarkRow(pick,shape,index);
  pick.dataset.index=index;
  const part=indices[index];
  pick.dataset.part=part;
  row.append(pick);
  const jump=navigationControl(shape,openPage);
  if(jump)row.append(jump);
  if(canRemoveTaskMark(issue,part)){
   row.append(iconAction('trash','Delete '+partLabel(shape,index),()=>confirmMarkupDeletion(issue,part),'remove-task-mark danger'));
  }
  return row;
 }));
 panel.append(header,marks);
 return panel;
}
function renderDetail(){
 const i=selected,d=$('detail');
 const thread=i&&i.status!=='markup'&&correctionThread(i,d.querySelector('.correction-thread'));
 const expanded=d.dataset.issue===i?.id
  ?new Set([...d.querySelectorAll('details[open]')].map(section=>section.dataset.section))
  :new Set();
 d.replaceChildren();
 if(!i)return;
 d.dataset.issue=i.id;
 const heading=el('h3',markupTitle(i));
 heading.tabIndex=-1;
 const info=el('div',null,'issue-info');
 if(i.status==='markup'){
  info.append(correctionStatus(i),iconValue('user','Author',name(i.author)),iconValue('pages','Sheet','Sheet '+i.page));
  d.append(heading,info,reactions.markup(i.id));
 }else{
  info.append(correctionStatus(i),iconValue('user','Assignee',name(i.assignee)),iconValue('flag','Priority',i.priority));
  if(i.due)info.append(iconValue('calendar','Deadline',i.due));
  d.append(heading,info,reactions.markup(i.id),revitActions(i));
 }
 const actions=el('div',null,'actions');
 const showParts=i.shape.additional&&(i.shape.additional.length||markNote(i.shape).trim());
 if(showParts){
  info.after(taskOverview(i));
  revealTaskSelection(d.querySelector('.task-marks'));
 }
 const jump=!showParts&&navigationControl(i.shape,openPage);
 if(jump)actions.append(jump);
 if(canEditMarkup(i)){
  const edit=action(i.shape.additional?.length?'Edit task':'Edit markup',()=>editMarkup(i),'reply-action');
  edit.prepend(icon('pen'));
  actions.append(edit);
 }
 if(layers&&!layerStyle(i).visible)actions.append(el('small','Hidden in Layers · '+layerStyle(i).name));
 if(canDeleteMarkup(i)){
  const remove=action(i.shape.additional?'Delete task':'Delete markup',()=>confirmMarkupDeletion(i),'markup-delete-button danger');
  remove.prepend(icon('trash'));
  actions.append(remove);
 }
 if(i.status==='markup'){d.append(actions);return;}
 if(i.assignee===me.id&&['open','revision_requested'].includes(i.status)){
  const start=action('Start work',()=>change(i,'in_progress'),'reply-action');
  start.prepend(icon('play'));
  actions.append(start);
 }
 if(i.assignee===me.id&&i.status==='in_progress'){
  const evidence=el('select');
  evidence.setAttribute('aria-label','Corrected PDF');
  options(evidence,[['','Select corrected PDF'],...revisions
   .filter(r=>r.author===me.id&&r.id!==i.revision_id&&r.id!==i.evidence_revision)
   .map(r=>[r.id,'V'+r.pdf_version+' · '+new Date(r.created).toLocaleString()])]);
  const attachment=el('select');
  attachment.setAttribute('aria-label','Supporting evidence');
  options(attachment,[['','Or select supporting evidence'],...i.attachments
   .filter(a=>a.actor===me.id&&a.id!==i.evidence_attachment).map(a=>[a.id,a.name])]);
  actions.append(
   iconAction('upload-submit','Upload & submit',()=>showUpload({correction:i,submit:true}),'primary'),
   evidence,attachment,
   iconAction('send','Submit correction',()=>change(i,'pending_approval',{evidence:evidence.value||null,attachment:attachment.value||null})),
   iconAction('upload','Upload corrected PDF',()=>showUpload({correction:i}))
  );
 }
 if(i.evidence_revision){
  const link=setIcon(el('a',null,'icon-button'),'link','Open corrected PDF');
  link.href='/api/revisions/'+i.evidence_revision+'/original';
  link.target='_blank';
  link.rel='noopener';
  actions.append(iconAction('compare','Compare correction',()=>compareIssue(i)),link,
   iconAction('file','View corrected revision',async()=>{
    $('revisions').value=i.evidence_revision;
    if(!await openRevision(i.evidence_revision))return;
    selected=i;
    renderDetail();
    setReviewView('detail');
   }));
 }
 if(i.evidence_attachment){
  const link=setIcon(el('a',null,'icon-button'),'download','Download submitted evidence');
  link.href='/api/issues/'+i.id+'/attachments/'+i.evidence_attachment;
  actions.append(link);
 }
 if(i.reviewer===me.id&&i.status==='pending_approval'){
  const reason=el('textarea');
  reason.setAttribute('aria-label','Rejection reason');
  const reasonField=el('label',null,'icon-field');
  reasonField.title='Rejection reason';
  reasonField.append(icon('review'),reason);
  const approve=action('Approve',()=>change(i,'approved'),'primary complete-action');
  approve.prepend(icon('check'));
  reason.placeholder='What still needs to change?';
  reason.maxLength=4000;
  actions.prepend(approve);
  actions.append(reasonField,quickComments(reason),action('Request revision',()=>change(i,'revision_requested',{reason:reason.value})));
 }
 d.append(actions);

 function section(key,title,glyph,count){
  const details=el('details');
  details.dataset.section=key;
  details.open=expanded.has(key);
  const fields=el('div',null,'detail-fields');
  const summary=setIcon(el('summary'),glyph,count==null?title:title+' ('+count+')');
  if(count!=null)summary.append(el('small',count));
  const arrow=icon('down');
  arrow.classList.add('section-arrow');
  summary.append(arrow);
  details.append(summary,fields);
  d.append(details);
  return fields;
 }
 d.append(thread);
 const attachments=section('attachments','Attachments','clip',i.attachments.length);
 for(const a of i.attachments){
  const link=el('a',a.name);
  link.href='/api/issues/'+i.id+'/attachments/'+a.id;
  attachments.append(link);
 }
 const file=el('input');
 file.type='file';
 file.setAttribute('aria-label','Attachment');
 const picker=el('label',null,'file-picker');
 picker.title='Choose attachment';
 const fileName=el('span',null,'file-name');
 fileName.setAttribute('aria-hidden','true');
 picker.append(icon('clip'),fileName,file);
 attachments.append(picker,iconAction('upload','Attach file',async()=>{
  if(!file.files[0])throw Error('Select file');
  await api('/issues/'+i.id+'/attachments?name='+encodeURIComponent(file.files[0].name),{method:'POST',body:file.files[0]});
  applyIssue(await api('/issues/'+i.id));
 }));
 const history=section('history','History','history');
 history.append(el('p','Reviewer: '+name(i.reviewer),'meta'));
 const activity=[
  ...i.history.map(h=>({...h,description:h.kind==='markup_edited'?'Markup edited':
   h.kind==='revit_linked'?'Revit selection linked':h.kind==='revit_unlinked'?'Revit link removed':fmt(h.after)})),
  ...(i.activity||[]).map(h=>({...h,at:h.created,description:h.kind}))
 ].sort((a,b)=>(a.at||'').localeCompare(b.at||''));
 for(const h of activity){
  history.append(el('div',[name(h.actor),h.description,h.at?new Date(h.at).toLocaleString():''].join(' · '),'entry'));
 }
}
function openCatalogDialog(id,modal=!embeddedProject){
 if(batchAbort&&id!=='batchDialog')return;
 const dialog=$(id);
 if(modal){
  // New folder shows this form inside the frame. Rename opens it above the list.
  if(dialog.parentElement===$('embedForms'))document.body.append(dialog);
  dialog.showModal();
  return;
 }
 const region=$('embedForms');
 for(const open of region.querySelectorAll('dialog[open]'))if(open!==dialog)open.close();
 if(dialog.parentElement!==region)region.append(dialog);
 dialog.show();
}
let newFolderId,editing;
function uploadProject(select,label,fixedProject){
 const projects=Object.keys(me.projects??{});
 const project=fixedProject??(projects.length===1?projects[0]:null);
 options(select,[['','Choose a project'],...projects.map(id=>[id,me.projectNames?.[id]??id])],project);
 label.hidden=!me.projects||Boolean(project);
 select.required=Boolean(me.projects);
 select.disabled=Boolean(project);
}
// The same form creates a folder and renames a folder or a PDF.
function openFolderForm(record=null,type='folder'){
 if($('folderSubmit').disabled)return;
 const file=type==='file';
 $('folderDialog').close();
 editing=record&&{record,file};
 $('folderForm').reset();
 $('folderFormMessage').textContent='';
 $('newFolderTitle').textContent=file?'Rename PDF':record?'Rename folder':'New folder';
 $('folderNameLabel').textContent=file?'PDF name':'Folder name';
 $('folderName').maxLength=file?240:160;
 $('folderSubmit').textContent=record?'Save':'Create folder';
 if(record){
  $('folderName').value=record.title;
  $('folderProjectLabel').hidden=$('folderProject').disabled=true;
 }else{
  uploadProject($('folderProject'),$('folderProjectLabel'),catalogProjectKey);
  newFolderId=crypto.randomUUID().replaceAll('-','');
 }
 openCatalogDialog('folderDialog',record?true:undefined);
 if(record)$('folderName').select();
}
$('newFolder').onclick=()=>openFolderForm();
$('renameFolder').onclick=()=>openFolderForm(folderView);
$('folderDialog').oncancel=event=>{if($('folderSubmit').disabled)event.preventDefault();};
async function renameRecord({record:{id,version},file},title){
 const list=file?docs:folders;
 const saved=await api((file?'/documents/':'/folders/')+id,{method:'PATCH',body:{title,version}});
 const record=Object.assign(list.find(item=>item.id===id),saved);
 $('folderDialog').close();
 if(folderView?.id===id){
  $('catalogTitle').textContent=title;
  document.title=title+' · '+appName;
 }else{
  list.sort((a,b)=>a.title.localeCompare(b.title)||a.id.localeCompare(b.id));
  if(file)options($('documents'),docs.map(d=>[d.id,d.title]));
  const selection=new Set(selectedPdfs());
  renderCatalog();
  for(const [check,drawing] of catalogChecks)check.checked=selection.has(drawing);
  syncCatalogSelection();
  const row=$('catalogList').querySelector('a[href$="'+(file?projectPath(id):folderPath(id))+'"]');
  (row?.parentElement.querySelector('.catalog-more')??$('catalogSearch')).focus();
 }
 notify((file?'PDF':'Folder')+' renamed to '+record.title);
}
$('folderForm').onsubmit=async event=>{
 event.preventDefault();
 const button=$('folderSubmit'),field=$('folderName');
 const title=field.value.trim().replace(editing?.file?/\.pdf$/i:'','').trim();
 if(button.disabled)return;
 if(!title){
  $('folderFormMessage').textContent=editing?.file?'Enter a PDF name.':'Enter a folder name.';
  field.focus();
  return;
 }
 if(editing?.record.title===title)return $('folderDialog').close();
 const cancel=$('folderForm').querySelector('[data-close]');
 button.disabled=cancel.disabled=field.readOnly=true;
 $('folderFormMessage').textContent='';
 try{
  if(editing)return await renameRecord(editing,title);
  const folder=await api('/folders',{method:'POST',body:{id:newFolderId,title,project:$('folderProject').value}});
  location.assign((embeddedProject?catalogProjectPath:'')+folderPath(folder.id)+'?upload=1');
 }catch(error){$('folderFormMessage').textContent=error.message;}
 finally{button.disabled=cancel.disabled=field.readOnly=false;}
};

function populateUploadMembers(list,allowed){
 list.replaceChildren(list.querySelector('legend'));
 for(const employee of employees){
  if(employee.role!=='employee'||(allowed&&!allowed.includes(employee.id)))continue;
  const label=el('label'),checkbox=el('input');
  checkbox.type='checkbox';
  checkbox.value=employee.id;
  label.append(checkbox,document.createTextNode(employee.name));
  list.append(label);
 }
}
let batchAbort,batchEntries=[],batchQuery;
let uploadModule,uploadModuleRetries=0;
function uploadTransport(){
 const path='./pdf-upload.mjs'+(uploadModuleRetries?'?retry='+uploadModuleRetries:'');
 return uploadModule??=import(path).catch(error=>{uploadModule=null;uploadModuleRetries++;throw error;});
}
async function reconnectUploadTransport(signal){
 for(;;){
  signal.throwIfAborted();
  try{return await uploadTransport();}
  catch(error){
   if(!(error instanceof TypeError))throw error;
   updateBatchProgress('Waiting to retry automatically…');
   await delayPreparation(signal);
  }
 }
}
function showBatchUpload(){
 if(batchAbort||$('batchDialog').open||me.role!=='reviewer'||(folderView&&folderView.owner!==me.id))return;
 $('batchForm').reset();
 $('batchFiles').disabled=false;
 $('batchDrawingName').disabled=false;
 $('batchProgress').hidden=true;
 $('batchTitleLabel').hidden=true;
 $('batchFileList').replaceChildren();
 $('batchMessage').textContent='';
 $('batchSubmit').hidden=false;
 $('batchSubmit').textContent='Upload PDFs';
 $('batchClose').textContent='Close';
 batchEntries=[];
 batchQuery=null;
 uploadProject($('batchProject'),$('batchProjectLabel'),folderView?.erp_project??catalogProjectKey);
 openCatalogDialog('batchDialog');
}

// Use the same forms for drops and clicks. A drop never submits the form.
function pdfDropTarget(){
 if($('app').hidden||batchAbort||uploadAbort||$('uploadSubmit').disabled)return null;
 if(document.querySelector('dialog[open]:not(#batchDialog):not(#uploadDialog)'))return null;
 if($('uploadDialog').open)return $('pdf');
 if($('batchDialog').open)return $('batchFiles').disabled?null:$('batchFiles');
 if(!$('catalog').hidden){
  if($('catalogUpload').hidden||$('catalogUpload').disabled)return null;
  return browserPDF?$('batchFiles'):$('pdf');
 }
 return doc&&doc.id===$('documents').value&&!$('upload').hidden&&!$('upload').disabled?$('pdf'):null;
}
const draggingFiles=event=>event.dataTransfer?.types.includes('Files');
let dropSurface,dragDepth=0;
function clearPdfDrop(){
 dropSurface?.removeAttribute('data-pdf-drop');
 dropSurface=null;
 dragDepth=0;
}
function previewPdfDrop(event){
 if(!draggingFiles(event))return;
 event.preventDefault();
 const input=pdfDropTarget();
 event.dataTransfer.dropEffect=input?'copy':'none';
 if(!input){clearPdfDrop();return;}
 if(event.type==='dragenter')dragDepth++;
 const dialog=input.closest('dialog'),surface=dialog.open?dialog:$('app');
 if(surface===dropSurface)return;
 dropSurface?.removeAttribute('data-pdf-drop');
 dropSurface=surface;
 surface.dataset.pdfDrop=input.multiple?'Drop PDFs here':'Drop one PDF here';
}
window.addEventListener('dragenter',previewPdfDrop);
window.addEventListener('dragover',previewPdfDrop);
window.addEventListener('dragleave',()=>{
 if(dropSurface&&--dragDepth<=0)clearPdfDrop();
});
window.addEventListener('dragend',clearPdfDrop);
window.addEventListener('blur',clearPdfDrop);
window.addEventListener('drop',event=>{
 clearPdfDrop();
 if(!draggingFiles(event))return;
 event.preventDefault();
 const input=pdfDropTarget();
 if(!input)return;
 const dialog=input.closest('dialog');
 if(!dialog.open){
  if(input.multiple)showBatchUpload();
  else showUpload();
 }
 if(!dialog.open||input.disabled)return;
 const message=$(input.multiple?'batchMessage':'uploadMessage');
 const files=Array.from(event.dataTransfer.files);
 if(!files.length||files.some(file=>!file.size||(!/\.pdf$/i.test(file.name)&&file.type!=='application/pdf'))){
  message.textContent='Drop only non-empty PDF files.';
  return;
 }
 if(!input.multiple&&files.length!==1){
  message.textContent='Drop one PDF at a time here.';
  return;
 }
 // Keep earlier selections when adding more PDFs before the batch starts.
 const selection=new DataTransfer();
 if(input.multiple)for(const file of input.files)selection.items.add(file);
 for(const file of files)selection.items.add(file);
 input.files=selection.files;
 message.textContent='';
 input.dispatchEvent(new Event('change',{bubbles:true}));
});
$('pdf').addEventListener('change',()=>{
 const file=$('pdf').files[0],title=$('title');
 if(!file)return;
 if(!title.value||title.value===title.dataset.suggested)title.value=titleFromPDF(file);
 title.dataset.suggested=titleFromPDF(file);
 $('uploadMessage').textContent='';
});

const titleFromPDF=file=>file.name.replace(/\.pdf$/i,'').trim().slice(0,240)||'Drawing';
function batchEntry(file){
 const row=el('li'),state=el('small','Waiting');
 const replacement=el('label','Replace PDF','file-picker'),input=el('input');
 input.type='file';
 input.accept='application/pdf,.pdf';
 input.setAttribute('aria-label','Replace '+file.name);
 replacement.append(input);
 replacement.hidden=true;
 row.append(el('span',file.name),state,replacement);
 const entry={file,row,state,replacement,title:titleFromPDF(file),pages:null,query:null,uploaded:false,blocked:false};
 input.onchange=()=>{
  if(!input.files.length)return;
  const next=batchEntry(input.files[0]);
  batchEntries[batchEntries.indexOf(entry)]=next;
  if(batchEntries.length===1)$('batchDrawingName').value=next.title;
  row.replaceWith(next.row);
  if(!batchAbort)void runBatch();
 };
 return entry;
}
$('batchFiles').onchange=()=>{
 batchEntries=Array.from($('batchFiles').files,batchEntry);
 $('batchTitleLabel').hidden=batchEntries.length!==1;
 $('batchDrawingName').value=batchEntries[0]?.title??'';
 $('batchFileList').replaceChildren(...batchEntries.map(entry=>entry.row));
 updateBatchProgress();
};
$('batchDialog').addEventListener('cancel',event=>{if(batchAbort)event.preventDefault();});
$('batchDialog').addEventListener('close',()=>{if(!$('batchDialog').open)batchAbort?.abort();});
async function browserUploadTools(signal){
 const requestSignal=signal?AbortSignal.any([signal,AbortSignal.timeout(30000)]):AbortSignal.timeout(30000);
 const [limits,pdf,transport]=await Promise.all([api('/auth/config',{signal:requestSignal}),pdfRenderer(),uploadTransport()]);
 return {limits,pdf,transport};
}
async function inspectBrowserPDF(file,signal,progress,{limits,pdf}){
 if(file.size>limits.pdfLimit)throw Error('PDF exceeds the 2 GiB limit');
 if(!file.size)throw Error('The PDF is empty');
 progress('Checking the PDF…');
 return pdf.inspect(file,signal);
}
async function sendBrowserPDF(file,query,signal,progress,tools){
 const pages=await inspectBrowserPDF(file,signal,progress,tools);
 return uploadAndPrepare({file,query,pages,signal,progress,tools});
}
// Render sheet overviews from the local file while the PDF uploads, then
// publish them as soon as the revision exists. Opening the drawing afterwards
// needs no preparation. A preparation failure never fails the upload: the
// first member to open the drawing prepares any missing sheet.
async function uploadAndPrepare({file,query,pages,signal,progress,tools}){
 const {pdf,transport}=tools;
 const {publishSheets}=await import('./sheet-publish.mjs');
 const revision=Promise.withResolvers();
 revision.promise.catch(()=>{});
 const preparing=new AbortController();
 const stopPreparing=()=>preparing.abort(signal.reason);
 signal?.addEventListener('abort',stopPreparing,{once:true});
 let uploadText='',sheetText='';
 const show=()=>progress([uploadText,sheetText].filter(Boolean).join(' · '));
 const prepared=publishSheets({pdf,api,revision:revision.promise,file,signal:preparing.signal,
  stored:{bytes:file.size,total_pages:pages},
  progress:(ready,total)=>{sheetText=ready+' of '+total+' sheets prepared';show();}});
 prepared.catch(()=>{});
 try{
  let uploaded;
  try{
   uploaded=await transport.uploadPDF({api,file,query,pages,actor:me.id,signal,
    progress:value=>{uploadText=value;show();}});
  }catch(error){
   preparing.abort(error);
   revision.reject(error);
   throw error;
  }
  revision.resolve(uploaded.revision);
  uploadText='Uploaded';
  show();
  try{await prepared;}
  catch(error){
   signal?.throwIfAborted();
   progress('Uploaded. Sheets will be prepared when the drawing opens.');
  }
  return uploaded;
 }finally{signal?.removeEventListener('abort',stopPreparing);}
}
function updateBatchProgress(detail=''){
 const count=batchEntries.filter(entry=>entry.uploaded).length;
 const progress=$('batchProgress');
 progress.hidden=!batchEntries.length;
 progress.max=batchEntries.length||1;
 progress.value=count;
 const message=count+' of '+batchEntries.length+' PDFs uploaded.'+(detail?' '+detail:'');
 if($('batchMessage').textContent!==message)$('batchMessage').textContent=message;
 return count;
}
function warnDuringUpload(event){
 event.preventDefault();
 event.returnValue=true;
}
async function runBatch(){
 const button=$('batchSubmit'),message=$('batchMessage'),folder=folderView;
 const pending=()=>batchEntries.filter(entry=>!entry.uploaded&&!entry.blocked);
 if(batchAbort||!pending().length)return;
 if(!batchQuery){
  batchQuery=new URLSearchParams({share:'project'});
  if(folder)batchQuery.set('folder',folder.id);
  const project=$('batchProject').value;
  if(project)batchQuery.set('project',project);
  if(batchEntries.length===1)batchEntries[0].title=$('batchDrawingName').value.trim()||batchEntries[0].title;
 }
 button.disabled=$('batchFiles').disabled=$('batchProject').disabled=$('batchClose').disabled=true;
 $('batchDrawingName').disabled=true;
 button.textContent='Uploading…';
 const controller=batchAbort=new AbortController(),{signal}=controller;
 window.addEventListener('beforeunload',warnDuringUpload);
 const catalogSections=['catalogHeading','catalogLibrary','folderHome','catalogTools'];
 for(const id of catalogSections)$(id).inert=true;
 try{
  const transport=await reconnectUploadTransport(signal);
  const target=folder?.id??('project:'+(batchQuery.get('project')??''));
  let tools,delay=1200;
  while(pending().length){
   try{
    tools??=await browserUploadTools(signal);
    for(const entry of pending()){
     signal.throwIfAborted();
     const progress=value=>entry.state.textContent=value;
     try{
      entry.pages??=await inspectBrowserPDF(entry.file,signal,progress,tools);
      if(!entry.query){
       const scope=entry.title===titleFromPDF(entry.file)?target:JSON.stringify([target,entry.title]);
       const id=await transport.batchUploadId(entry.file,scope,me.id);
       const query=new URLSearchParams(batchQuery);
       query.set('title',entry.title);
       query.set('entry',id);
       entry.query=query;
      }
      await uploadAndPrepare({file:entry.file,query:entry.query,pages:entry.pages,signal,progress,tools});
      entry.uploaded=true;
      if(!entry.state.textContent.startsWith('Uploaded. '))progress('Uploaded and prepared');
      delay=1200;
     }catch(error){
      signal.throwIfAborted();
      if(transport.retryableUploadError(error)||error.status===410){
       progress('Waiting to retry automatically…');
      }else{
       entry.blocked=true;
       entry.row.dataset.failed='true';
       entry.replacement.hidden=false;
       progress(error.message);
      }
     }
     updateBatchProgress();
    }
   }catch(error){
    signal.throwIfAborted();
    if(!transport.retryableUploadError(error))throw error;
   }
   if(pending().length){
    updateBatchProgress('Waiting to retry automatically…');
    await transport.waitForUploadRetry(delay,signal);
    delay=Math.min(delay*2,30000);
   }
  }
  if(updateBatchProgress()===batchEntries.length){
   button.hidden=true;
   $('batchClose').textContent='Done';
  }else updateBatchProgress('Check the files marked below.');
 }catch(error){if(!signal.aborted)message.textContent=error.message;}
 finally{
  try{
   const request={signal:AbortSignal.timeout(15000)};
   // Publishing a PDF advances the folder version needed by Rename.
   if(folder)refreshCatalog(await api('/bootstrap',request));
   else{
    docs=await api('/documents',request);
    renderCatalog();
   }
   options($('documents'),docs.map(drawing=>[drawing.id,drawing.title]));
  }catch(error){notify(error.message);}
  batchAbort=null;
  window.removeEventListener('beforeunload',warnDuringUpload);
  for(const id of catalogSections)$(id).inert=false;
  $('batchClose').disabled=false;
  button.textContent='Retry remaining PDFs';
  button.disabled=false;
 }
}
$('batchForm').onsubmit=event=>{
 event.preventDefault();
 for(const entry of batchEntries){
  if(!entry.blocked)continue;
  entry.blocked=false;
  entry.row.dataset.failed='false';
  entry.replacement.hidden=true;
 }
 void runBatch();
};

let uploadContext,uploadAbort;
$('uploadDialog').addEventListener('close',()=>{
 if(!$('uploadDialog').open)uploadAbort?.abort();
});
function showUpload({drawing=doc,correction=null,submit=false}={}){
 if(uploadAbort||$('uploadSubmit').disabled)return;
 uploadContext={drawing,correction,submit};
 $('uploadForm').reset();
 updateFileName($('pdf'));
 $('asRevision').checked=Boolean(drawing);
 $('asRevision').disabled=me.role!=='reviewer'||!doc||Boolean(correction);
 $('asRevision').parentElement.hidden=$('asRevision').disabled;
 if(!browserPDF)populateUploadMembers($('members'));
 options($('project'),Object.keys(me.projects||{}).map(id=>[id,me.projectNames?.[id]??id]));
 $('project').disabled=Boolean(catalogProjectKey&&!doc);
 if($('project').disabled)$('project').value=catalogProjectKey;
 syncProjectMembers();
 $('uploadMessage').textContent='';
 uploadMode();
 openCatalogDialog('uploadDialog');
}
function syncProjectMembers(){const allowed=me?.projects?.[$('project').value];for(const c of $('members').querySelectorAll('input')){c.disabled=!!allowed&&!allowed.includes(c.value);if(c.disabled)c.checked=false;c.parentElement.hidden=c.disabled;}}
$('project').onchange=syncProjectMembers;
function uploadMode(){
 const {drawing,submit}=uploadContext,revision=$('asRevision').checked;
 const latest=drawing&&drawing.id===doc?.id?revisions[0]?.pdf_version:drawing?.pdf_version;
 $('titleLabel').hidden=revision;
 $('members').hidden=revision||browserPDF;
 $('projectLabel').hidden=revision||!me.projects;
 $('uploadHeading').textContent=revision?(submit?'Upload corrected PDF':'Replace PDF'):'Upload PDF · V1';
 $('uploadDrawing').hidden=!revision;
 $('uploadDrawing').textContent=revision?drawing.title+(latest?' · V'+latest+' → V'+(latest+1):''):'';
 $('uploadHint').textContent=revision?'Sheets will be prepared from the new file. Earlier versions stay available.':'This creates a separate drawing.';
 $('uploadSubmit').textContent=submit?'Upload & submit for approval':revision?'Replace and prepare':'Upload and prepare';
}
$('asRevision').onchange=uploadMode;
$('upload').onclick=()=>showUpload();
for(const b of document.querySelectorAll('[data-close]'))b.onclick=()=>$(b.dataset.close).close();
$('uploadForm').onsubmit=async event=>{
 event.preventDefault();
 const button=$('uploadSubmit'),message=$('uploadMessage');
 if(button.disabled)return;
 const {drawing,correction,submit}=uploadContext;
 const target=submit?correction:null,docId=drawing?.id;
 const mode=$('asRevision'),locked=mode.disabled;
 button.disabled=mode.disabled=$('pdf').disabled=true;
 const controller=browserPDF?new AbortController():null;
 uploadAbort=controller;
 const signal=controller?.signal;
 let uploaded=null;
 try{
  const q=new URLSearchParams();
  if(correction&&correction.document_id!==docId)throw Error('Return to the assigned drawing before uploading');
  if(mode.checked){
   if(!docId)throw Error('Select drawing');
   q.set('doc',docId);
  }else{
   q.set('title',$('title').value);
   if(me.projects)q.set('project',$('project').value);
   if(browserPDF)q.set('share','project');
   else for(const member of $('members').querySelectorAll('input:checked'))q.append('member',member.value);
  }
  const file=$('pdf').files[0];
  if(!file)throw Error('Select a PDF');
  if(browserPDF){
   const tools=await browserUploadTools(signal);
   uploaded=await sendBrowserPDF(file,q,signal,value=>message.textContent=value,tools);
  }else{
   message.textContent='Uploading and preparing sheets…';
   uploaded=await api('/upload?'+q,{method:'POST',body:file});
  }
  if(q.has('doc')&&uploaded.document!==docId)throw Error('Uploaded version belongs to another drawing');
  if(target){
   try{await change(target,'pending_approval',{evidence:uploaded.revision});}
   catch(error){
    $('uploadDialog').close();
    if(doc?.id===target.document_id){
     setRevisions(await api('/documents/'+doc.id+'/revisions'),rev);
     renderDetail();
    }
    notify('PDF uploaded. Submission failed: '+error.message+'. Select the uploaded revision to retry.');
    return;
   }
  }
  $('uploadDialog').close();
  if(catalogProjectKey&&!doc&&!q.has('doc')){
   docs=await api('/documents');
   options($('documents'),docs.map(drawing=>[drawing.id,drawing.title]));
   renderCatalog();
   notify('PDF uploaded.');
  }else if(correction&&doc?.id===correction.document_id){
   setRevisions(await api('/documents/'+doc.id+'/revisions'),rev);
   renderDetail();
  }else{
   // A correction link pins its original revision. A plain replacement must open the new PDF.
   const url=new URL(location.href);
   if(url.searchParams.has('issue')){
    url.searchParams.delete('issue');
    history.replaceState(null,'',url);
   }
   if(!await loadDocuments(uploaded.document,uploaded.revision,browserPDF?file:undefined))return;
  }
  if(q.has('doc')&&doc?.id===uploaded.document)revisionCheck.open(uploaded.revision,true);
 }catch(error){
  if(uploaded&&!$('uploadDialog').open)notify('PDF uploaded. '+error.message);
  else if(!signal?.aborted)message.textContent=error.message;
 }finally{
  uploadAbort=null;
  button.disabled=$('pdf').disabled=false;
  mode.disabled=locked;
 }
};
const inboxDialog=$('inboxDialog'),inboxList=$('notifications');
const notificationTitles={
 open:'New correction',in_progress:'Work started',pending_approval:'Ready for review',
 revision_requested:'Changes requested',approved:'Correction approved'
};
let inboxGeneration=0,inboxRequest=0;
async function refreshInbox({details=false,signal}={}){
 const generation=++inboxGeneration,items=await api(details?'/notifications?details=1':'/notifications',{signal});
 if(generation===inboxGeneration)updateBadge('inbox','Notifications',items.filter(item=>!item.seen).length);
 return items;
}
function notificationCard(item){
 const card=el('article',null,'notification-card');
 card.dataset.unread=String(!item.seen);
 const header=el('div',null,'notification-heading');
 header.append(el('h3',item.kind==='mention'?'Таныг хэлэлцүүлэгт дуудлаа':item.kind==='markup_edited'?'Correction updated':notificationTitles[item.after]??'Correction update'));
 if(!item.seen)header.append(el('span','Unread','notification-unread'));
 const instruction=el('p',item.instruction,'notification-instruction');
 instruction.id='inbox-instruction-'+item.key;
 card.append(header,instruction);
 if(item.kind==='mention')card.append(el('p',item.message,'notification-message'));
 if(item.after==='revision_requested'&&item.reason)card.append(el('p',item.reason,'notification-message'));
 if(item.after==='pending_approval'&&item.note)card.append(el('p',item.note,'notification-message'));
 const footer=el('div',null,'notification-footer');
 const context=el('div',null,'meta');
 context.append(el('p',[item.title,correctionLabel(item.correction_number),item.page?taskSummary(item):null].filter(Boolean).join(' · ')),
  el('p','From '+name(item.actor)));
 const error=el('p',null,'notification-error');
 error.setAttribute('role','alert');
 const button=el('button',item.kind==='mention'?'Зурвас нээх':'Open drawing');
 button.type='button';
 button.setAttribute('aria-describedby',instruction.id);
 button.onclick=async()=>{
  if(inboxDialog.dataset.opening)return;
  const generation=inboxRequest;
  inboxDialog.dataset.opening='true';
  button.disabled=true;
  error.textContent='';
  try{
   const issue=await api('/issues/'+item.issue_id);
   if(!inboxDialog.open||generation!==inboxRequest)return;
   await api('/notifications/'+encodeURIComponent(item.key)+'/read',{method:'POST'});
   refreshInbox().catch(()=>{});
   if(!inboxDialog.open||generation!==inboxRequest)return;
   inboxDialog.close();
   await openIssue(issue);
   if(item.kind==='mention')requestAnimationFrame(()=>{
    const target=[...$('detail').querySelectorAll('[data-comment]')].find(node=>node.dataset.comment===item.comment_id);
    if(!target)return;
    target.classList.add('mentioned-message');
    target.scrollIntoView({block:'center'});
    setTimeout(()=>target.classList.remove('mentioned-message'),5000);
   });
  }catch(failure){
   if(inboxDialog.open&&generation===inboxRequest)error.textContent=failure.message;
   else notify(failure.message);
  }finally{
   delete inboxDialog.dataset.opening;
   button.disabled=false;
  }
 };
 footer.append(context,button);
 card.append(footer,error);
 return card;
}
async function loadInbox(){
 const request=++inboxRequest;
 const status=el('p','Loading notifications…','notification-status');
 status.setAttribute('role','status');
 inboxList.replaceChildren(status);
 try{
  const items=await refreshInbox({details:true,signal:AbortSignal.timeout(15000)});
  if(!inboxDialog.open||request!==inboxRequest)return;
  if(items.length)inboxList.replaceChildren(...items.map(notificationCard));
  else status.textContent='No notifications yet.';
 }catch(error){
  if(!inboxDialog.open||request!==inboxRequest)return;
  status.textContent='Could not load notifications. '+error.message;
  inboxList.append(action('Try again',loadInbox));
 }
}
$('inbox').onclick=()=>{
 inboxDialog.showModal();
 void loadInbox();
};
setInterval(()=>{if(me&&!document.hidden)refreshInbox().catch(()=>{});},15000);
let counterTimer=null;
function scheduleCounters(){if(counterTimer!==null)return;counterTimer=setTimeout(()=>{counterTimer=null;if(me&&!document.hidden){refreshInbox().catch(()=>{});refreshWork().catch(()=>{});}},200);}
const workDialog=$('workDialog'),workDetail=$('workDetail'),workList=$('workItems');
const workView=items=>({items,error:null,selection:null,issue:null,scroll:0});
let workItems=null,workSummaryRequest,workViews,workHistory;
let workSelection,workIssue,workRequest,workPanelGeneration=0;
const currentWorkView=()=>workViews[Number(workHistory)];
const approvalQueue=createApprovalQueue({
 $,api,name,change,evidenceLink,refreshWork,user:()=>me,
 load:(image,id,number,signal)=>loadPreparedImage(image,browserPDF?preparedUrl(id,number,'fit'):previewUrl(id,number,1200),signal)
});

function refreshWork(){
 if(workSummaryRequest)return workSummaryRequest;
 workSummaryRequest=api('/my-work',{signal:AbortSignal.timeout(15000)}).then(items=>{
  workItems=items.filter(item=>!deletedMarkups.has(item.id));
  approvalQueue.update(workItems);
  updateBadge('myWork','My work',workItems.length);
  $('nextWork').disabled=!workItems.length;
  $('workActionCount').hidden=!workItems.length;
  $('workActionCount').textContent=workItems.length;
  return workItems;
 }).finally(()=>{workSummaryRequest=null;});
 return workSummaryRequest;
}
function workLoading(label){
 const state=el('div',null,'work-loading');
 state.setAttribute('role','status');
 state.append(el('span',label,'sr-only'));
 for(let line=0;line<3;line++)state.append(el('span',null,'work-skeleton'));
 return state;
}
function workState({glyph,title,text,button}){
 const state=el('div',null,'work-state');
 const visual=el('span',null,'work-state-icon');
 visual.append(icon(glyph));
 state.append(visual,el('h3',title),el('p',text));
 if(button)state.append(button);
 return state;
}
function syncWorkSelection(){
 for(const button of workList.querySelectorAll('.work-item')){
  button.setAttribute('aria-current',String(workSelection?.id===button.dataset.issue));
 }
}
function renderWorkItems(scrollTop=workList.scrollTop){
 const {items,error}=currentWorkView();
 const focused=workList.contains(document.activeElement)?document.activeElement.dataset.issue:null;
 const waitingInSplit=!items&&!error&&workDialog.dataset.layout==='split';
 workDialog.dataset.layout=items?.length||workSelection||waitingInSplit?'split':'compact';
 $('workActive').setAttribute('aria-pressed',String(!workHistory));
 $('workHistory').setAttribute('aria-pressed',String(workHistory));
 workList.setAttribute('aria-busy',String(!items&&!error));
 if(!items){
  workList.replaceChildren(error?workState({glyph:'revise',title:'Could not load corrections',text:error,
   button:action('Try again',refreshWorkPanel)}):workLoading('Loading corrections'));
 }else if(!items.length){
  workList.replaceChildren(workState(workHistory
   ?{glyph:'history',title:'Nothing submitted yet',text:'Corrections you send for review or complete will appear here.'}
   :{glyph:'work',title:'You’re all caught up',text:'No corrections need your action.',
     button:action('View sent & done',()=>setWorkHistory(true))}));
 }else{
  workList.replaceChildren(...items.map(item=>{
   const button=action(null,()=>selectWorkItem(item,true),'issue work-item');
   button.dataset.issue=item.id;
   button.append(el('span',item.instruction,'work-item-title'));
   const info=el('span',null,'issue-info');
   info.append(correctionStatus(item),iconValue('pages','Sheets',taskSummary(item)));
   const footer=el('span',null,'work-item-footer');
   footer.append(el('span',item.title,'work-item-drawing'));
   if(item.due)footer.append(iconValue('calendar','Deadline',item.due));
   button.append(info,footer);
   return button;
  }));
 }
 syncWorkSelection();
 workList.scrollTop=scrollTop;
 if(focused)[...workList.querySelectorAll('.work-item')].find(button=>button.dataset.issue===focused)?.focus({preventScroll:true});
}
function updateWorkThread(issue){
 if(!workDialog.open||issue.id!==workSelection?.id||issue.version<(workIssue?.version??0))return;
 if(JSON.stringify(issue)===JSON.stringify(workIssue))return;
 const messages=issue.version===workIssue?.version?workDetail.querySelector('.correction-messages'):null;
 workIssue=currentWorkView().issue=issue;
 if(messages)renderCorrectionMessages(messages,issue);
 else renderWorkThread();
}
function renderWorkThread(){
 const i=workIssue, item=workSelection, previousIssue=workDetail.dataset.issue;
 workDetail.dataset.issue=i.id;
 const header=el('div',null,'work-thread-header');
 const title=el('h3',item.title,'work-drawing-title');
 title.tabIndex=-1;
 const meta=el('div',null,'issue-info');
 meta.append(correctionStatus(i),iconValue('pages','Sheets',taskSummary(i)),iconValue('flag','Priority',i.priority));
 if(i.due)meta.append(iconValue('calendar','Deadline',i.due));
 const drawing=action('Show on drawing',async()=>{
  workDialog.close();
  await openIssue(i);
 },'work-drawing-link');
 drawing.prepend(icon('pages'));
 header.append(title,meta,drawing);
 const instruction=el('article',null,'work-instruction');
 instruction.append(el('strong','Assignment'),el('span','From '+name(i.reviewer),'meta'),el('p',i.instruction));
 instruction.append(revitActions(i));
 if(i.shape.additional?.length)instruction.append(taskOverview(i,true));
 const actions=el('div',null,'correction-controls work-thread-actions');
 const feedback=el('p',null,'correction-feedback work-action-feedback');
 feedback.setAttribute('role','status');
 function workAction(label,target,extra=()=>({}),cls){
  const button=el('button',label,cls);
  button.type='button';
  button.onclick=async()=>{
   if(pendingActions.has(i.id))return;
   feedback.textContent='';
   for(const control of actions.querySelectorAll('button'))control.disabled=true;
   try{await change(i,target,extra());}
   catch(error){
    const status=workDetail.querySelector('.work-action-feedback,.correction-feedback');
    if(workSelection?.id===i.id&&status)status.textContent=error.message;
   }finally{
    for(const control of actions.querySelectorAll('button'))control.disabled=false;
   }
  };
  return button;
 }
 if(i.assignee===me.id&&['open','revision_requested'].includes(i.status)){
  actions.classList.add('start-work');
  const start=workAction('Start work','in_progress',undefined,'reply-action');
  start.prepend(icon('play'));
  actions.append(start);
 }
 if(i.reviewer===me.id&&i.status==='pending_approval'){
  const oldReason=previousIssue===i.id?workDetail.querySelector('#workRework textarea'):null;
  const rework=el('div',null,'work-rework');
  rework.id='workRework';
  rework.hidden=oldReason?.closest('#workRework').hidden??true;
  const reason=el('textarea');
  reason.setAttribute('aria-label','Rejection reason');
  reason.placeholder='What still needs to change?';
  reason.maxLength=4000;
  reason.value=oldReason?.value??'';
  if(oldReason&&document.activeElement===oldReason){
   requestAnimationFrame(()=>{if(reason.isConnected)reason.focus({preventScroll:true});});
  }
  const request=el('button','Request changes');
  request.type='button';
  request.setAttribute('aria-controls',rework.id);
  request.setAttribute('aria-expanded',String(!rework.hidden));
  request.onclick=()=>{
   rework.hidden=!rework.hidden;
   request.setAttribute('aria-expanded',String(!rework.hidden));
   if(!rework.hidden)reason.focus();
  };
  rework.append(reason,quickComments(reason),workAction('Send request','revision_requested',()=>({reason:reason.value})));
  const approve=workAction('Approve','approved',undefined,'primary complete-action');
  approve.prepend(icon('check'));
  actions.append(request,approve,rework);
 }
 if(actions.children.length)actions.append(feedback);
 const thread=correctionThread(i,workDetail.querySelector('.correction-thread'));
 const receipt=thread.querySelector('.completion-receipt');
 if(receipt&&!workHistory&&(i.status==='approved'||i.assignee===me.id)){
  const next=action('Next task',()=>{
   const item=currentWorkView().items?.find(item=>item.id!==i.id);
   if(item)return selectWorkItem(item,true);
  },'next-correction');
  next.append(icon('right'));
  receipt.append(next);
 }
 if(actions.classList.contains('start-work')){
  instruction.append(actions);
  workDetail.replaceChildren(header,instruction,thread);
 }else workDetail.replaceChildren(header,instruction,thread,actions);
 syncNextCorrection();
}
function syncNextCorrection(){
 const next=workDetail.querySelector('.next-correction');
 if(next)next.hidden=!currentWorkView().items?.some(item=>item.id!==workSelection?.id);
}
async function fetchWorkThread(){
 if(!workDialog.open||!workSelection||workRequest)return;
 const request=workRequest=new AbortController(),id=workSelection.id,before=workIssue;
 try{
  const issue=await api('/issues/'+id,{signal:AbortSignal.any([request.signal,AbortSignal.timeout(15000)])});
  if(workRequest===request&&workIssue===before)updateWorkThread(issue);
 }catch(error){
  if(workRequest===request&&!request.signal.aborted&&(!workIssue||[401,403,404].includes(error.status))){
   workIssue=currentWorkView().issue=null;
   workDetail.replaceChildren(workState({glyph:'revise',title:'Could not load this correction',text:error.message,
    button:action('Try again',fetchWorkThread)}));
  }
 }finally{if(workRequest===request)workRequest=null;}
}
async function selectWorkItem(item,reveal=false){
 if(reveal)workDialog.dataset.thread='true';
 const view=currentWorkView();
 if(workSelection?.id!==item.id){
  workRequest?.abort();
  workRequest=null;
  workSelection=view.selection=item;
  const cached=view.issue?.id===item.id?view.issue:issues.find(issue=>issue.id===item.id);
  workIssue=view.issue=cached?.version>=item.version?cached:null;
  syncWorkSelection();
  if(workIssue)renderWorkThread();
  else workDetail.replaceChildren(workLoading('Loading correction'));
 }
 await fetchWorkThread();
 if(reveal&&workSelection?.id===item.id)(workDetail.querySelector('h3')??workDetail).focus({preventScroll:true});
}
async function refreshWorkPanel(){
 const generation=++workPanelGeneration,view=currentWorkView();
 try{
  const results=await (workHistory?api('/my-work?history=1',{signal:AbortSignal.timeout(15000)}):refreshWork());
  const items=results.filter(item=>!deletedMarkups.has(item.id));
  if(!workDialog.open||generation!==workPanelGeneration)return;
  const changed=JSON.stringify(items)!==JSON.stringify(view.items);
  view.items=items;
  view.error=null;
  if(changed)renderWorkItems();
  syncNextCorrection();
  if(!workSelection&&items.length)void selectWorkItem(items[0]);
 }catch(error){
  if(workDialog.open&&generation===workPanelGeneration&&!view.items){
   view.error=error.message;
   renderWorkItems();
  }
 }
}
async function setWorkHistory(history){
 if(workHistory===history)return;
 if(workHistory!==undefined)currentWorkView().scroll=workList.scrollTop;
 workPanelGeneration++;
 workRequest?.abort();
 workRequest=null;
 workSelection=workIssue=null;
 workHistory=history;
 const view=currentWorkView();
 workDialog.dataset.thread='false';
 renderWorkItems(view.scroll);
 const item=view.items?.find(candidate=>candidate.id===view.selection?.id)??view.items?.[0];
 if(item)void selectWorkItem(item);
 else workDetail.replaceChildren(...(workDialog.dataset.layout==='split'?[workLoading('Loading corrections')]:[]));
 await refreshWorkPanel();
}
$('myWork').onclick=safe(async()=>{
 if(workDialog.open)return;
 workViews=[workView(workItems),workView(null)];
 workHistory=undefined;
 workDialog.showModal();
 await setWorkHistory(false);
});
$('workActive').onclick=safe(()=>setWorkHistory(false));
$('workHistory').onclick=safe(()=>setWorkHistory(true));
$('workBack').onclick=()=>{
 workDialog.dataset.thread='false';
 ([...workList.querySelectorAll('.work-item')].find(button=>button.dataset.issue===workSelection?.id) ??
  $(workHistory?'workHistory':'workActive')).focus({preventScroll:true});
};
workDialog.addEventListener('close',()=>{
 workPanelGeneration++;
 workRequest?.abort();
 workRequest=null;
 workSelection=workIssue=null;
 workViews=undefined;
 workList.replaceChildren();
 workDetail.replaceChildren();
 workDialog.dataset.layout='compact';
 workDialog.dataset.thread='false';
});
$('nextWork').onclick=safe(async()=>{
 const items=await refreshWork(),item=items.find(i=>i.id!==selected?.id)||items[0];
 if(item)await openIssue(item);
});
setInterval(()=>{if(me&&!document.hidden&&workDialog.open)void fetchWorkThread();},4000);
setInterval(()=>{
 if(!me||document.hidden)return;
 (workDialog.open?refreshWorkPanel():refreshWork()).catch(()=>{});
},15000);
let peers=[],ownConnection=null,lastPointer={x:.5,y:.5},dirtyDetail=false;
let online=new Map(),follow=null;
const peopleMenu=$('collaborators'),onlineList=$('onlineList'),stopButton=$('stopFollowing');
const Collaboration=browserPDF?PollingClient:LiveClient;
function updateLiveState(state){
 const indicator=$('liveState');
 indicator.firstElementChild.textContent=state;
 indicator.dataset.state=state;
 if(peopleMenu.open&&!online.size)renderOnlineList();
}
function renderOnlineList(){
 if(!online.size){
  const state=$('liveState').dataset.state;
  onlineList.replaceChildren(el('small',state==='Access expired'?state:'Connecting to live viewers…'));
  return;
 }
 const rows=Array.from(online,([id,p])=>({id,name:p.name,...assigneeName(p.name,'?'),self:p.connection===ownConnection}));
 rows.sort((a,b)=>b.self-a.self||compareAssigneeNames(a,b)||a.id.localeCompare(b.id));
 const focused=document.activeElement?.dataset.person;
 onlineList.replaceChildren(...rows.map(({id,name,givenName,self})=>{
  const peer=online.get(id),active=follow?.id===id;
  const row=el(self?'div':'button');
  const avatar=el('span',Array.from(givenName)[0].toLocaleUpperCase('mn'),'avatar');
  avatar.setAttribute('aria-hidden','true');
  row.append(avatar,el('span',name,'online-name'));
  if(self)row.append(el('small','You'));
  else{
   row.type='button';
   row.dataset.person=id;
   row.disabled=!peer.revision;
   row.title=active?'Stop following':peer.revision?'Follow '+name:'Waiting for location';
   row.setAttribute('aria-pressed',String(active));
   row.append(el('small',active?'Following':peer.revision?'Sheet '+peer.page:'Connecting…'));
   if(peer.revision)row.append(icon(active?'check':'arrow'));
   row.onclick=()=>selectPerson(id);
  }
  return row;
 }));
 if(focused)(Array.from(onlineList.children).find(row=>row.dataset.person===focused)??$('onlineToggle')).focus({preventScroll:true});
}
peopleMenu.addEventListener('toggle',()=>{
 if(peopleMenu.open)renderOnlineList();
 else onlineList.replaceChildren();
});
peopleMenu.addEventListener('keydown',event=>{
 if(!peopleMenu.open||!['ArrowDown','ArrowUp'].includes(event.key))return;
 event.preventDefault();
 const buttons=[...onlineList.querySelectorAll('button:enabled')];
 if(!buttons.length)return;
 const index=buttons.indexOf(document.activeElement);
 const next=event.key==='ArrowDown'?index+1:index<=0?buttons.length-1:index-1;
 buttons[next%buttons.length]?.focus();
});
function updatePresence(people,id){
 peers=people;
 ownConnection=id;
 const previous=online;
 online=onlinePeople(people,id);
 if(previous.size!==online.size)$('onlineCount').textContent=online.size;
 // Cursor movement must not replace the focused button while the menu is open.
 if(peopleMenu.open&&(previous.size!==online.size||[...online].some(([key,p])=>{
  const old=previous.get(key);
  return !old||old.name!==p.name||old.page!==p.page;
 })))renderOnlineList();
 renderPeers();
 if(follow)void followPeer(follow);
}
const live=new Collaboration({onState:updateLiveState,onPresence:updatePresence,onChange:reconcileWorkspaceChanges});
async function reconcileWorkspaceChanges(change,id){
 if(doc?.id!==id)return;
 const nav=navigation,full=change.type==='snapshot';
 const known=full?issues:[];
 const needRevisions=full||change.events?.some(event=>event.kind==='revision');
 const layerChange=full||change.events?.some(event=>event.kind==='layers'&&event.ref===rev);
 const events=change.events??[];
 const reviewsChanged=full||events.some(event=>event.kind==='sheet_review'&&event.ref===rev);
 const refs=[...new Set(events.filter(event=>!['revision','layers','reaction','markup','sheet_review'].includes(event.kind)).map(event=>event.ref))];
 const marks=[...new Set(events.filter(e=>e.kind==='markup').map(e=>e.ref))];
 const reactionChange=full||change.events?.some(event=>event.kind==='reaction'&&event.ref===rev);
 const [next,annotations,versions]=await Promise.all([
  full?api('/documents/'+id+'/issues'):refs.length
   ?api('/documents/'+id+'/issue-delta?'+new URLSearchParams(refs.map(ref=>['id',ref])))
   :Promise.resolve([]),
  full||marks.length?api('/documents/'+id+'/markups'+(full?'':'?'+new URLSearchParams(marks.map(ref=>['id',ref])))):[],
  needRevisions?api('/documents/'+id+'/revisions'):Promise.resolve(null),
  reactionChange?reactions.sync():null,
  reviewsChanged?sheetReviews.sync():null
 ]);
 if(doc?.id!==id||nav!==navigation)return;
 next.push(...annotations);
 const byId=new Map(issues.map(issue=>[issue.id,issue]));
 if(full){
  const present=new Set(next.map(issue=>issue.id));
  for(const issue of known){
   if(present.has(issue.id))continue;
   byId.delete(issue.id);
   rememberMarkupDeletion(issue.id);
  }
 }
 for(const issue of next){
  if(issue.deleted_at){
   byId.delete(issue.id);
   rememberMarkupDeletion(issue.id);
   continue;
  }
  if(deletedMarkups.has(issue.id)||issue.version<(byId.get(issue.id)?.version??0))continue;
  byId.set(issue.id,issue);
  if(issue.status!=='markup')updateWorkThread(issue);
 }
 issues=[...byId.values()];
 if(layerChange&&layers)await layers.refresh();
 if(doc?.id!==id||nav!==navigation)return;
 layers?.render();
 if(versions)setRevisions(versions,$('revisions').value||rev);
 if(full||next.length){renderList();renderOverlay();}
 if(selected){
  const item=byId.get(selected.id),active=document.activeElement;
  if(item){
   if($('detail').contains(active)&&!active.closest('.correction-compose,.screenshot-preview'))dirtyDetail=true;
   else if(JSON.stringify(item)!==JSON.stringify(selected)||versions){selected=item;renderDetail();}
  }
 }
 scheduleCounters();
}
$('detail').addEventListener('focusout',()=>setTimeout(()=>{if(dirtyDetail&&!$('detail').contains(document.activeElement)){dirtyDetail=false;const item=issues.find(i=>i.id===selected?.id);if(item){selected=item;renderDetail();}}},0));
const sketchTimes=new Map();
function renderPeers(){
 for(const key of sketchTimes.keys())if(!peers.some(p=>p.connection===key&&p.sketch))sketchTimes.delete(key);
 for(const sheet of visibleSheets)renderSheetPeers(sheet);
 if(currentSheet&&!visibleSheets.has(currentSheet))renderSheetPeers(currentSheet);
}
function renderSheetPeers(sheet){
 const {overlay:layer,spec}=sheet;
 if(!spec)return;
 layer.querySelectorAll('.remote-cursor,.remote-sketch').forEach(e=>e.remove());
 for(const p of peers){
  if(p.connection===ownConnection||p.revision!==rev||p.page!==sheet.number||!Number.isFinite(p.x))continue;
  const sketch=checkedSketch(p.sketch);
  let drawing=false;
  if(sketch){
   const last=sketchTimes.get(p.connection);
   if(last?.tick!==sketch.tick)sketchTimes.set(p.connection,{tick:sketch.tick,until:Date.now()+4500});
   const style=layerStyle({layer_id:sketch.layer});
   if(sketchTimes.get(p.connection).until>Date.now()&&(!style||style.visible)){
    const preview=shapeElement(sketchShape(sketch),style?.color||'#0891b2','',spec);
    preview.classList.add('remote-sketch');
    preview.setAttribute('pointer-events','none');
    layer.append(preview);
    drawing=true;
   }
  }
  const g=svg('g',{class:'remote-cursor',transform:`translate(${p.x*spec.width} ${p.y*spec.height}) rotate(${-sheet.rotation}) scale(${1/zoom})`,'pointer-events':'none'});
  const arrow=svg('path',{d:'M0 0 L0 18 L5 12 L13 12 Z',fill:'#0891b2'});
  const label=svg('text',{x:12,y:24,'font-size':12,fill:'#075985',stroke:'white','stroke-width':3,'paint-order':'stroke'});
  label.textContent=p.name+(drawing?' · Draft':'');
  g.append(arrow,label);
  layer.append(g);
 }
}
setInterval(()=>{
 for(const stamp of sketchTimes.values())if(stamp.until&&stamp.until<Date.now()){
  stamp.until=0;renderPeers();break;
 }
},1000);
function currentSketch(){
 if(!canCreateMarkup()||document.hidden)return;
 if(measureMode==='dimension'&&measurement){
  return sketchOf({shape:{kind:'dimension',points:[measurement.start,measurement.end]},
   layer_id:measurement.target?.layer_id??layers?.current});
 }
 const pending=gesture?.shape?gesture:pathDraft;
 if(pending){
  const shape=pending.hover?{...pending.shape,points:[...pending.shape.points,pending.hover]}:pending.shape;
  return sketchOf({shape,layer_id:pending.target?.layer_id??layers?.current});
 }
 if(sharedDrafts.has(draft)&&activeDrafts?.items.includes(draft)&&reviewPanel.dataset.view==='draft'&&drawable(draft))return sketchOf(draft);
}
function stopFollowing(){
 if(!follow)return;
 if(follow.loadingPage)pageLoad++;
 follow=null;
 stopButton.hidden=true;
 if(peopleMenu.open)renderOnlineList();
}
function selectPerson(id){
 const target=online.get(id);
 peopleMenu.open=false;
 $('onlineToggle').focus({preventScroll:true});
 const same=follow?.id===id;
 stopFollowing();
 if(same||!target?.revision||target.connection===ownConnection)return;
 if(gesture||pathDraft||measurement||savingDrafts.size){
  notify('Finish the current drawing action before following.');
  return;
 }
 cancelWheelZoom();
 cancelSheetScroll();
 if(compactLayout.matches)for(const toggle of [...panelToggles,layerToggle])setPanel(toggle,false);
 follow={id};
 stopButton.firstElementChild.textContent='Following '+target.name;
 stopButton.setAttribute('aria-label','Stop following '+target.name);
 stopButton.hidden=false;
 void followPeer(follow);
}
stopButton.onclick=stopFollowing;
view.addEventListener('wheel',stopFollowing,{passive:true});
function resumeOwnView(event){
 if(follow&&!peopleMenu.contains(event.target)&&!stopButton.contains(event.target))stopFollowing();
}
document.addEventListener('pointerdown',resumeOwnView,true);
document.addEventListener('click',resumeOwnView,true);
document.addEventListener('keydown',event=>{
 if(!follow||peopleMenu.open)return;
 if(event.key==='Escape'){
  stopFollowing();
  event.preventDefault();
  event.stopImmediatePropagation();
 }else if(event.target===view||['+','=','-','0','[',']','PageDown','PageUp'].includes(event.key))stopFollowing();
},true);
async function followPeer(session){
 if(!online.get(session.id)?.revision){stopFollowing();return;}
 if(session.busy)return;
 session.busy=true;
 try{
  // Re-read the target after each await. A new sheet can arrive while the prior one loads.
  while(session===follow){
   const p=online.get(session.id);
   if(sameViewport(session.applied,p))return;
   session.applied=null;
   if(p.revision!==rev||!page){
    $('revisions').value=p.revision;
    if(!await openRevision(p.revision,p.page))break;
    continue;
   }
   if(page.page!==p.page){
    session.loadingPage=true;
    const opened=await openPage(p.page);
    session.loadingPage=false;
    if(!opened)break;
    continue;
   }
   const turned=currentSheet.rotation!==p.rotation;
   if(turned){
    currentSheet.rotation=p.rotation;
    layoutSheet(currentSheet);
   }
   const resized=zoom!==p.zoom;
   zoom=p.zoom;
   centerOn(p.cx,p.cy);
   if(turned)renderSheetOverlay(currentSheet);
   else if(resized)renderSheetPeers(currentSheet);
   session.applied=p;
   return;
  }
  if(session===follow)stopFollowing();
 }catch(error){
  if(session===follow){stopFollowing();notify(error.message);}
 }finally{session.busy=false;}
}
setInterval(()=>{
 if(browserPDF&&!live.enabled)return;
 if(markupMotion)return;
 if(!page||!rev||follow?.busy){if(browserPDF)live.publish(null);return;}
 if(follow?.applied){
  // Relay the exact center without accumulating rounding errors between different window sizes.
  const {revision,page,rotation,zoom,cx,cy}=follow.applied;
  live.publish({revision,page,rotation,zoom,cx,cy,...lastPointer});
  return;
 }
 const b=stage.getBoundingClientRect(),v=view.getBoundingClientRect();
 const {rotation}=currentSheet;
 const [x,y]=inverse((v.left+view.clientWidth/2-b.left)/zoom,(v.top+view.clientHeight/2-b.top)/zoom,page.width,page.height,rotation);
 const clamp=value=>Math.max(0,Math.min(1,value));
 live.publish({revision:rev,page:page.page,rotation,zoom,...lastPointer,sketch:currentSketch(),cx:clamp(x/page.width),cy:clamp(y/page.height)});
},100);
document.addEventListener('keydown',e=>{if(!page||['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName)||document.querySelector('dialog[open]'))return;if(e.key==='+'||e.key==='=')setZoom(zoom*1.25);else if(e.key==='-')setZoom(zoom/1.25);else if(e.key==='0')fit();else if(e.key==='Escape')setMarkupTool('pan');else if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();$(e.shiftKey?'redo':'undo').click();}});
const erpOrigin='https://mgl-design-system.pages.dev';
const verifierHex=bytes=>Array.from(bytes,value=>value.toString(16).padStart(2,'0')).join('');
async function connectEmbeddedProject(){
 if(window.parent===window)throw Error('Open '+appName+' from the ERP project page.');
 const verifier=verifierHex(crypto.getRandomValues(new Uint8Array(32)));
 const input=new TextEncoder().encode('review-embed:'+embeddedProject+':'+verifier);
 const challenge=verifierHex(new Uint8Array(await crypto.subtle.digest('SHA-256',input)));
 const code=await new Promise((resolve,reject)=>{
  const announce=()=>window.parent.postMessage({type:'mgl-review:authorize',project:embeddedProject,challenge},erpOrigin);
  const cleanup=()=>{clearInterval(poll);clearTimeout(timeout);window.removeEventListener('message',receive);};
  function receive(event){
   if(event.origin!==erpOrigin||event.source!==window.parent||
    event.data?.type!=='mgl-review:authorization'||event.data.challenge!==challenge)return;
   cleanup();
   if(/^[a-f0-9]{64}$/.test(event.data.code??''))resolve(event.data.code);
   else reject(Error('MGL ERP could not authorize this project.'));
  }
  const poll=setInterval(announce,500);
  const timeout=setTimeout(()=>{cleanup();reject(Error('The ERP connection timed out.'));},30000);
  window.addEventListener('message',receive);
  announce();
 });
 const result=await api('/auth/erp/embed',{method:'POST',body:{code,project:embeddedProject,verifier}});
 embedToken=result.token;
}
async function startWorkspace(){
 if(embeddedProject){
  document.documentElement.dataset.reviewEmbed='';
  $('retryEmbed').onclick=()=>location.reload();
  $('loginError').textContent='Connecting to MGL ERP…';
  try{await connectEmbeddedProject();await boot();}
  catch(error){$('loginError').textContent=error.message;$('retryEmbed').hidden=false;}
  return;
 }
 const url=new URL(location.href);
 const code=browserPDF?new URLSearchParams(url.hash.slice(1)).get('erp_code'):null;
 let signInError;
 if(code){
  url.hash='';
  history.replaceState(null,'',url);
  try{
   const {path}=await api('/auth/erp/callback',{method:'POST',body:{code}});
   history.replaceState(null,'',path);
  }catch(error){signInError=error;}
 }
 try{await boot();}catch(error){
  if(!$('app').hidden){notify(error.message);return;}
  try{
   const config=await api('/auth/config');
   if(config.mode==='erp'){
    const destination=new URL(location.href),query=new URLSearchParams();
    const issue=destination.searchParams.get('issue'), id=projectRoute.exec(destination.pathname)?.[1];
    const folder=folderRoute.exec(destination.pathname)?.[1];
    if(issue)query.set('issue',issue);
    if(id)query.set('document',id);
    if(folder)query.set('folder',folder);
    if(reviewProject)query.set('project',reviewProject);
    $('erpSignIn').href='/api/auth/erp/start'+(query.size?'?'+query:'');
    $('erpLogin').hidden=false;
   }else $('loginForm').hidden=false;
   if(signInError||error.status!==401)$('loginError').textContent=(signInError||error).message;
  }catch(error){$('loginError').textContent=error.message;}
 }
}
const splitView=createSplitView({
 $,options,
 progress:loadingBar($('referenceProgress')),
 rotationFor:(id,n)=>id===rev?sheetByNumber.get(n).rotation:savedAngle(savedRotations(id),n),
 prepareLayout(){
  const collapsed=panelToggles.filter(toggle=>toggle.getAttribute('aria-expanded')==='true'&&
   (toggle!==reviewToggle||reviewPanel.dataset.view==='list'));
  for(const toggle of collapsed)setPanel(toggle,false);
  const continuous=!singlePage&&fitView;
  if(continuous)setPageLayout(true);
  return ()=>{
   if(!compactLayout.matches)for(const toggle of collapsed){
    if(toggle!==$('togglePages')||$('layerPanel').hidden)setPanel(toggle,true);
   }
   if(continuous)setPageLayout(false);
  };
 },
 current:()=>page&&({
  doc,rev,revisions,manifest,number:page.page,
  documents:docs.map(d=>[d.id,[me.projectNames?.[d.erp_project],folders.find(f=>f.id===d.folder_id)?.title,d.title].filter(Boolean).join(' / ')])
 }),
 list:(id,signal)=>api('/documents/'+id+'/revisions',{signal:timePreparation(signal,15000)}),
 read:(id,signal,progress)=>browserPDF?preparedRevision(id,signal,progress):
  api('/revisions/'+id+'/manifest',{signal:timePreparation(signal,15000)}),
 load:(image,id,n,signal)=>loadPreparedImage(image,browserPDF?preparedUrl(id,n,'fit'):previewUrl(id,n,1200),timePreparation(signal,20000)),
 detail:browserPDF?async(image,id,n,stored,signal,report)=>{
  // A reference always shows the source PDF, independent of personal layer settings.
  if(id===rev&&customPdfLayers)return false;
  const pdf=await pdfRenderer();
  await pdf.preview(id,n,2560,image,signal,stored,report);
  return id!==rev||!customPdfLayers;
 }:null
});
void startWorkspace().finally(()=>{
 $('bootScreen').hidden=true;
 $('login').hidden=!$('app').hidden;
});

// Comparison intentionally uses bounded full-sheet previews rather than two full PDF downloads.
let comparisonGeneration=0,comparisonAbort;
$('compareDialog').addEventListener('close',()=>comparisonAbort?.abort());
// ChatGPT receives only the copy the reviewer chooses to attach.
let chatReview;
const chatDraftPrefix=actor=>'mgl-review:chat-drafts:'+encodeURIComponent(actor)+':';
const chatDraftKey=id=>chatDraftPrefix(me.id)+encodeURIComponent(doc.id)+':'+encodeURIComponent(id);
function readChatDraft(id){
 const key=chatDraftKey(id);
 let editor;
 try{
  const number=Number(sessionStorage.getItem(key+':editor'));
  if(Number.isInteger(number)&&number>0&&sessionStorage.getItem(`mgl-draft:${me.id}:${id}:${number}`))editor=number;
 }catch{}
 for(const kind of ['sessionStorage','localStorage']){
  try{
   const text=window[kind].getItem(key);
   if(text)return {text,editor,tabOnly:kind==='sessionStorage'};
  }catch{}
 }
}
$('chatReviewButton').onclick=safe(()=>openChatReview());
async function openChatReview(saved,resume){
 const revision=rev,version=revisionLoad,number=page?.page;
 if(!number)return;
 const initialView=reviewPanel.dataset.view,load=pageLoad;
 const {reviewDialog,findingMarkup,findingStatus,findingFocus}=await import('./chatgpt-review.mjs');
 if(version!==revisionLoad||rev!==revision)return;
 chatReview??=reviewDialog($);
 const context={revision,number,total:manifest.pages.length,doc,docs,revisions,api,actor:me.id,
  draftKey:chatDraftKey(revision),notify,currentSheet:()=>page?.page,
  onRestored:()=>{$('chatResume').hidden=['chat','draft','drafts'].includes(reviewPanel.dataset.view);},
  browserPDF,customPdfLayers,icon,redraw:renderOverlay,
  assigneeChoices,sharesDrawingWith:id=>browserPDF&&!!me.projects&&!members.includes(id),
  performerFor:n=>version===revisionLoad&&rev===revision?loadPerformer(sheetByNumber.get(n)):null,
  showDrafts:()=>setReviewView('chat',true),
  clearDrafts(){
   $('chatResume').hidden=true;
   if(reviewPanel.dataset.view==='chat')setReviewView('list');
  },
  outcome(row,draftId){
   const items=draftsForSheet(row.sheet).items;
   return findingStatus(row,issues,items,me.id,revision)||(draftId&&items.some(item=>item.id===draftId)?'Draft created':'');
  },
  async read(source,n,signal){
   if(browserPDF&&source.detail){
    const pdf=await pdfRenderer();
    signal.throwIfAborted();
    return pdf.preview(source.id,n,3000,null,signal,source.manifest);
   }
   const url=browserPDF?preparedUrl(source.id,n,'fit'):previewUrl(source.id,n,1200);
   const response=await fetch(url,{signal:timePreparation(signal,30000),priority:'low',mode:'same-origin'});
   if(!response.ok||!/^image\/(png|webp)/.test(response.headers.get('content-type')??'')){
    void response.body?.cancel();
    throw Error('Sheet '+n+' is unavailable. Check access and try again.');
   }
   return response.blob();
  },
  async locate(findings,mode,signal){
   const {sheet}=findings[0];
   const publish=mode==='publish',create=mode==='draft',layer=layers?.current;
   if(version!==revisionLoad||rev!==revision)throw Error('Reopen the original revision.');
   if(gesture||pathDraft||measurement)throw Error('Finish the active drawing tool first.');
   stopFollowing();
   if(mode==='view'&&compactLayout.matches)setPanel(reviewToggle,false);
   if(sheet!==page?.page){
    if(!await openPage(sheet))throw Error('Reopen the original revision.');
   }
   signal.throwIfAborted();
   if(create){
    for(const n of new Set(findings.map(row=>row.sheet))){
     const target=sheetByNumber.get(n);
     if(!target)throw Error('Check the drawing revision and sheet numbers.');
     if(!target.spec)await ensureSheet(target);
     signal.throwIfAborted();
    }
   }
   if((create||publish)&&browserPDF&&!canCreateMarkup()){
    const deadline=performance.now()+15000;
    while(!canCreateMarkup()&&page?.page===sheet&&performance.now()<deadline){
     await new Promise(resolve=>setTimeout(resolve,100));
     signal.throwIfAborted();
    }
   }
   if(version!==revisionLoad||rev!==revision||sheet!==page?.page)throw Error('The sheet changed. Try again.');
   if(create||publish){
    if(!canCreateMarkup())throw Error('Wait for the sheet to finish opening, then try again.');
    if(layer!==layers?.current)throw Error('The markup layer changed. Check the layer and try again.');
    if(findings.some(row=>row.assignee)){
     const eligible=new Set(assigneeChoices().map(person=>person.id));
     if(findings.some(row=>row.assignee&&!eligible.has(row.assignee)))throw Error('The selected person is no longer eligible. Choose another person.');
    }
    const proposals=findings.map(row=>{
     const {sheet}=row;
     const state=draftsForSheet(sheet);
     if(!state||!sheetByNumber.has(sheet))throw Error('Check the drawing revision and sheet numbers.');
     const item={id:crypto.randomUUID(),layer_id:layer,assignee:row.assignee,fromSheet:row.fromSheet,...findingMarkup(row,sheetByNumber.get(sheet).spec)};
     checkedShape(item.shape,manifest.pages.length);
     if(!drawable(item))throw Error('Choose a visible, unlocked markup layer in Layers.');
     return {item,state,sheet};
    });
    if(publish){
     if(proposals.length!==1)throw Error('Choose one finding.');
     const {item,state}=proposals[0];
     const prior=findingStatus(findings[0],issues,state.items,me.id,revision);
     if(prior)throw Error('This finding is already on the drawing.');
     const result=await publishDraft(item,revision,sheet);
     signal.throwIfAborted();
     applyIssue(result);
     if(item.assignee){
      refreshInbox().catch(()=>{});
      refreshWork().catch(()=>{});
     }
     if(page?.page===sheet)focusIssue(findingFocus(findings[0],page),true);
     return;
    }
    setMarkupTool('select');
    const changed=new Map();
    for(const {item,state,sheet} of proposals){
     state.items.push(item);
     recordDraftChange({kind:'add',id:item.id},state);
     if(!changed.has(sheet))state.selected=item.id;
     changed.set(sheet,state);
    }
    selectDraft(proposals[0].item,true);
    layers?.pick(proposals[0].item);
    for(const [number,state] of changed){
     saveSheetDrafts(state);
     const target=sheetByNumber.get(number);
     if(target===currentSheet||visibleSheets.has(target))renderSheetOverlay(target);
    }
    focusIssue(findingFocus(findings[0],page),true);
    return proposals.map(({item})=>item.id);
   }
   setMarkupTool(mode==='view'&&markupTool==='select'&&!measureMode?'select':'pan');
   if(mode==='preview'){fit();return;}
   focusIssue(findingFocus(findings[0],page),true);
  }
 };
 if(saved)return chatReview.restore(context,saved,resume&&initialView===reviewPanel.dataset.view&&load===pageLoad);
 chatReview.open(context);
}

const revisionCheck=createRevisionCheck({$,state:()=>({revisions,issues}),showIssue:openIssue,notify,
 manifest:(id,signal)=>browserPDF?preparedRevision(id,timePreparation(signal,120000)):
  api('/revisions/'+id+'/manifest',{signal:timePreparation(signal,15000)}),
 load:(image,id,n,signal)=>loadPreparedImage(image,browserPDF?preparedUrl(id,n,'fit'):previewUrl(id,n,1200),timePreparation(signal,20000))
});
async function refreshComparison(){
 const ids=[$('compareBefore').value,$('compareAfter').value],number=Number($('comparePage').value);
 const generation=++comparisonGeneration,message=$('compareMessage'),grid=$('compareGrid');
 comparisonAbort?.abort();
 const controller=comparisonAbort=new AbortController(),signal=controller.signal;
 const images=[$('beforeImage'),$('afterImage')];
 grid.hidden=true;
 for(const image of images)image.removeAttribute('src');
 if(ids[0]===ids[1]){message.textContent='Choose different revisions';return;}
 if(!Number.isInteger(number)||number<1){message.textContent='Choose a valid sheet';return;}
 message.textContent=browserPDF?'Waiting for both PDFs to be ready…':'Loading sheet previews…';
 try{
  const manifests=await Promise.all(ids.map(id=>browserPDF?preparedRevision(id,signal):api('/revisions/'+id+'/manifest',{signal})));
  signal.throwIfAborted();
  if(!manifests.every(m=>browserPDF?number<=m.total_pages:m.pages.some(p=>p.page===number))){
   throw Error('Sheet does not exist in both revisions');
  }
  const imageSignal=browserPDF?signal:timePreparation(signal,10000);
  await Promise.all(ids.map((id,index)=>browserPDF
   ?loadPreparedImageWithRetry(images[index],preparedUrl(id,number,'fit'),imageSignal)
   :loadPreparedImage(images[index],previewUrl(id,number,1200),imageSignal)));
  if(generation!==comparisonGeneration||signal.aborted)return;
  message.textContent='Preview ready';
  grid.hidden=false;
 }catch(error){
  if(generation===comparisonGeneration&&!signal.aborted){
   message.textContent=error.name==='EncodingError'||error.name==='TimeoutError'?'Preview could not be loaded':error.message;
   controller.abort();
  }
 }
}
function compareVersions(before,after,number){
 const items=revisions.map(r=>[r.id,`V${r.pdf_version} · ${name(r.author)}`]);
 options($('compareBefore'),items,before);
 options($('compareAfter'),items,after);
 $('comparePage').value=number;
 $('compareDialog').showModal();
 refreshComparison();
}
function compareIssue(i){
 const number=rev===i.revision_id&&taskSheets(i).find(s=>s.page===page?.page)?.page;
 compareVersions(i.revision_id,i.evidence_revision,number||i.page);
}
$('compare').onclick=()=>{
 if(page&&revisions.length>=2)compareVersions(revisions.find(r=>r.id!==rev)?.id,rev,page.page);
};
$('compareRefresh').onclick=refreshComparison;
$('compareDialog').addEventListener('close',()=>{comparisonGeneration++;});
let measurement=null,measureMode=null,scales;
let ticks=[],tickRequest;
function clearTicks(){
 tickRequest?.abort();
 tickRequest=undefined;
 ticks=[];
}
function loadTicks(){
 if(!browserPDF||!page||tickRequest)return;
 tickRequest=new AbortController();
 const {signal}=tickRequest,sheet=page,id=rev;
 pdfRenderer().then(pdf=>pdf.dimensionReferences(id,sheet.page,signal)).then(refs=>{
  if(signal.aborted||sheet!==page||id!==rev)return;
  ticks=refs;
  // A finished measurement never moves when the optional PDF read arrives.
  if(measurement?.settings)measurement.reference=referenceFor(measurement);
  if(measureMode||measurement)syncPathHint();
 }).catch(()=>{}); // Manual points remain available on scans and limited sheets.
}
function tickRadius(){return Math.min(8,6/zoom);}
function referenceFor({start,end,radius}){
 if(!radius)return;
 const ref=tickReference(start,end,ticks,page,radius);
 if(!ref)return;
 try{
  if(forSegment(sheetScale(),start,end)===forSegment(sheetScale(),ref.a,ref.b))return ref;
 }catch{} // Never move a calibration into another viewport.
}
function measurePoint(e){
 const p=point(e);
 if(e.altKey||measureMode==='area')return p;
 const tick=nearestTick(p,ticks,page,tickRadius());
 if(tick){
  try{forSegment(sheetScale(),p,tick);return tick;}catch{}
 }
 return p;
}
const scaleDialog=createScaleDialog({
 begin:startMeasure,notify,
 applied(resume){
  if(measurement?.settings){
   measurement=null;
   syncPathHint();
  }
  syncScaleStatus();
  if(resume==='measure')startMeasure('measure');
  else if(resume==='dimension')setMarkupTool('dimension');
  else if(typeof resume==='function')resume();
  else renderOverlay();
 }
});
function sheetScale(){return page&&scales?.get(page.page);}
function syncScaleStatus(){
 const s=sheetScale();
 const label=s?scaleLabel(s):'Set scale';
 const count=s?.areas?.length;
 $('scaleStatus').textContent=label+(count?' +'+count:'');
 $('calibrate').dataset.set=String(!!s);
 $('calibrate').title=s?'Set scale · '+label+' · '+s.unit+(count?' · '+count+' viewports':''):'Set scale';
}
function openScale(resume){
 if(!page||gesture)return;
 loadTicks();
 if(typeof resume!=='function')setMarkupTool('pan');
 scaleDialog.open(scales,page,manifest.pages,resume);
}
function startMeasure(mode){
 if(!page)return;
 if(mode==='measure'&&!sheetScale()){openScale('measure');return;}
 setMarkupTool('pan');
 loadTicks();
 measureMode=mode;
 syncViewerControls();
 renderOverlay();
}
function beginSegment(e,target){
 gesture={measure:true,pointerId:e.pointerId,second:!!measurement,x:e.clientX,y:e.clientY};
 measurement??={start:measurePoint(e),target,radius:e.altKey?0:tickRadius()};
 moveSegment(e);
}
function moveSegment(e){
 const p=measurePoint(e);
 measurement.end=e.shiftKey&&measureMode!=='area'?snappedPoint(measurement.start,p,page):p;
 renderMeasurement();
}
function dimensionScale([a,b]){
 pageDistance(a,b,page.width,page.height);
 return dimensionFields(sheetScale(),a,b,page.user_unit);
}
$('useMeasurement').onclick=()=>{
 if(!measurement?.settings||gesture)return;
 const ref=measurement.reference??{a:measurement.start,b:measurement.end};
 scaleDialog.open(scales,page,manifest.pages,()=>{
  const {a:start,b:end}=ref;
  measurement={start,end,settings:dimensionScale([start,end]),reference:ref.mm?ref:undefined};
  syncViewerControls();
  renderMeasurement();
 },ref);
};
$('recalculateDimension').onclick=function recalculate(){
 if(!canCreateMarkup()||draft?.shape.kind!=='dimension'||chosen.length!==1||!drawable(draft)||draft.shape.locked||savingDrafts.size)return;
 if(!sheetScale()){
  const item=draft;
  openScale(()=>{if(draft===item)recalculate();});
  return;
 }
 try{
  const points=world(draft.shape,page).map(p=>({x:p.x/page.width,y:p.y/page.height}));
  const shape={...draft.shape};
  delete shape.scaleY;
  Object.assign(shape,dimensionScale(points));
  applyObjects({items:activeDrafts.items.map(i=>i===draft?{...draft,shape}:i),ids:[draft.id]},true);
 }catch(error){notify(error.message);}
};
function finishMeasurement(g,e){
 moveSegment(e);
 if(!g.second&&Math.hypot(g.x-e.clientX,g.y-e.clientY)<3){
  syncViewerControls();return;
 }
 const mode=measureMode,{start:a,end:b,target}=measurement;
 const radius=e.altKey?0:Math.min(measurement.radius,tickRadius());
 const reference=referenceFor({start:a,end:b,radius});
 measurement=measureMode=null;
 try{
  pageDistance(a,b,page.width,page.height);
  if(mode==='dimension'){
   const points=[a,b];
   commitDrawing({kind:'dimension',points,...dimensionScale(points)},target);
  }else if(mode==='measure'){
   measurement={start:a,end:b,settings:dimensionScale([a,b]),radius,reference};
   notify('');
  }else if(reference&&mode!=='area')scaleDialog.finishPick(mode,reference.a,reference.b,reference.mm);
  else scaleDialog.finishPick(mode,a,b);
 }catch(error){notify(error.message);}
 syncViewerControls();
 renderSheetOverlay(currentSheet);
}
function renderMeasurement(){
 overlay.querySelector('.measurement')?.remove();
 if(!page||!measurement&&!measureMode&&markupTool!=='dimension')return;
 const {width:w,height:h}=page;
 const group=svg('g',{class:'measurement','pointer-events':'none',stroke:'#0074ae',fill:'none'});
 const box=(left,top,right,bottom)=>group.append(svg('rect',{
  x:left*w,y:top*h,width:(right-left)*w,height:(bottom-top)*h,
  'vector-effect':'non-scaling-stroke','stroke-dasharray':'6 4',fill:'#0284c70b'
 }));
 const label=(x,y,value)=>{
  const text=svg('text',{x,y,fill:'#005781','font-size':14/zoom,'font-weight':600,
   stroke:'white','stroke-width':4/zoom,'paint-order':'stroke','text-anchor':'middle',
   transform:'rotate('+(-currentSheet.rotation)+' '+x+' '+y+')'});
  text.textContent=value;
  group.append(text);
 };
 overlay.append(group);
 if(measureMode||markupTool==='dimension')for(const r of sheetScale()?.areas??[]){
  box(r.left,r.top,r.right,r.bottom);
  label((r.left+r.right)*w/2,r.top*h+16/zoom,r.name+' · '+scaleLabel(r));
 }
 if(!measurement)return;
 const {start:a,end:b,settings}=measurement;
 if(measureMode==='area'){
  box(Math.min(a.x,b.x),Math.min(a.y,b.y),Math.max(a.x,b.x),Math.max(a.y,b.y));
  return;
 }
 const dx=(b.x-a.x)*w,dy=(b.y-a.y)*h;
 group.append(svg('line',{x1:a.x*w,y1:a.y*h,x2:b.x*w,y2:b.y*h,'stroke-width':2,'vector-effect':'non-scaling-stroke'}));
 for(const p of [a,b]){
  const snapped=ticks.some(ref=>p===ref.a||p===ref.b);
  group.append(svg('circle',{cx:p.x*w,cy:p.y*h,r:3.5/zoom,fill:snapped?'#0074ae':'white','stroke-width':2/zoom}));
 }
 if(!dx&&!dy)return;
 let value;
 try{
  value=measureMode?.startsWith('calibrate')?(Math.hypot(dx,dy)*pointMM*(page.user_unit??1)).toFixed(3)+' mm on PDF':
   distanceText(dx,dy,settings??dimensionScale([a,b]));
 }catch(error){value=error.message;}
 const angle=currentSheet.rotation*Math.PI/180;
 label((a.x+b.x)*w/2-Math.sin(angle)*10/zoom,(a.y+b.y)*h/2-Math.cos(angle)*10/zoom,value);
}
$('measure').onclick=()=>measureMode==='measure'?setMarkupTool('pan'):startMeasure('measure');
$('calibrate').onclick=()=>openScale();
