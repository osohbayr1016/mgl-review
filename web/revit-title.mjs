// Work in the PDF's printed orientation, before any temporary viewer rotation.
const clean = s => s.normalize('NFKC').replace(/[\u00ad\u200b-\u200f\ufeff]/g,'')
  .replace(/[‐‑‒–—−]/g,'-').replace(/\s+/g,' ').trim();

// Treat visually identical basement and block designators alike only in titles.
// Preserve the full floor range, discipline, block and all drawing-number letters.
export function titleKey(value) {
  if (!value) return '';
  return clean(value).toUpperCase()
    .replace(/(^|[ /])В(?=\s*\d)/gu,'$1B')
    .replace(/(^|[ /])([АВС])(?=\s*(?:БЛОК|BLOCK)(?:[ /]|$))/gu,(_,prefix,c)=>prefix+({'А':'A','В':'B','С':'C'})[c])
    .replace(/\s/g,'');
}

function textRuns(viewport,items) {
  const {width,height,transform:[a,b,c,d,e,f]}=viewport;
  const scale=Math.hypot(a,b), runs=[], lower=[];
  if (items.length>100000) return {runs,lower};
  for (const item of items) {
    if (!item.str || !item.width || item.str.length>320) continue;
    const [u,v,m,n,tx,ty]=item.transform;
    const x=a*tx+c*ty+e, y=b*tx+d*ty+f;
    if (x<0 || x>=width || y<0 || y>=height) continue;
    const top=y<=height*.2;
    if (!top && y<height*.7) continue;
    const dx=a*u+c*v, dy=b*u+d*v;
    if (dx<=0 || Math.abs(dy)>dx*.12) continue;
    const h=Math.hypot(a*m+c*n,b*m+d*n);
    const text=clean(item.str);
    if (!text || !(h>0)) continue;
    const run={text,x,y,h,right:x+item.width*scale,top};
    // A narrow sheet can put the left edge of the stamp across the centre.
    if (!top && lower.length<=2000) lower.push(run);
    if ((top || x>=width*.55) && runs.length<=2000) runs.push(run);
    if (runs.length>2000 && lower.length>2000) break;
  }
  // A partial set could hide a conflicting name or number.
  return {runs:runs.length<=2000?runs:[],lower:lower.length<=2000?lower:[]};
}

const performerField=new RegExp('^' + [...'гүйцэтгэсэн'].join('\\s*') + '(?:\\s*[:.]\\s*|\\s+)(.+)$','iu');

function performer(runs) {
  const starts=runs.filter(r=>/^г/iu.test(r.text));
  if (starts.length>80) return '';
  const names=new Set();
  for (const start of starts) {
    // Use the printed baseline, never the PDF stream order. The signature
    // column may be empty. Architect and checker occupy different rows.
    const row=runs.filter(r=>r.x>=start.x && Math.abs(r.y-start.y)<=start.h*.35 &&
      r.h>=start.h*.65 && r.h<=start.h*1.5).sort((a,b)=>a.x-b.x);
    let text='',right=start.x;
    for (const run of row) {
      const gap=(run.x-right)/start.h;
      if (gap>12 || gap<-.4) break;
      if (gap>1.25 && text && !/^гүйцэтгэсэн[:.]?$/iu.test(text.replace(/\s/g,''))) break;
      text+=(gap>.16?' ':'')+run.text;
      right=run.right;
      if (text.length>140) break;
    }
    const field=performerField.exec(text);
    if (field && field[1].length<=100 && /^[\p{L}\p{M} .'-]+$/u.test(field[1])) names.add(field[1]);
  }
  return names.size===1 ? [...names][0] : '';
}

function headings(runs,width,height) {
  // Cluster by baseline and size before joining split PDF text runs. Grid
  // letters, scale labels, and smaller schedule headings shouldn't win.
  const lines=[];
  for (const run of runs.filter(r=>r.top).sort((a,b)=>b.h-a.h)) {
    const row=lines.find(([r])=>Math.abs(r.y-run.y)<r.h*.3 && run.h>=r.h*.78);
    if (row) row.push(run);
    else lines.push([run]);
    if (lines.length>160) return [];
  }
  const phrases=[];
  for (const line of lines) {
    let word;
    for (const run of line.sort((a,b)=>a.x-b.x)) {
      const gap=word ? run.x-word.right : Infinity;
      if (gap>run.h*1.6 || gap<-.35*run.h) {
        word={...run};
        phrases.push(word);
      } else {
        word.text+=(gap>run.h*.14?' ':'')+run.text;
        word.right=run.right;
      }
    }
  }
  const candidates=phrases.filter(r=>r.x<=width*.4 && r.h>=Math.min(width,height)*.008 &&
    r.text.length<=180 && (r.text.match(/\p{L}/gu)?.length??0)>=5);
  const largest=Math.max(0,...candidates.map(r=>r.h));
  return [...new Set(candidates.filter(r=>r.h>=largest*.9).map(r=>r.text))].slice(0,12);
}

function drawingNumber(runs) {
  // A nearby page index, project number or legend code isn't a drawing number.
  const fields=runs.filter(r=>!r.top);
  const numbers=new Set();
  const valid=s=>/^(?=.{1,48}$)(?=.*\d)[\p{L}\d.+/_-]+$/u.test(s);
  for (const label of fields) {
    const match=/^(?:зургийн\s*дугаар|drawing\s*(?:number|no\.?))\s*[:#]?\s*(.*)$/i.exec(label.text);
    if (!match) continue;
    if (match[1]) {
      if (valid(match[1])) numbers.add(match[1]);
      continue;
    }
    for (const r of fields) {
      const below=r.y-label.y,center=(r.x+r.right)/2;
      if (below>label.h*.3 && below<=label.h*3 && center>=label.x-label.h &&
          center<=label.right+label.h && valid(r.text)) numbers.add(r.text);
    }
  }
  return numbers.size===1 ? [...numbers][0] : '';
}

export function readRevitLabel(viewport,items) {
  const {runs,lower}=textRuns(viewport,items);
  const label={headings:headings(runs,viewport.width,viewport.height),number:drawingNumber(runs)};
  const name=performer(lower);
  if (name) label.performer=name;
  return label;
}
