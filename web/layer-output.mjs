import { PDFDocument, PDFName, PDFHexString, PDFArray, PDFDict, PDFOperator, degrees } from './pdf-writer.mjs';
import { rows } from './layer-model.mjs';
import { isEmojiPin, inlineEmojiPin } from './reactions.mjs';
import { taskShapes, taskSheets, markComment } from './markup-model.mjs';

const name = PDFName.of;
const text = PDFHexString.fromText;
const mib = 1024 ** 2;
const png = canvas => new Promise((resolve,reject) => canvas.toBlob(blob =>
  blob ? resolve(blob) : reject(Error('Unable to encode this sheet')),'image/png'));

async function inlineImage(url, signal) {
  const response = await fetch(url,{signal});
  if (!response.ok) throw Error('A markup image is unavailable');
  const blob = await response.blob();
  if (blob.size > 65536) throw Error('Unexpected markup image size');
  return new Promise((resolve,reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(blob);
  });
}

// Reuse viewer geometry and the browser's Unicode shaping for the transparent
// markup overlay. The original PDF page streams are never rasterized by this step.
async function overlay(items, spec, style, {shapeElement,signal}) {
  // Assemble embedded images in an inert document, outside the viewer's image loader.
  const svg = document.implementation.createDocument('http://www.w3.org/2000/svg','svg').documentElement;
  svg.setAttribute('viewBox','0 0 '+spec.width+' '+spec.height);
  svg.setAttribute('font-family','Segoe UI, sans-serif');
  for (const {item,image,state,instruction=item.instruction} of items) {
    const color = style.color || (state ? '#1e40af' : item.status === 'approved' ? '#15803d' : '#dc2626');
    const source=image ? await inlineImage(image,signal) : null;
    for(const [index,shape] of taskShapes(item.shape).entries()){
      const mark = shapeElement(shape,color,markComment(shape,instruction,index),spec,source,style.color,true,item.correction_number);
      mark.setAttribute('opacity',style.opacity);
      svg.append(mark);
      if(isEmojiPin(shape))await inlineEmojiPin(mark,shape);
    }
  }
  const scale = Math.min(2,3072/Math.max(spec.width,spec.height),Math.sqrt(6000000/(spec.width*spec.height)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(spec.width*scale));
  canvas.height = Math.max(1, Math.round(spec.height*scale));
  svg.setAttribute('width',canvas.width);
  svg.setAttribute('height',canvas.height);
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)],{type:'image/svg+xml'}));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    canvas.getContext('2d').drawImage(image,0,0);
    return canvas;
  } finally { URL.revokeObjectURL(url); }
}

function dictionary(ctx, dict, key) {
  const existing = dict.lookupMaybe(name(key), PDFDict);
  if (existing) return existing;
  const child = ctx.obj({});
  dict.set(name(key), child);
  return child;
}

function optionalContent(doc, nodes, natives, styles) {
  const ctx = doc.context;
  const props = dictionary(ctx,doc.catalog,'OCProperties');
  const defaults = dictionary(ctx,props,'D');
  const original = props.lookupMaybe(name('OCGs'),PDFArray)?.asArray() ?? [];
  const refs = new Map(), on = [], off = [], locked = [], print = [];
  for (const ref of original) {
    const key = 'pdf-'+ref.objectNumber+'R'+(ref.generationNumber || '');
    const layer = styles.get(key);
    if (!layer) throw Error('Unsupported source layer. Use Print for a visual copy.');
    refs.set(key,ref);
    const usage = dictionary(ctx,ctx.lookup(ref,PDFDict),'Usage');
    dictionary(ctx,usage,'View').set(name('ViewState'),name(layer.export ? 'ON':'OFF'));
    dictionary(ctx,usage,'Print').set(name('PrintState'),name(layer.print && layer.export ? 'ON':'OFF'));
    dictionary(ctx,usage,'Export').set(name('ExportState'),name(layer.export ? 'ON':'OFF'));
  }
  for (const node of nodes) {
    const layer = styles.get(node.id);
    if (node.group || !layer.export) continue;
    const ref = ctx.register(ctx.obj({Type:'OCG',Name:text(node.name),Usage:{
      Print:{PrintState:layer.print?'ON':'OFF'},View:{ViewState:'ON'},Export:{ExportState:'ON'}
    }}));
    refs.set(node.id,ref);
  }
  for (const [id,ref] of refs) {
    const state = styles.get(id);
    (state.export ? on : off).push(ref);
    if (state.locked) locked.push(ref);
    print.push(ref);
  }
  function order(list,parent=null) {
    const out = [];
    for (const node of list) if (node.parent === parent) {
      if (node.group) {
        const children = order(list,node.id);
        if (children.length) out.push([text(node.name),...children]);
      } else if (refs.has(node.id)) out.push(refs.get(node.id));
    }
    return out;
  }
  props.set(name('OCGs'),ctx.obj([...refs.values()]));
  for (const [key,value] of Object.entries({
    BaseState:'ON', ON:on, OFF:off, Locked:locked, Order:[...order(nodes),...order(natives)],
    AS:[{Event:'Print',Category:['Print'],OCGs:print},{Event:'Export',Category:['Export'],OCGs:print}]
  })) defaults.set(name(key),ctx.obj(value));
  return refs;
}

function placement(page) {
  const crop = page.getCropBox(), media = page.getMediaBox();
  const left = Math.max(crop.x,media.x), bottom = Math.max(crop.y,media.y);
  const right = Math.min(crop.x+crop.width,media.x+media.width);
  const top = Math.min(crop.y+crop.height,media.y+media.height);
  const angle = (page.getRotation().angle%360+360)%360;
  if (right<=left || top<=bottom || angle%90) throw Error('Unsupported PDF geometry');
  return {x:angle===90 || angle===180 ? right : left, y:angle>=180 ? top : bottom,
    width:angle%180 ? top-bottom : right-left, height:angle%180 ? right-left : top-bottom, rotate:degrees(angle)};
}

async function addMarkup(doc,page,ref,canvas) {
  const image = await doc.embedPng(await (await png(canvas)).arrayBuffer());
  const props = dictionary(doc.context,page.node.normalizedEntries().Resources,'Properties');
  const key = props.uniqueKey('Review');
  props.set(key,ref);
  page.pushOperators(PDFOperator.of('BDC',[name('OC'),key]));
  page.drawImage(image,placement(page));
  page.pushOperators(PDFOperator.of('EMC'));
}

async function printSheets(urls,signal) {
  const container = document.createElement('div');
  container.className = 'layer-print';
  try {
    for (const url of urls) {
      const image = new Image();
      image.src = url;
      container.append(image);
      await image.decode();
      signal.throwIfAborted();
    }
    document.body.append(container);
    window.print();
  } finally { container.remove(); }
}

export async function outputLayers(options) {
  const {mode,styles,natives,nodes,items,id,manifest,title,pdf,signal,message} = options;
  const printing = mode === 'print';
  const bySheet = items.flatMap(entry => entry.state ? [entry] : taskSheets(entry.item)
    .map(item => ({...entry, item, page:item.page, image:item.shape.image ? entry.image : null})));
  const changes = natives.filter(n => n.ref).map(n => {
    const state = styles.get(n.id);
    return [n.ref,{visible:state[mode],opacity:state.opacity,color:state.color}];
  });
  const styled = changes.some(([,s]) => s.visible && (s.color || s.opacity !== 1));
  const flat = printing || styled;
  if (!printing && !confirm(styled ?
    'Native color or opacity overrides will render the drawing background as an image. Markups stay in PDF layers. Continue?' :
    'Export a layered copy? Hidden original PDF layers can be turned on again. This is not redaction.')) return;
  const markup = rows(nodes).map(r => r.node).filter(n => !n.group && styles.get(n.id)[mode]).reverse();
  const urls = [];
  let doc, refs, pixels = 0, bytes = 0;
  const canvas = document.createElement('canvas');
  try {
    if (!printing) {
      if (flat) doc = await PDFDocument.create();
      else {
        if (manifest.bytes > 100*mib) throw Error('Layered PDF export supports originals up to 100 MiB. Use Print to save a visual copy.');
        message('Opening original for export…');
        const source = await fetch('/api/revisions/'+id+'/original',{signal});
        if (!source.ok) throw Error('Cannot read the original PDF');
        const buffer = await source.arrayBuffer();
        if (buffer.byteLength !== manifest.bytes) throw Error('Incomplete original PDF');
        doc = await PDFDocument.load(buffer,{updateMetadata:false});
        if (doc.getPageCount() !== manifest.pages.length) throw Error('Unexpected PDF sheet count');
      }
      refs = optionalContent(doc,nodes,flat ? [] : natives,styles);
    }
    for (const spec of manifest.pages) {
      signal.throwIfAborted();
      message('Preparing sheet '+spec.page+' of '+manifest.pages.length+'…');
      let page;
      if (flat) {
        await pdf.outputSheet(id,spec.page,canvas,changes,signal);
        if (!printing) {
          page = doc.addPage([spec.width,spec.height]);
          const blob = await png(canvas);
          bytes += blob.size;
          if (bytes > 100*mib) throw Error('Output exceeds the 100 MiB image budget');
          const image = await doc.embedPng(await blob.arrayBuffer());
          page.drawImage(image,{x:0,y:0,width:spec.width,height:spec.height});
          await doc.flush();
        }
      } else page = doc.getPage(spec.page-1);
      for (const node of markup) {
        const list = bySheet.filter(i => i.page === spec.page && i.layer === node.id);
        if (!list.length) continue;
        signal.throwIfAborted();
        const image = await overlay(list,spec,styles.get(node.id),options);
        try {
          if (printing) canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
          else {
            await addMarkup(doc,page,refs.get(node.id),image);
            await doc.flush();
          }
        } finally { image.width = image.height = 0; }
      }
      if (printing) {
        pixels += canvas.width*canvas.height;
        if (pixels > 96000000) throw Error('Print preview is too large. Export a layered PDF and print from your reader.');
        urls.push(URL.createObjectURL(await png(canvas)));
      }
    }
    signal.throwIfAborted();
    if (printing) return await printSheets(urls,signal);
    message('Writing PDF…');
    const result = await doc.save({updateFieldAppearances:false});
    signal.throwIfAborted();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([result],{type:'application/pdf'}));
    link.download = title+' - Layers.pdf';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href),60000);
  } finally {
    canvas.width = canvas.height = 0;
    for (const url of urls) URL.revokeObjectURL(url);
  }
}
