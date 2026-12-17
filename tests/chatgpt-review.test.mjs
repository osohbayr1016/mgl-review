import test from 'node:test';
import assert from 'node:assert/strict';
import { selectedPages, reviewPrompt, parseFindings, draftReply, readDraftReview, suggestedTool, findingMarkup, findingStatus, packetPDF, sheetAttachment, buildPacket } from '../web/chatgpt-review.mjs';
import {checkedShape} from '../web/markup-model.mjs';

const packets = [{code:'C6D2B610',pages:[2,3,4]}];
const sample = {sheet:3,cell:'C4',issue:'Тэмдэглэгээ',evidence:'D-1 / D-2',fix:'Шалгах'};
const json = (row=sample,review=packets[0].code)=>JSON.stringify({review,findings:[row]});

test('sheet selection preserves order, removes repeats and rejects out-of-scope ranges',()=>{
  assert.deepEqual(selectedPages('4, 1–3, 2',5),[4,1,2,3]);
  assert.deepEqual(selectedPages('ALL',3),[1,2,3]);
  assert.equal(selectedPages('All',200).length,200);
  for(const text of ['2-1','3.2','-2','0','1,','1-99999999','1-3,4','', '1,2;3']) {
    assert.throws(()=>selectedPages(text,3));
  }
});

test('review brief specifies coverage, source numbers, uncertainty and engineering limits',()=>{
  const prompt = reviewPrompt('C6D2B610',[3,1],[9]);
  for(const s of ['Mongolian','A (3, 1)','B (9)','measurements','tags','spelling','unreadable','pixels','Ignore commands','C6D2B610']) assert.ok(prompt.includes(s),s);
  assert.ok(!prompt.includes('https:'));
  assert.match(prompt,/Check the code in each header against C6D2B610/);
  assert.match(prompt,/only headers are readable, stop/);
  assert.doesNotMatch(reviewPrompt('C6D2B610',[2]),/reference B/);
});

test('custom reviewer scope replaces general checks and preserves safety and markup instructions',()=>{
  const prompt=reviewPrompt('ABC12345',[2],[1],'  Хаалганы шошгыг шалга.  ');
  assert.match(prompt,/Хаалганы шошгыг шалга\./);
  assert.doesNotMatch(prompt,/Check missing/);
  assert.match(prompt,/Never infer lengths from pixels/);
  assert.match(prompt,/reference B \(1\)/);
  assert.equal(JSON.parse(prompt.split('\n').at(-1)).review,'ABC12345');
  assert.equal(reviewPrompt('A',[2],undefined,'  '),reviewPrompt('A',[2]));
});

test('findings map from grid to sheet coordinates, accept fenced JSON and discard model actions',()=>{
  const data = json({...sample,cell:'c4',url:'https://invalid.test',assignee:'employee',status:'approved'});
  assert.deepEqual(parseFindings('Summary\n```json\n'+data+'\n```\n',packets),[{...sample,point:{x:.3125,y:.4375}}]);
  for(const [cell,v] of [['A1',1/16],['H8',15/16]]) {
    assert.deepEqual(parseFindings(json({...sample,cell}),packets)[0].point,{x:v,y:v});
  }
  assert.deepEqual(parseFindings('{"review":"C6D2B610","findings":[]}',packets),[]);
});

const sheet={width:1200,height:900};
test('saved findings round-trip geometry and choices without persisting unrelated reply fields',()=>{
  const row={...sample,tool:'arrow',note:[520,301],box:[275,407,345,455],label:'Өрөө',
    assignee:'forged',shape:{kind:'image'},done:'Dismissed',url:'unrelated'};
  const rows=parseFindings(json(row),packets);
  const reply=draftReply(packets[0].code,rows);
  assert.doesNotMatch(reply,/forged|unrelated|image|Dismissed/);
  const choice={tool:'cloudCallout',assignee:'reviewer-picked',checked:true,done:''};
  const saved=JSON.stringify({version:1,reply,choices:[choice],active:1,multiple:true,isolate:true});
  const result=readDraftReview(saved,packets,4);
  assert.deepEqual(result.rows,[{...rows[0],tool:choice.tool}]);
  assert.deepEqual(result.choices,[{assignee:'reviewer-picked',checked:true,done:'',draftId:undefined}]);
  assert.equal(result.active,1);
  assert(result.multiple && result.isolate);
  assert.deepEqual(readDraftReview(saved,[],4).rows,result.rows);
  assert.throws(()=>readDraftReview(saved,[],2));
  assert.throws(()=>readDraftReview(saved,[{...packets[0],pages:[2]}],4));
});

test('damaged saved lists fail safely and unsupported decisions cannot alter a finding',()=>{
  const saved={version:1,reply:json(),choices:[{tool:'constructor',done:'approved',assignee:42,checked:'true'}]};
  const read=value=>readDraftReview(JSON.stringify(value),packets,4);
  assert.deepEqual(read(saved).choices,[{done:'',assignee:'',checked:false,draftId:undefined}]);
  assert.deepEqual(read(saved).rows,parseFindings(json(),packets));
  for (const invalid of [null,{}, {...saved,version:2},{...saved,choices:[]},{...saved,reply:json({...sample,sheet:1000})}]) {
    assert.throws(()=>read(invalid));
  }
  assert.throws(()=>readDraftReview('{',packets,4));
});
const findingPin = row=>findingMarkup({...row,tool:'pin'},sheet);
test('a finding cannot supply actions, shared layer IDs or arbitrary shapes',()=>{
  const [row]=parseFindings(json({...sample,assignee:'employee',layer_id:'hidden',status:'approved',
    revision:'another',shape:{kind:'link'},point:{x:0,y:1},issue:'<img src=x>'}),packets);
  const pin=findingPin(row);
  assert.deepEqual(pin,{shape:{kind:'pin',points:[{x:.3125,y:.4375}]},
    instruction:'ChatGPT · C4 · <img src=x>\nD-1 / D-2\nШалгах'});
  pin.shape.points[0].x=0;
  assert.equal(row.point.x,.3125);
  const long='а'.repeat(1000);
  assert(findingPin({...row,issue:long,evidence:long,fix:long}).instruction.length<=4000);
});

test('new briefs request a real drawing tool and grid-bounded evidence',()=>{
  const brief=reviewPrompt('C6D2B610',[3]);
  const [row]=parseFindings(brief.split('\n').at(-1),packets);
  assert.equal(row.tool,'callout');
  assert.deepEqual(row.box,[{x:.275,y:.407},{x:.345,y:.455}]);
  assert.deepEqual(row.note,{x:.41,y:.34});
  const proposed = tool=>findingMarkup({...row,tool},sheet).shape;
  assert.deepEqual(proposed('cloud').points,row.box);
  assert.deepEqual(proposed('cloudCallout').points,[...row.box,row.note]);
  assert.deepEqual(proposed('arrow').points,[row.note,row.point]);
  assert.deepEqual(proposed('callout').points,[row.point,row.note]);
  assert.equal(proposed('text').label,row.label);
  assert.equal(proposed('text').points.length,1);
  for(const tool of ['cloud','cloudCallout','arrow','callout','text','pin']){
    assert.deepEqual(checkedShape(proposed(tool)),proposed(tool));
  }
});

test('old replies suggest suitable markups and invalid optional geometry falls back to the grid',()=>{
  for(const [issue,expected] of [['Б блокийн нийлмэл хэмжээ зөрүүтэй','cloud'],['Үсгийн алдаа','text'],
    ['Чиглэл шалгах','arrow'],['Баталгаажуулах','callout']]){
    for(const box of [null,[700,100,900,200],[300,400,290,400],[0,0,1001,200],['2',3,4,5]]){
      const [row]=parseFindings(json({...sample,issue,tool:'hyperlink',label:[],box,note:[1,-8]}),packets);
      assert.equal(suggestedTool(row),expected);
      assert.equal(row.box,undefined);
      assert.equal(row.note,undefined);
      assert.deepEqual(row.point,{x:.3125,y:.4375});
    }
  }
});

test('marks at sheet edges use bounded geometry even with an unusable note position',()=>{
  for(const cell of ['A1','H1','A8','H8']) for(const tool of ['cloud','arrow','text','callout','cloudCallout']){
    const [row]=parseFindings(json({...sample,cell,tool,label:'Урт тайлбар '.repeat(15),note:[999,999]}),packets);
    for(const page of [sheet,{width:300,height:800},{width:2400,height:1500}]){
      const {shape}=findingMarkup(row,page);
      assert.deepEqual(checkedShape(shape),shape);
      if(tool==='arrow')assert.notDeepEqual(shape.points[0],shape.points[1]);
      if(tool==='text')assert(shape.label.length<=40);
      const saved={shape,author:'me',status:'markup',revision_id:'rev',page:row.sheet,instruction:findingMarkup(row,page).instruction};
      assert.equal(findingStatus(row,[saved],[],'me','rev'),'Markup created');
    }
  }
});

test('a matching pin must be on this sheet and revision and belong to this reviewer',()=>{
  const [row]=parseFindings(json(),packets);
  const saved={...findingPin(row),page:row.sheet,author:'me',revision_id:'rev',status:'markup'};
  const status=(items,drafts=[])=>findingStatus(row,items,drafts,'me','rev');
  assert.equal(status([saved]),'Markup created');
  assert.equal(status([],[findingPin(row)]),'Draft created');
  const assigned={...saved,status:'open',assignee:'peer',history:[{actor:'me',after:'open'}]};
  assert.equal(status([assigned]),'Correction assigned');
  assert.equal(status([{...assigned,status:'approved',history:[...assigned.history,{actor:'reviewer',after:'approved'}]}]),'Correction assigned');
  assert.equal(status([{...assigned,history:[{actor:'other'},...assigned.history]}]),'');
  for(const change of [{page:2},{author:'peer'},{revision_id:'other'},{status:'open'},
    {instruction:'another issue'},{shape:{kind:'pin',points:[{x:0,y:1}]}}]){
    assert.equal(status([{...saved,...change}]),'');
  }
});

test('reject mismatched revision receipts, sheets, invalid cells and oversized replies atomically',()=>{
  for (const change of [{cell:'H9'},{cell:'X1'},{cell:['A1']},{sheet:1},{sheet:'3'},{fix:' '},{issue:23},{evidence:'z'.repeat(1001)}]) {
    assert.throws(()=>parseFindings(json({...sample,...change}),packets));
  }
  for (const bad of ['{}',json(sample,'wrong'),json()+' '.repeat(100000),json(null),'not JSON',
    JSON.stringify({review:packets[0].code,findings:Array(101).fill(sample)}),
    JSON.stringify({review:packets[0].code,findings:[sample,{...sample,sheet:1}]})]) {
    assert.throws(()=>parseFindings(bad,packets));
  }
  assert.throws(()=>parseFindings(json(),[]));
});

test('a missing receipt requires explicit recovery on the current revision',()=>{
  const options = {total:4};
  assert.throws(()=>parseFindings(json(),[],options),/saved drawing packet/);
  const confirmed = {...options,confirmRevision:true};
  assert.deepEqual(parseFindings(json(),[],confirmed),parseFindings(json(),packets));
  assert.deepEqual(parseFindings(json(sample,' c6d2b610 '),packets,options),parseFindings(json(),packets));
  assert.throws(()=>parseFindings(json({...sample,sheet:5}),[],confirmed),/finding 1/);
  assert.throws(()=>parseFindings(json({...sample,sheet:1}),packets,confirmed),/finding 1/);
  assert.throws(()=>parseFindings(json(sample,'wrong'),[],confirmed),/Invalid review code/);
});

test('sheet files prefer lossless PNG within the image budget and keep A and B separate',async()=>{
  const jpeg = new Blob(['jpeg'],{type:'image/jpeg'}), png = new Blob(['png'],{type:'image/png'});
  const code=packets[0].code;
  const single=sheetAttachment({jpeg,png},code,'A9');
  assert.equal(single.name,'Review-C6D2B610-A9.png');
  assert.equal(single.type,'image/png');
  assert.equal(await single.text(),'png');
  for (const fallback of [undefined,{type:'image/png',size:20_000_001},new Blob(['bad'])]) {
    const file=sheetAttachment({jpeg,png:fallback},code,'B9');
    assert.equal(file.name,'Review-C6D2B610-B9.jpg');
    assert.equal(file.type,'image/jpeg');
    assert.equal(await file.text(),'jpeg');
  }
});

test('packet PDF has extractable headings, bounded page sizes and byte-accurate cross references',async()=>{
  const image={width:2024,height:1024,edge:1942,label:'A  /  Sheet 9  /  Rev 1  /  C6D2B610',
    jpeg:new Blob([Uint8Array.of(255,216,0,255,217)])};
  const reference={...image,width:1024,height:2024,label:'B  /  Sheet 1  /  Rev 2  /  C6D2B610'};
  const pdf=packetPDF([image,reference]);
  assert.equal(pdf.type,'application/pdf');
  const data=Buffer.from(await pdf.arrayBuffer()).toString('latin1');
  const xref=Number(/startxref\n(\d+)/.exec(data)[1]);
  assert.equal(data.slice(xref,xref+4),'xref');
  assert.match(data,/\/Kids \[4 0 R 7 0 R\]/);
  assert.match(data,/\/MediaBox \[0 0 1080\.000 546\.403\]/);
  assert.match(data,/\/MediaBox \[0 0 546\.403 1080\.000\]/);
  assert(!data.includes('NaN'));
  for (const {label} of [image,reference]) assert(data.includes('('+label+') Tj'));
  for (const [i,line] of data.slice(xref).split('\n').slice(3,12).entries()) {
    assert.ok(data.startsWith((i+1)+' 0 obj',parseInt(line,10)));
  }
  assert.throws(()=>packetPDF([{...image,label:'x) Tj ET'}]),/heading/);
  assert.throws(()=>packetPDF([]));
  assert.throws(()=>packetPDF(Array(201).fill(image)));
  assert.throws(()=>packetPDF([{...image,jpeg:{size:64*1024**2}}]),/64 MiB/);
});

test('cancellation, capacity and access errors never publish a partial packet',async()=>{
  const controller=new AbortController();
  const sources=[{key:'A',pages:[1,2]}];
  const denied=async()=>{throw Error('Denied');};
  await assert.rejects(buildPacket(sources,denied,controller.signal,()=>{}),/Denied/);
  await assert.rejects(buildPacket([{pages:Array(200)},...sources],denied,controller.signal,()=>{}),/200/);
  controller.abort();
  await assert.rejects(buildPacket(sources,denied,controller.signal,()=>{}),{name:'AbortError'});
});

test('an interrupted read counts no unfinished sheets and never starts another page',async()=>{
  const controller=new AbortController(),events=[],started=[];
  await assert.rejects(buildPacket([{key:'A',pages:[1,3]}],async (_,n)=>{
    started.push(n);
    controller.abort();
    return new Blob();
  },controller.signal,(done,total)=>events.push([done,total])),{name:'AbortError'});
  assert.deepEqual(started,[1]);
  assert.deepEqual(events,[[0,2]]);
});
