// Optional aids for vector drawings. Look for a centred numeric label over
// a straight stroke with a perpendicular witness line at each end. All
// geometry below is in the PDF viewport, before viewer zoom or rotation.
export async function readDimensionReferences(page,ops,config,signal){
  const view=page.getViewport({scale:1}),base=new DOMMatrix(view.transform);
  const text=await page.getTextContent({includeMarkedContent:true});
  signal.throwIfAborted();
  if(text.items.length>30000)return [];
  const labels=new Map(),lines=[],ticks=new Set();
  const key=(vertical,x,y)=>[+vertical,Math.round(x*20),Math.round(y*20)].join('/');
  const bucket=(vertical,center)=>Math.floor(center/4)*2+Number(vertical);
  function visible(id){
    return !id||config.isVisible(id)&&config.reviewStyles?.get(id.id)?.opacity!==0;
  }
  let shown=true;
  const marked=[];
  for(const item of text.items){
    // PDF.js text marked content has no reliable visibility mapping for
    // optional groups. Do not use hidden layer text as a reference.
    if(item.type==='beginMarkedContent'||item.type==='beginMarkedContentProps'){
      marked.push(shown);
      shown=shown&&item.tag!=='OC';
    }else if(item.type==='endMarkedContent')shown=marked.pop()??true;
    else if(shown&&/^[1-9]\d{1,7}$/.test(item.str?.trim())&&item.width>0){
      const m=base.multiply(new DOMMatrix(item.transform));
      const size=Math.hypot(m.a,m.b),vertical=Math.abs(m.b)>Math.abs(m.a);
      if(!size||Math.min(Math.abs(m.a),Math.abs(m.b))>size*.001)continue;
      const center=(vertical?m.f:m.e)+Math.sign(vertical?m.b:m.a)*item.width*view.userUnit/2;
      const k=bucket(vertical,center);
      if(!labels.has(k))labels.set(k,[]);
      labels.get(k).push({center,across:vertical?m.e:m.f,size,mm:Number(item.str)});
    }
  }
  if(!labels.size)return [];
  const list=await page.getOperatorList({annotationMode:0});
  signal.throwIfAborted();
  if(list.fnArray.length>150000)return [];
  const stack=[];
  let m=base,work=0;
  for(let i=0;i<list.fnArray.length;i++){
    if(i&&i%4096===0){
      await new Promise(resolve=>setTimeout(resolve,0));
      signal.throwIfAborted();
    }
    const op=list.fnArray[i],args=list.argsArray[i];
    switch(op){
      case ops.save:
      case ops.paintFormXObjectBegin:
        stack.push(m);
        if(op===ops.paintFormXObjectBegin&&args[0])m=m.multiply(new DOMMatrix(args[0]));
        break;
      case ops.restore:
      case ops.paintFormXObjectEnd:m=stack.pop()??base;break;
      case ops.transform:m=m.multiply(new DOMMatrix(args));break;
      case ops.beginMarkedContent:
      case ops.beginMarkedContentProps:
        marked.push(shown);
        if(args?.[0]==='OC')shown=shown&&visible(args[1]);
        break;
      case ops.endMarkedContent:shown=marked.pop()??true;break;
      case ops.constructPath:{
        const [paint,data]=args,d=data?.[0];
        if(!shown||paint!==ops.stroke||!d||d.length>9)break;
        // Some PDF producers repeat moveTo before the single lineTo.
        const j=d.length===9&&d[0]===0?3:0;
        if(d.length!==j+6||d[j]!==0||d[j+3]!==1)break;
        const a=m.transformPoint({x:d[j+1],y:d[j+2]}),b=m.transformPoint({x:d[j+4],y:d[j+5]});
        const dx=Math.abs(a.x-b.x),dy=Math.abs(a.y-b.y),vertical=dy>dx;
        if(Math.min(dx,dy)>.02||Math.max(dx,dy)<.5||
          ![a,b].every(p=>p.x>=0&&p.x<=view.width&&p.y>=0&&p.y<=view.height))break;
        for(const p of [a,b])ticks.add(key(!vertical,p.x,p.y));
        if(Math.max(dx,dy)>5)lines.push({a,b,vertical});
        if(ticks.size>60000||lines.length>30000)return [];
        break;
      }
    }
  }
  const normalized=p=>({x:p.x/view.width,y:p.y/view.height});
  const refs=[];
  for(const {a,b,vertical} of lines){
    if(!ticks.has(key(vertical,a.x,a.y))||!ticks.has(key(vertical,b.x,b.y)))continue;
    const center=vertical?(a.y+b.y)/2:(a.x+b.x)/2,across=vertical?a.x:a.y;
    const k=bucket(vertical,center);
    let label;
    for(const index of [k-2,k,k+2])for(const item of labels.get(index)??[]){
      if(++work>200000)return [];
      if(Math.abs(item.center-center)>Math.min(2,item.size*.2)||
        Math.abs(item.across-across)>item.size*1.4)continue;
      label=label===undefined?item.mm:null;
    }
    if(label)refs.push({a:normalized(a),b:normalized(b),mm:label});
    if(refs.length>1000)return [];
  }
  return refs;
}

