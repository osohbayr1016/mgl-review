"""Vector markup export. Original PDF is never rewritten in place."""
import io
import json
from functools import lru_cache
import math
import textwrap
from collections import defaultdict
from pathlib import Path
from pypdf import PdfReader, PdfWriter
from pypdf.annotations import Text, Link
from reportlab.pdfgen import canvas

MAX_EXPORT_BYTES = 100 * 1024**2  # pypdf is not a bounded-memory large-file writer.
COLORS={'approved':(.08,.55,.23),'pending_approval':(.14,.35,.85)}

@lru_cache(maxsize=1)
def _emoji_positions():
    path=Path(__file__).resolve().parents[1]/'web'/'emoji.json'
    return {row[0]:i for i,row in enumerate(json.loads(path.read_text(encoding='utf8')))}

@lru_cache(maxsize=64)
def _emoji_art(index):
    from PIL import Image
    from reportlab.lib.utils import ImageReader
    path=Path(__file__).resolve().parents[1]/'web'/f'reaction-emoji-{index//256}.webp'
    with Image.open(path) as sheet:
        size=sheet.width//16
        x,y=index%16*size,index//16%16*size
        return ImageReader(sheet.crop((x,y,x+size,y+size)).convert('RGBA'))

def layout(page):
    box=page.cropbox; l,b,r,t=map(float,(box.left,box.bottom,box.right,box.top))
    w,h=r-l,t-b; rotation=page.rotation%360
    if w<=0 or h<=0 or rotation not in (0,90,180,270):raise ValueError('Unsupported PDF page geometry')
    return {0:(w,h,(1,0,0,1,l,b)),90:(h,w,(0,1,-1,0,r,b)),180:(w,h,(-1,0,0,-1,r,t)),270:(h,w,(0,-1,1,0,l,t))}[rotation]

def _text(c,x,y,value,size=12,center=False):
    # Always retain full Unicode in the accompanying PDF note.
    font='Helvetica'
    if not value.isascii():
        from reportlab.pdfbase import pdfmetrics
        from reportlab.pdfbase.ttfonts import TTFont
        for path in ('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf','C:/Windows/Fonts/arial.ttf'):
            if Path(path).is_file():
                font='ReviewSans'
                if font not in pdfmetrics.getRegisteredFontNames():
                    pdfmetrics.registerFont(TTFont(font,path))
                break
        else:return
    c.setFont(font,max(1,size))
    (c.drawCentredString if center else c.drawString)(x,y,value)


def _arc(c,points):
    (x,y),(u,v),(a,b)=points
    dx,dy=u-x,v-y
    ex,ey=a-x,b-y
    det=2*(dx*ey-dy*ex)
    if abs(det)<1e-6:
        c.line(x,y,u,v);c.line(u,v,a,b)
        return
    cx=x+((dx*dx+dy*dy)*ey-(ex*ex+ey*ey)*dy)/det
    cy=y+((ex*ex+ey*ey)*dx-(dx*dx+dy*dy)*ex)/det
    radius=math.hypot(x-cx,y-cy)
    start=math.degrees(math.atan2(y-cy,x-cx))
    end=math.degrees(math.atan2(b-cy,a-cx))
    extent=(end-start)%360
    c.arc(cx-radius,cy-radius,cx+radius,cy+radius,start,extent if det>0 else extent-360)


def draw(c,item,w,h):
    c.saveState()
    shape=item['shape']
    points=[(p['x']*w,(1-p['y'])*h) for p in shape['points']]
    xs,ys=zip(*points)
    cx,cy=(min(xs)+max(xs))/2,(min(ys)+max(ys))/2
    c.translate(cx,cy);c.rotate(-shape.get('angle',0));c.scale(-1 if shape.get('flip') else 1,1);c.translate(-cx,-cy)
    _paint(c,item,w,h,points)
    anchor=c.absolutePosition(*points[0])
    rect=[c.absolutePosition(x,y) for x in (min(xs),max(xs)) for y in (min(ys),max(ys))]
    c.restoreState()
    return anchor,rect


def _paint(c,item,w,h,points):
    shape=item['shape'];kind=shape['kind'];x,y=points[0];a,b=points[-1]
    label=' '.join((shape.get('label') or item.get('instruction') or '').split())[:256]
    left,bottom=min(x,a),min(y,b);width,height=abs(a-x),abs(b-y)
    color=COLORS.get(item['status'],(.82,.10,.12));c.setStrokeColorRGB(*color);c.setFillColorRGB(*color);c.setLineWidth(2)
    c.setLineJoin(1);c.setLineCap(1)
    if kind=='pin':
        index=_emoji_positions().get(shape['label']) if shape.get('label') else None
        if index is None:c.circle(x,y,5,fill=1,stroke=0)
        else:
            c.drawImage(_emoji_art(index),x-16,y-16,32,32,mask='auto')
    elif kind=='text':_text(c,x,y,label,14)
    elif kind in ('callout','sticky','cloudCallout'):
        if kind=='cloudCallout':
            _paint(c,{**item,'shape':{'kind':'cloud'}},w,h,points[:2])
            x,y=points[1]
        lines=textwrap.wrap(label,19)[:4] or ['Note']
        size=min(13,w/22,h/12);bw=size*14;bh=(len(lines)+.8)*size*1.3
        bx=max(0,min(w-bw,a));by=max(0,min(h-bh,b-bh))
        if kind!='sticky':c.line(x,y,bx,by+bh/2)
        c.saveState();c.setFillColorRGB(1,1,.65 if kind=='sticky' else 1)
        c.rect(bx,by,bw,bh,fill=1);c.restoreState()
        for n,line in enumerate(lines):_text(c,bx+size/2,by+bh-(n+1.2)*1.3*size,line,size)
    elif kind in ('line','centerline','section','arrow','leader','dimension'):
        if kind=='centerline':c.setDash([18,5,3,5])
        if kind=='section':c.setDash([20,4,4,4])
        knee=a+math.copysign(min(24,abs(x-a)/2),x-a)
        if kind=='leader':
            c.line(x,y,knee,b);c.line(knee,b,a,b);_text(c,a,b+5,label[:32])
        else:c.line(x,y,a,b)
        c.setDash()
        if kind=='section':
            for sx,sy in points:
                c.circle(sx,sy,12);_text(c,sx,sy-4,label[:3] or 'A',10,True)
        if kind=='dimension':
            dx,dy=a-x,y-b
            value=f'{math.hypot(dx,dy):.1f} PDF pt (uncalibrated)'
            if shape.get('scale'):
                if shape.get('flip'):dx=-dx
                angle=math.radians(shape.get('angle',0))
                cosine,sine=math.cos(angle),math.sin(angle)
                distance=math.hypot((dx*cosine-dy*sine)*shape['scale'],
                                    (dx*sine+dy*cosine)*shape.get('scaleY',shape['scale']))
                unit=shape.get('unit','mm')
                divisor={'mm':1,'cm':10,'m':1000,'in':25.4,'ft':304.8}[unit]
                precision=shape.get('precision',1)
                value=f'{distance/divisor:.{precision}f} {unit}'
            _text(c,(x+a)/2,(y+b)/2+8,value,12,True)
        for end in ([0,1] if kind=='dimension' else [0] if kind=='leader' else [1] if kind=='arrow' else []):
            sx,sy=points[end];ox,oy=points[1-end]
            angle=math.atan2(sy-oy,sx-(knee if kind=='leader' else ox))
            for d in (-.5,.5):c.line(sx,sy,sx-9*math.cos(angle+d),sy-9*math.sin(angle+d))
    elif kind=='triangle':
        c.lines([(left,bottom,left+width,bottom),(left,bottom,left+width/2,bottom+height),
                 (left+width,bottom,left+width/2,bottom+height)])
        _text(c,left+width/2,bottom+height*.28,label[:5],min(18,height*.28,width*.2),True)
    elif kind=='bookmark':
        c.rect(x,y-24,16,24,fill=1);_text(c,x+21,y-13,label[:36])
    elif kind in ('stamp','textbox','hyperlink','region','image'):
        c.rect(left,bottom,width,height)
        if kind=='image' and item.get('image_path'):
            c.drawImage(item['image_path'],left,bottom,width,height,preserveAspectRatio=True)
        elif kind=='textbox':
            size=min(14,height*.65,width/4)
            if size>0:
                for n,line in enumerate(textwrap.wrap(label,max(2,int(width/size/0.7)-1))[:max(1,int(height/size/1.3))]):
                    _text(c,left+size*.35,bottom+height-(n*1.25+1)*size,line,size)
        elif kind=='stamp':
            value=label[:42].upper()
            _text(c,left+width/2,bottom+height*.35,value,min(height*.52,width/(len(value)*.8+1)),True)
        elif kind in ('region','hyperlink'):
            _text(c,left+3,bottom+height-12,'Link' if kind=='hyperlink' else 'Sheet '+str(shape['sheet']))
    elif kind in ('underline','strike','squiggly'):
        axis=bottom+height/2 if kind=='strike' else bottom
        c.setLineWidth(1.5)
        if kind=='squiggly':
            count=min(1000,max(1,round(width/4)));step=width/count
            path=c.beginPath();path.moveTo(left,axis)
            for j in range(count):
                px=left+j*step;py=axis+(-1)**j*2
                path.curveTo(px+step/3,py,px+step*2/3,py,px+step,axis)
            c.drawPath(path)
        else:c.line(x,axis,a,axis)
    elif kind=='arc':_arc(c,points)
    elif kind=='bezier':c.bezier(*(v for p in points for v in p))
    elif kind=='spline':
        path=c.beginPath();path.moveTo(x,y)
        for i,(u,v) in enumerate(points[:-1]):
            px,py=points[max(0,i-1)];qx,qy=points[i+1];rx,ry=points[min(len(points)-1,i+2)]
            path.curveTo(u+(qx-px)/6,v+(qy-py)/6,qx-(rx-u)/6,qy-(ry-v)/6,qx,qy)
        c.drawPath(path)
    elif kind=='polygon':
        path=c.beginPath();offset=0
        for count in shape.get('rings',[len(points)]):
            path.moveTo(*points[offset])
            for p in points[offset+1:offset+abs(count)]:path.lineTo(*p)
            path.close();offset+=abs(count)
        c.setFillAlpha(.06);c.drawPath(path,fill=1,fillMode=0);c.setFillAlpha(1)
    elif kind=='brush':
        for i,p in enumerate(points[1:]):
            c.setLineWidth(1+5*(shape['pressure'][i]+shape['pressure'][i+1]))
            c.line(*points[i],*p)
    elif kind in ('rect','highlight','cloud','ellipse'):
        left,bottom=min(x,a),min(y,b);width,height=abs(a-x),abs(b-y)
        if kind=='ellipse':c.ellipse(left,bottom,left+width,bottom+height)
        elif kind=='highlight':
            c.saveState();c.setFillColorRGB(1,.85,0);c.setFillAlpha(.25);c.rect(left,bottom,width,height,stroke=0,fill=1);c.restoreState()
        elif kind=='cloud':
            # Scalloped outline; capped to avoid pathological output on very large pages.
            path=c.beginPath();path.moveTo(left,bottom)
            for sx,sy,ex,ey,nx,ny in [(left,bottom,left+width,bottom,0,-1),(left+width,bottom,left+width,bottom+height,1,0),(left+width,bottom+height,left,bottom+height,0,1),(left,bottom+height,left,bottom,-1,0)]:
                n=max(1,min(300,math.ceil(math.hypot(ex-sx,ey-sy)/12)))
                for j in range(n):
                    p=j/n;q=(j+1)/n;dx=(ex-sx)/n;dy=(ey-sy)/n;bulge=min(5,math.hypot(dx,dy)/2)
                    path.curveTo(sx+(ex-sx)*p+dx/3+nx*bulge,sy+(ey-sy)*p+dy/3+ny*bulge,sx+(ex-sx)*q-dx/3+nx*bulge,sy+(ey-sy)*q-dy/3+ny*bulge,sx+(ex-sx)*q,sy+(ey-sy)*q)
            path.close();c.drawPath(path)
        else:c.rect(left,bottom,width,height)
    elif kind in ('pen','pencil','marker','polyline','symbol'):
        if kind=='pencil':c.setLineWidth(1)
        if kind=='marker':c.setLineWidth(13);c.setStrokeAlpha(.36)
        path=c.beginPath();path.moveTo(x,y)
        for px,py in points[1:]:path.lineTo(px,py)
        c.drawPath(path)
    # Match the viewer for assignments and retain short IDs for standalone notes.
    c.setFont('Helvetica-Bold',8);c.drawString(max(0,min(w-40,x+6)),max(1,min(h-9,y+6)),reference(item))

def reference(item):
    return f"{item['correction_number']:02d}" if item.get('correction_number') else item['id'][:8]

def export_pdf(source,target,issues):
    if Path(source).stat().st_size>MAX_EXPORT_BYTES:raise ValueError('Vector export currently limited to 100 MiB; download original for larger files')
    groups=defaultdict(list)
    for i in issues:
        groups[i['page']].append(i)
        for shape in i['shape'].get('additional', []):
            page=shape.get('page',i['page'])
            groups[page].append({**i,'page':page,'shape':shape})
    reader=PdfReader(source)
    if reader.is_encrypted:raise ValueError('Encrypted export unsupported')
    writer=PdfWriter(clone_from=reader)
    if any(not 1<=n<=len(writer.pages) for n in groups):raise ValueError('Markup page missing')
    for n,items in groups.items():
        p=writer.pages[n-1];w,h,ctm=layout(p);buf=io.BytesIO();c=canvas.Canvas(buf,pagesize=(w,h));notes=[]
        for i in items:
            (x,y),corners=draw(c,i,w,h);a,b,d,e,tx,ty=ctm;px=a*x+d*y+tx;py=b*x+e*y+ty
            shape=i['shape'];label=shape.get('label') or ''
            note=f"{reference(i)} | {i['status']} | {i.get('author') or i.get('assignee','')}\n{i['instruction']}"
            contents='\n'.join(filter(None,(note,label,shape.get('note'))))
            notes.append(Text(rect=(px,py,px+10,py+10),text=contents,flags=0))
            if shape['kind']=='bookmark':writer.add_outline_item(label or i['instruction'][:100],n-1)
            if shape['kind'] in ('hyperlink','region'):
                xs,ys=zip(*[(a*u+d*v+tx,b*u+e*v+ty) for u,v in corners])
                rect=(min(xs),min(ys),max(xs),max(ys))
                if shape['kind']=='region':notes.append(Link(rect=rect,target_page_index=shape['sheet']-1))
                elif shape['url'].lower().startswith(('https://','http://')):notes.append(Link(rect=rect,url=shape['url']))
        c.showPage();c.save();buf.seek(0);p.merge_transformed_page(PdfReader(buf).pages[0],ctm,over=True)
        for note in notes:writer.add_annotation(page_number=n-1,annotation=note)
    with open(target,'wb') as out:writer.write(out)
