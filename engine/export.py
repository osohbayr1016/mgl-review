"""Vector markup export. Original PDF is never rewritten in place."""
import io
from collections import defaultdict
from pathlib import Path
from pypdf import PdfReader, PdfWriter
from pypdf.annotations import Text
from reportlab.pdfgen import canvas

MAX_EXPORT_BYTES = 100 * 1024**2  # pypdf is not a bounded-memory large-file writer.
COLORS={'approved':(.08,.55,.23),'pending_approval':(.14,.35,.85)}

def layout(page):
    box=page.cropbox; l,b,r,t=map(float,(box.left,box.bottom,box.right,box.top))
    w,h=r-l,t-b; rotation=page.rotation%360
    if w<=0 or h<=0 or rotation not in (0,90,180,270):raise ValueError('Unsupported PDF page geometry')
    return {0:(w,h,(1,0,0,1,l,b)),90:(h,w,(0,1,-1,0,r,b)),180:(w,h,(-1,0,0,-1,r,t)),270:(h,w,(0,-1,1,0,l,t))}[rotation]

def draw(c,item,w,h):
    points=[(p['x']*w,(1-p['y'])*h) for p in item['shape']['points']]; kind=item['shape']['kind'];x,y=points[0];a,b=points[-1]
    color=COLORS.get(item['status'],(.82,.10,.12));c.setStrokeColorRGB(*color);c.setFillColorRGB(*color);c.setLineWidth(2)
    if kind in ('pin','text'):c.circle(x,y,5,fill=1,stroke=0)
    elif kind=='arrow':
        import math
        c.line(x,y,a,b);angle=math.atan2(b-y,a-x)
        for d in (-.5,.5):c.line(a,b,a-9*math.cos(angle+d),b-9*math.sin(angle+d))
    elif kind in ('rect','highlight','cloud','ellipse'):
        left,bottom=min(x,a),min(y,b);width,height=abs(a-x),abs(b-y)
        if kind=='ellipse':c.ellipse(left,bottom,left+width,bottom+height)
        elif kind=='highlight':
            c.saveState();c.setFillColorRGB(1,.85,0);c.setFillAlpha(.25);c.rect(left,bottom,width,height,stroke=0,fill=1);c.restoreState()
        elif kind=='cloud':
            # Scalloped outline; capped to avoid pathological output on very large pages.
            import math
            path=c.beginPath();path.moveTo(left,bottom)
            for sx,sy,ex,ey,nx,ny in [(left,bottom,left+width,bottom,0,-1),(left+width,bottom,left+width,bottom+height,1,0),(left+width,bottom+height,left,bottom+height,0,1),(left,bottom+height,left,bottom,-1,0)]:
                n=max(1,min(300,math.ceil(math.hypot(ex-sx,ey-sy)/12)))
                for j in range(n):
                    p=j/n;q=(j+1)/n;dx=(ex-sx)/n;dy=(ey-sy)/n;bulge=min(5,math.hypot(dx,dy)/2)
                    path.curveTo(sx+(ex-sx)*p+dx/3+nx*bulge,sy+(ey-sy)*p+dy/3+ny*bulge,sx+(ex-sx)*q-dx/3+nx*bulge,sy+(ey-sy)*q-dy/3+ny*bulge,sx+(ex-sx)*q,sy+(ey-sy)*q)
            path.close();c.drawPath(path)
        else:c.rect(left,bottom,width,height)
    elif kind=='pen':
        path=c.beginPath();path.moveTo(x,y)
        for px,py in points[1:]:path.lineTo(px,py)
        c.drawPath(path)
    # Short ID matches the Unicode note; avoid silently mangling Mongolian with Helvetica.
    c.setFont('Helvetica-Bold',8);c.drawString(max(0,min(w-40,x+6)),max(1,min(h-9,y+6)),item['id'][:8])
    return x,y

def export_pdf(source,target,issues):
    if Path(source).stat().st_size>MAX_EXPORT_BYTES:raise ValueError('Vector export currently limited to 100 MiB; download original for larger files')
    groups=defaultdict(list)
    for i in issues:groups[i['page']].append(i)
    reader=PdfReader(source)
    if reader.is_encrypted:raise ValueError('Encrypted export unsupported')
    writer=PdfWriter(clone_from=reader)
    if any(not 1<=n<=len(writer.pages) for n in groups):raise ValueError('Markup page missing')
    for n,items in groups.items():
        p=writer.pages[n-1];w,h,ctm=layout(p);buf=io.BytesIO();c=canvas.Canvas(buf,pagesize=(w,h));notes=[]
        for i in items:
            x,y=draw(c,i,w,h);a,b,d,e,tx,ty=ctm;px=a*x+d*y+tx;py=b*x+e*y+ty
            notes.append(Text(rect=(px,py,px+10,py+10),text=f"{i['id'][:8]} | {i['status']} | {i['assignee']}\n{i['instruction']}",flags=0))
        c.showPage();c.save();buf.seek(0);p.merge_transformed_page(PdfReader(buf).pages[0],ctm,over=True)
        for note in notes:writer.add_annotation(page_number=n-1,annotation=note)
    with open(target,'wb') as out:writer.write(out)
