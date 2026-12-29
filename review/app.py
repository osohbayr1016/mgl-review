"""Loopback-only pilot server. Not a production ERP authentication adapter."""
import json, os, secrets, shutil, re, tempfile
from pathlib import Path
from fastapi import FastAPI, Request, HTTPException, Depends, WebSocket
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response
from typing import Literal
from urllib.parse import urlencode, urlsplit
from .erp import ERPBridge, Sessions, Identity, BridgeError
from .live import LiveHub, changes
from pydantic import BaseModel, Field

from starlette.concurrency import run_in_threadpool
from .resources import Renderer, StorageBudget, UserStorageBudget, LoginLimit, Busy, RenderFailure, CapacityExceeded, BoundedJSON
import logging, time
from contextlib import asynccontextmanager
from starlette.background import BackgroundTask
from starlette.middleware.trustedhost import TrustedHostMiddleware
from .service import ReviewService, uid, now
from .drawing_qa import DrawingQA, compare_reports, csv_report, pdf_markups
from .workflow import Conflict
from . import sheet_reviews
from .markup import image_bytes

LOG=logging.getLogger("mgl_review")
WEB=Path(__file__).resolve().parents[1]/'web'
EMOJI=frozenset(row[0] for row in json.loads((WEB/'emoji.json').read_text(encoding='utf-8')))

class SharedMarkup(BaseModel):
    model_config = {'extra': 'forbid'}
    instruction: str = Field(default='',max_length=4000)
    shape: dict

class NewSharedMarkup(SharedMarkup):
    revision: str
    page: int = Field(strict=True,ge=1)
    image: str | None = Field(default=None,max_length=87384)

class EditSharedMarkup(SharedMarkup):
    version: int = Field(strict=True,ge=0)

class Assignment(BaseModel):
    image: str | None = Field(default=None,max_length=87384)
    revision: str
    page: int = Field(strict=True,ge=1)
    assignee: str
    instruction: str = Field(min_length=1,max_length=4000)
    shape: dict
    priority: str = 'normal'
    due: str | None = None

class EditMarkup(BaseModel):
    version: int = Field(strict=True,ge=0)
    instruction: str = Field(min_length=1,max_length=4000)
    shape: dict
    priority: str = 'normal'
    due: str | None = None

class ExpectedVersion(BaseModel):
    version: int = Field(strict=True,ge=0)

class RemoveTaskMark(ExpectedVersion):
    index: int = Field(strict=True,ge=0)

class SheetReview(ExpectedVersion):
    page: int = Field(strict=True, ge=1)
    status: str
    note: str = Field(default='', max_length=1000)

class Reaction(ExpectedVersion):
    target: str = Field(max_length=32)
    emoji: str = Field(max_length=32)

class RevitLink(ExpectedVersion):
    target: dict[str,str] | None

class Transition(BaseModel):
    version: int = Field(strict=True,ge=0)
    target: str
    evidence: str | None = None
    reason: str | None = Field(default=None,max_length=4000)
    attachment: str | None = None
    note: str | None = Field(default=None,max_length=4000)

class Mention(BaseModel):
    id: str = Field(min_length=1, max_length=256)
    start: int = Field(strict=True, ge=0, lt=4000)

class Comment(BaseModel):
    mentions: list[Mention] = Field(default_factory=list, max_length=20)
    text: str = Field(min_length=1,max_length=4000)

class EditComment(Comment,ExpectedVersion):
    text: str = Field(max_length=4000)

class ScreenshotReply(Comment):
    text: str = Field(default='', max_length=4000)
    screenshot: str = Field(min_length=1, max_length=699052)

class QADecision(BaseModel):
    version: int = Field(strict=True, ge=0)
    status: Literal['accepted', 'rejected']
    comment: str = Field(default='', max_length=1000)

def create_app(root,accounts,bridge=None,erp_launch=None,public_origin=None,*,storage_limit=20*1024**3,user_storage_limit=5*1024**3,renderer=None,local_hosts_only=False):
    root=Path(root).resolve();root.mkdir(parents=True,exist_ok=True,mode=0o700);dbpath=root/'review.sqlite'
    initial=ReviewService(dbpath);initial.close()
    if bridge is None and (not accounts or any(not isinstance(a.get('token'),str) or not 16<=len(a['token'])<=512 or a.get('role') not in ('reviewer','employee') for a in accounts.values()) or len({a['token'] for a in accounts.values()})!=len(accounts)):raise ValueError('Configure unique strong local account tokens and roles')
    if bridge and (accounts or not erp_launch or not public_origin or any(urlsplit(u).scheme!='https' or not urlsplit(u).netloc for u in (erp_launch,public_origin))):raise ValueError('ERP mode requires HTTPS launch/origin and no local accounts')
    sessions=Sessions(dbpath);hub=LiveHub();renderer=renderer or Renderer();budget=StorageBudget(root,storage_limit);user_budget=UserStorageBudget(dbpath,user_storage_limit);login_limit=LoginLimit()
    drawing_qa = DrawingQA(renderer, budget)
    app_start=time.monotonic()
    @asynccontextmanager
    async def lifespan(app):
        try:yield
        finally:
            try:
                await run_in_threadpool(drawing_qa.close)
            finally:
                await run_in_threadpool(renderer.close)
    app=FastAPI(docs_url=None,redoc_url=None,openapi_url=None,lifespan=lifespan)
    if public_origin:app.add_middleware(TrustedHostMiddleware,allowed_hosts=[urlsplit(public_origin).hostname])
    elif local_hosts_only:app.add_middleware(TrustedHostMiddleware,allowed_hosts=['localhost','127.0.0.1'])
    app.add_middleware(BoundedJSON)
    @app.middleware('http')
    async def security(req,call_next):
        start=time.monotonic()
        origin=req.headers.get('origin')
        expected=public_origin.rstrip('/') if public_origin else f"{req.url.scheme}://{req.headers.get('host','')}"
        mutation=req.method not in ('GET','HEAD')
        if mutation and (req.headers.get('x-mgl-review')!='1' or (origin is not None and origin!=expected)):
            res=JSONResponse({'detail':'Missing request protection'},403)
        else:res=await call_next(req)
        res.headers['X-Content-Type-Options']='nosniff'
        res.headers['Cache-Control']='private, no-store'
        res.headers['Referrer-Policy']='no-referrer'
        res.headers['X-Frame-Options']='DENY'
        res.headers['Permissions-Policy']='camera=(), microphone=(), geolocation=()'
        if public_origin:res.headers['Strict-Transport-Security']='max-age=31536000'
        res.headers['Content-Security-Policy']="default-src 'self'; script-src 'self'; connect-src 'self' http://127.0.0.1:47821/mgl-review/ http://127.0.0.1:47824/mgl-review/ http://127.0.0.1:47827/mgl-review/; style-src 'self' 'unsafe-inline'; img-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
        if res.status_code>=500:LOG.warning('request_failed method=%s status=%s elapsed_ms=%d',req.method,res.status_code,(time.monotonic()-start)*1000)
        return res
    for typ,code in [(PermissionError,403),(KeyError,404),(ValueError,400),(Conflict,409),(BridgeError,503),(Busy,429),(RenderFailure,503),(CapacityExceeded,507)]:
        async def handler(req,exc,code=code):return JSONResponse({'detail':str(exc)[:500]},code,headers={'Retry-After':'2'} if code==429 else None)
        app.add_exception_handler(typ,handler)
    def resolve(req):
        token=req.cookies.get('review_session','');token=token if len(token)<=512 else ''
        if bridge:
            ref=sessions.get(token)
            if not ref:raise HTTPException(401,'Sign in required')
            return bridge.identity(ref)
        id=sessions.get(token);a=accounts.get(id) if id else None
        if a:return Identity(id,{'id':id,'name':a.get('name',id),'role':a['role']},{k:{'id':k,'name':v.get('name',k),'role':v['role']} for k,v in accounts.items()})
        raise HTTPException(401,'Sign in required')
    def actor(req:Request):return resolve(req)
    # Sync dependencies may be executed in different threads. Construct each store
    # inside the endpoint itself to avoid sharing SQLite handles across threads.
    def with_store(fn):
        with __import__('contextlib').closing(ReviewService(dbpath,initialize=False)) as s:return fn(s)
    @app.get('/')
    def home():return FileResponse(WEB/'workspace.html')
    @app.get('/projects/{document}')
    def project_page(document:str):
        if not re.fullmatch('[a-f0-9]{32}',document):raise HTTPException(404)
        return home()
    @app.get('/drawing-qa')
    def qa_page():return FileResponse(WEB/'drawing-qa.html')
    @app.get('/healthz')
    def health():
        try:with_store(lambda s:s.db.execute('SELECT 1').fetchone())
        except Exception:raise HTTPException(503,'Unavailable')
        return {'status':'ok'}
    @app.get('/api/ops')
    def ops(a=Depends(actor)):
        if a.profile['role']!='reviewer' or bridge:raise HTTPException(403,'Local reviewer required')
        return {'uptime_seconds':int(time.monotonic()-app_start),'renderer':renderer.snapshot(),'storage_bytes':budget.used(),'storage_limit_bytes':budget.limit,'user_storage_limit_bytes':user_budget.limit,'live_connections':sum(len(v) for v in hub.rooms.values())}
    @app.get('/api/auth/config')
    def config():return {'mode':'erp' if bridge else 'local'}
    @app.get('/api/auth/erp/start')
    def start_sso(issue:str="",document:str=""):
        if not bridge:raise HTTPException(404)
        state=secrets.token_urlsafe(32);url=erp_launch+('&' if '?' in erp_launch else '?')+urlencode({'state':state,'redirect_uri':public_origin.rstrip('/')+'/api/auth/erp/callback'})
        res=RedirectResponse(url,303)
        for key,value in (('state',state),('issue',issue),('document',document)):
            res.set_cookie('review_sso_'+key,value if key=='state' or re.fullmatch('[a-f0-9]{32}',value) else '',httponly=True,secure=True,samesite='lax',max_age=300)
        return res
    @app.get('/api/auth/erp/callback')
    def callback(req:Request,code:str,state:str):
        expected=req.cookies.get('review_sso_state','')
        if not bridge or not expected or len(code)>2048 or len(state)>128 or not secrets.compare_digest(expected.encode(),state.encode()):raise HTTPException(403,'Invalid SSO state')
        ref=bridge.redeem(code,state);bridge.identity(ref);token=sessions.issue(ref)
        document=req.cookies.get('review_sso_document','')
        issue=req.cookies.get('review_sso_issue','')
        path='/projects/'+document if re.fullmatch('[a-f0-9]{32}',document) else '/'
        res=RedirectResponse(path+('?issue='+issue if re.fullmatch('[a-f0-9]{32}',issue) else ''),303)
        for key in ('state','issue','document'):
            res.delete_cookie('review_sso_'+key,secure=True,httponly=True,samesite='lax')
        res.set_cookie('review_session',token,httponly=True,secure=True,samesite='strict',max_age=28800)
        return res
    @app.post('/api/login')
    def login(body:dict,req:Request):
        if bridge:raise HTTPException(404)
        client=req.client.host if req.client else 'unknown'
        id=body.get('id');a=accounts.get(id) if isinstance(id,str) else None;token=body.get('token','')
        verified=login_limit.authenticate(client,lambda: bool(a and isinstance(token,str) and len(token)<=512 and secrets.compare_digest(token.encode(),a['token'].encode())))
        if verified is None:raise HTTPException(429,'Too many login attempts',headers={'Retry-After':'60'})
        if not verified:raise HTTPException(401,'Invalid login')
        res=JSONResponse({'id':id,'role':a['role'],'name':a.get('name',id)});res.set_cookie('review_session',sessions.issue(id),httponly=True,samesite='strict',max_age=28800);return res
    @app.post('/api/logout')
    def logout(req:Request):
        sessions.revoke(req.cookies.get('review_session',''))
        res=JSONResponse({'ok':True});res.delete_cookie('review_session');return res
    @app.get('/api/me')
    def me(a=Depends(actor)):return {**a.profile,'projects':{k:sorted(v) for k,v in a.projects.items()} if a.projects is not None else None}
    @app.get('/api/employees')
    def employees(a=Depends(actor)):return list(a.directory.values())
    @app.get('/api/documents')
    def documents(a=Depends(actor)):return with_store(lambda s:s.documents(a))
    @app.delete('/api/documents/{doc}')
    def delete_document(doc,body:ExpectedVersion,a=Depends(actor)):
        if a.profile['role']!='reviewer':raise PermissionError('Reviewer required')
        return with_store(lambda s:s.delete_document(doc,a,body.version))
    @app.get('/api/bootstrap')
    def bootstrap(a=Depends(actor)):
        profile={**a.profile,'projects':{k:sorted(v) for k,v in a.projects.items()} if a.projects is not None else None}
        return {'me':profile,'employees':list(a.directory.values()),'documents':with_store(lambda s:s.documents(a))}
    @app.get('/api/revit/corrections')
    def revit_corrections(after:str='',a=Depends(actor)):
        return with_store(lambda s:s.revit_corrections(a,after))
    @app.get('/api/my-work')
    def my_work(history: bool=False,a=Depends(actor)):return with_store(lambda s:s.my_work(a,history=history))
    @app.get('/api/documents/{doc}/workspace')
    def workspace(doc,revision:str|None=None,a=Depends(actor)):
        return with_store(lambda s:s.workspace(doc,a,revision))
    @app.get('/api/documents/{doc}/issue-delta')
    def issue_delta(doc,req:Request,a=Depends(actor)):
        refs=req.query_params.getlist('id')
        if not 1<=len(refs)<=100 or any(not re.fullmatch('[a-f0-9]{32}',x) for x in refs):raise ValueError('Invalid issue ids')
        return with_store(lambda s:s.issue_delta(doc,a,refs))
    @app.get('/api/documents/{doc}/mentionable')
    def mentionable(doc,a=Depends(actor)):return with_store(lambda s:s.mentionable(doc,a))
    @app.get('/api/documents/{doc}/members')
    def members(doc,a=Depends(actor)):
        def read(s):
            s.require_member(doc,a)
            return [row[0] for row in s.db.execute('SELECT actor FROM members WHERE doc=?',(doc,))]
        return with_store(read)
    @app.get('/api/documents/{doc}/revisions')
    def revisions(doc,a=Depends(actor)):return with_store(lambda s:s.revisions(doc,a))
    @app.get('/api/documents/{doc}/issues')
    def issues(doc,a=Depends(actor)):return with_store(lambda s:s.issues(doc,a))
    @app.get('/api/reviewers')
    def reviewers(revision:str|None=None,a=Depends(actor)):
        return with_store(lambda s:sheet_reviews.reviewers(s,a,revision))
    @app.get('/api/revisions/{revision}/reviews')
    def sheet_history(revision,page:int|None=None,before:int=2**53-1,a=Depends(actor)):
        return with_store(lambda s:sheet_reviews.read(s,a,revision,page,before))
    @app.put('/api/revisions/{revision}/reviews')
    def review_sheet(revision,body:SheetReview,a=Depends(actor)):
        return with_store(lambda s:sheet_reviews.record(s,a,revision,body))
    @app.get('/api/revisions/{revision}/reactions')
    def reactions(revision,a=Depends(actor)):
        return with_store(lambda s:s.reactions(revision,a))
    @app.put('/api/revisions/{revision}/reactions')
    def react(revision,body:Reaction,a=Depends(actor)):
        if body.emoji not in EMOJI and not (body.version and body.emoji==''):raise ValueError('Choose one emoji')
        return with_store(lambda s:s.react(revision,a,body.target,body.emoji,body.version))
    @app.get('/api/issues/{issue}')
    def issue_view(issue,a=Depends(actor)):return with_store(lambda s:s.issue_view(issue,a))
    @app.put('/api/issues/{issue}/revit')
    def set_revit_target(issue,body:RevitLink,a=Depends(actor)):
        return with_store(lambda s:s.set_revit_target(issue,a,body.version,body.target))
    @app.post('/api/documents/{doc}/issues')
    def assign(doc,body:Assignment,a=Depends(actor)):
        body=body.model_dump()
        if a.directory.get(body.get('assignee'),{}).get('role')!='employee':raise ValueError('Employee required')
        def persist(image=None):
            return with_store(lambda s:s.assign(doc,body['revision'],body['page'],a,body['assignee'],body['instruction'],
                body['shape'],body.get('priority','normal'),body.get('due'),image=image))
        return persist_with_image(body['shape'],body['image'],a,persist)
    def persist_with_image(shape,encoded,a,persist):
        if shape.get('kind')!='image':return persist()
        return persist_jpeg(image_bytes(encoded),a,persist)
    def persist_jpeg(data,a,persist):
        ident=uid();folder=root/'attachments';folder.mkdir(exist_ok=True);path=folder/ident
        with user_budget.reserve(str(a),len(data)),budget.reserve(len(data)):
            with path.open('xb') as dest:
                dest.write(data)
            try:return persist((ident,path))
            except BaseException:path.unlink(missing_ok=True);raise
    @app.get('/api/documents/{doc}/markups')
    def markups(doc,req:Request,a=Depends(actor)):
        refs=req.query_params.getlist('id')
        if len(refs)>100 or any(not re.fullmatch('[a-f0-9]{32}',x) for x in refs):raise ValueError('Invalid markup ids')
        return with_store(lambda s:s.markups(doc,a,refs))
    @app.post('/api/documents/{doc}/markups')
    def publish_markup(doc,body:NewSharedMarkup,a=Depends(actor)):
        def persist(image=None):
            return with_store(lambda s:s.create_markup(doc,a,body,image))
        return persist_with_image(body.shape,body.image,a,persist)
    @app.patch('/api/markups/{id}')
    def change_markup(id,body:EditSharedMarkup,a=Depends(actor)):
        return with_store(lambda s:s.change_markup(id,a,body.version,body))
    @app.delete('/api/markups/{id}')
    def remove_markup(id,body:ExpectedVersion,a=Depends(actor)):
        return with_store(lambda s:s.change_markup(id,a,body.version))
    @app.get('/api/markups/{id}/image')
    def markup_image(id,a=Depends(actor)):
        def lookup(s):
            shape=json.loads(s.markup_row(id,a)['shape'])
            if shape['kind']!='image':raise KeyError(id)
            row=s.db.execute('SELECT path FROM attachments WHERE id=? AND issue=?',(shape['image'],id)).fetchone()
            if not row:raise KeyError(id)
            return row[0]
        return FileResponse(with_store(lookup),media_type='image/jpeg',headers={'Cache-Control':'private, no-store'})
    @app.patch('/api/issues/{issue}/markup')
    def edit_markup(issue,body:EditMarkup,a=Depends(actor)):
        return with_store(lambda s:s.edit(issue,a,body.version,body.instruction,body.shape,body.priority,body.due))
    @app.delete('/api/issues/{issue}/markup')
    def delete_markup(issue,body:ExpectedVersion,a=Depends(actor)):
        return with_store(lambda s:s.delete_markup(issue,a,body.version))
    @app.delete('/api/issues/{issue}/task-mark')
    def remove_task_mark(issue,body:RemoveTaskMark,a=Depends(actor)):
        return with_store(lambda s:s.edit(issue,a,body.version,remove_index=body.index))
    @app.post('/api/issues/{issue}/transition')
    def transition(issue,body:Transition,a=Depends(actor)):
        if body.target in ('approved','revision_requested') and a.profile['role']!='reviewer':raise PermissionError('Reviewer required')
        if body.target in ('in_progress','pending_approval') and a.profile['role']!='employee':raise PermissionError('Employee required')
        return with_store(lambda s:s.advance(issue,a,body.version,body.target,body.evidence,body.reason,body.attachment,body.note))
    @app.post('/api/issues/{issue}/comments')
    def comment(issue,body:Comment,a=Depends(actor)):return with_store(lambda s:s.comment(issue,a,body.text,body.mentions))
    @app.patch('/api/issues/{issue}/comments/{id}')
    def edit_comment(issue,id,body:EditComment,a=Depends(actor)):
        return with_store(lambda s:s.change_comment(issue,id,a,body.version,body.text,body.mentions))
    @app.delete('/api/issues/{issue}/comments/{id}')
    def delete_comment(issue,id,body:ExpectedVersion,a=Depends(actor)):
        return with_store(lambda s:s.change_comment(issue,id,a,body.version,remove=True))
    @app.post('/api/issues/{issue}/screenshots')
    def screenshot_reply(issue,body:ScreenshotReply,a=Depends(actor)):
        with_store(lambda s:s.issue_view(issue,a))
        data=image_bytes(body.screenshot,max_bytes=512*1024,max_edge=1600)
        def persist(image):
            return with_store(lambda s:s.comment(issue,a,body.text,body.mentions,image=image))
        return persist_jpeg(data,a,persist)
    @app.get('/api/notifications')
    def notifications(details:bool=False,a=Depends(actor)):return with_store(lambda s:s.notifications(a,details=details))
    @app.post('/api/notifications/{key}/read')
    def read_notification(key,a=Depends(actor)):return with_store(lambda s:s.read_notification(a,key)) or {'ok':True}
    async def save_stream(req,path,maximum):
        declared=req.headers.get('content-length')
        if declared is not None:
            if not declared.isdecimal():raise HTTPException(400,'Invalid content length')
            if int(declared)>maximum:raise HTTPException(413,'File too large')
            maximum=int(declared)
        size=0
        with path.open('xb') as f:
            async for chunk in req.stream():
                size+=len(chunk)
                if size>maximum:raise HTTPException(413,'File too large')
                if chunk: await run_in_threadpool(f.write,chunk)
        if not size:raise ValueError('Empty file')
        if declared is not None and size!=int(declared):raise ValueError('Incomplete upload')
    def upload_size(req,maximum):
        value=req.headers.get('content-length')
        if value is None:return maximum
        if not value.isdecimal():raise HTTPException(400,'Invalid content length')
        size=int(value)
        if size>maximum:raise HTTPException(413,'File too large')
        return size
    @app.post('/api/upload')
    async def upload(req:Request,a=Depends(actor)):
        doc=req.query_params.get('doc');new=doc is None;doc=doc or uid();rev=uid();title=req.query_params.get('title','').strip();members=req.query_params.getlist('member');project=req.query_params.get('project')
        if new:
            if a.profile['role']!='reviewer':raise PermissionError('Reviewer required')
            if not title or len(title)>240 or any(a.directory.get(m,{}).get('role')!='employee' for m in members):raise ValueError('Invalid title or members')
            if a.projects is not None and (project not in a.projects or any(m not in a.projects[project] for m in members)):raise PermissionError('ERP project access denied')
            if a.projects is None:project=None
        else:with_store(lambda s:s.require_member(doc,a))
        folder=root/'revisions'/rev;pdf=folder/'original.pdf'
        # Reserve original + bounded preparation overhead before accepting bytes.
        size=upload_size(req,2*1024**3)
        with user_budget.reserve(str(a),size), budget.reserve(size+320*1024**2):
            folder.mkdir(parents=True)
            try:
                await save_stream(req,pdf,2*1024**3)
                with pdf.open('rb') as f:
                    if b'%PDF-' not in f.read(1024):raise ValueError('Expected PDF')
                count=await run_in_threadpool(renderer.run,'prepare',pdf,folder/'tiles')
                def publish(s):
                    if new:s.publish_document(doc,title,a,members,rev,pdf,folder/'tiles'/'manifest.json',project)
                    else:s.add_revision(doc,rev,a,pdf,folder/'tiles'/'manifest.json')
                await run_in_threadpool(with_store,publish)
            except BaseException:
                shutil.rmtree(folder,ignore_errors=True);raise
        return {'document':doc,'revision':rev,'pages':count}
    @app.get('/api/revisions/{rev}/manifest')
    def manifest(rev,a=Depends(actor)):
        r=with_store(lambda s:s.revision(rev,a));return FileResponse(r['manifest'],media_type='application/json')
    @app.get('/api/revisions/{rev}/pick/{page}')
    def pick(rev,page:int,x:float,y:float,tolerance:float,a=Depends(actor)):
        r=with_store(lambda s:s.revision(rev,a))
        if page<1 or not (0<=x<=1 and 0<=y<=1 and 0<tolerance<=24):
            raise ValueError('Invalid sheet position')
        return renderer.run('pick',r['original'],r['manifest'],page,x,y,tolerance)
    @app.get('/api/revisions/{rev}/search')
    def search(rev,q:str,a=Depends(actor)):
        if not 1<=len(q.strip())<=200:raise ValueError('Search term must be 1–200 characters')
        r=with_store(lambda s:s.revision(rev,a));path=Path(r['manifest']).parent/'text.json'
        if not path.exists():return {'matches':[], 'indexed':False}
        results=[];query=q.strip().casefold()
        for entry in json.loads(path.read_text()):
            text=entry['text'];offset=text.casefold().find(query)
            if offset>=0:results.append({'page':entry['page'],'snippet':text[max(0,offset-40):offset+len(query)+60]})
            if len(results)>=100:break
        return {'matches':results,'indexed':True}
    @app.get('/api/revisions/{rev}/preview/{page}/{size}.png')
    def preview(rev,page:int,size:int,a=Depends(actor)):
        r=with_store(lambda s:s.revision(rev,a))
        if page<1 or size not in (320,1200):raise HTTPException(404)
        path=Path(r['manifest']).parent/'previews'/f'{page}-{size}.png'
        if not path.is_file():
            with budget.reserve(8*1024**2):renderer.run('preview',r['original'],r['manifest'],page,size)
        return FileResponse(path,media_type='image/png')
    def export_file(revision, issues, filename):
        path=None
        with budget.reserve(256*1024**2):
            try:
                with tempfile.NamedTemporaryFile(dir=root,suffix='.pdf',delete=False) as f:path=Path(f.name)
                renderer.run('export',revision['original'],path,issues)
                return FileResponse(path,media_type='application/pdf',filename=filename,background=BackgroundTask(path.unlink,missing_ok=True))
            except BaseException:
                if path:path.unlink(missing_ok=True)
                raise
    @app.get('/api/revisions/{rev}/export')
    def export(rev,a=Depends(actor)):
        def lookup(s):
            r=s.revision(rev,a)
            items=[i for i in s.issues(r['doc'],a)+s.markups(r['doc'],a) if i['revision_id']==rev]
            for item in items:
                if item['shape'].get('image'):
                    row=s.db.execute('SELECT path FROM attachments WHERE id=? AND issue=?',
                        (item['shape']['image'],item['id'])).fetchone()
                    if row:item['image_path']=row['path']
            return r,items
        r,issues=with_store(lookup)
        return export_file(r, issues, 'review-markups.pdf')

    def qa_revision(rev, actor, write=False):
        item = with_store(lambda s: s.revision(rev, actor))
        if write and actor.profile['role'] != 'reviewer':
            raise PermissionError('Reviewer required')
        return item

    def qa_ready(revision):
        state = drawing_qa.read(revision)
        if state['status'] != 'ready':
            raise Conflict('Drawing QA report is not ready')
        return state

    @app.post('/api/revisions/{rev}/qa')
    def qa_start(rev, a=Depends(actor)):
        state = drawing_qa.start(qa_revision(rev, a, write=True))
        return JSONResponse(state, status_code=200 if state['status'] == 'ready' else 202)

    @app.get('/api/revisions/{rev}/qa')
    def qa_status(rev, a=Depends(actor)):
        return drawing_qa.read(qa_revision(rev, a))

    @app.delete('/api/revisions/{rev}/qa')
    def qa_cancel(rev, a=Depends(actor)):
        return drawing_qa.cancel(qa_revision(rev, a, write=True))

    @app.put('/api/revisions/{rev}/qa/findings/{finding}')
    def qa_decision(rev, finding, body: QADecision, a=Depends(actor)):
        return drawing_qa.decide(qa_revision(rev, a, write=True), finding, a, body)

    @app.get('/api/revisions/{rev}/qa/compare')
    def qa_compare(rev, previous: str, a=Depends(actor)):
        current, earlier = qa_revision(rev, a), qa_revision(previous, a)
        if current['doc'] != earlier['doc']:
            raise PermissionError('Drawing QA comparison requires revisions of the same document')
        if current['id'] == earlier['id']:
            raise ValueError('Choose two different revisions')
        return compare_reports(qa_ready(earlier)['report'], qa_ready(current)['report'])

    @app.get('/api/revisions/{rev}/qa/export')
    def qa_export(rev, format: Literal['csv', 'pdf'], a=Depends(actor)):
        item = qa_revision(rev, a)
        state = qa_ready(item)
        if format == 'csv':
            return Response(csv_report(state), media_type='text/csv',
                            headers={'Content-Disposition': 'attachment; filename="drawing-qa.csv"'})
        return export_file(item, list(pdf_markups(state)), 'drawing-qa.pdf')
    @app.get('/api/revisions/{rev}/original')
    def original(rev,a=Depends(actor)):
        r=with_store(lambda s:s.revision(rev,a));return FileResponse(r['original'],media_type='application/pdf',filename='drawing.pdf',content_disposition_type='attachment')
    @app.get('/api/revisions/{rev}/tiles/{page}/{level}/{x}_{y}.png')
    def tile(rev,page:int,level:int,x:int,y:int,a=Depends(actor)):
        r=with_store(lambda s:s.revision(rev,a))
        if min(page,level,x,y)<0:raise HTTPException(404)
        path=Path(r['manifest']).parent/str(page)/str(level)/f'{x}_{y}.png'
        if not path.is_file():
            with budget.reserve(2*1024**2):renderer.run('tile',r['original'],r['manifest'],page,level,x,y)
        return FileResponse(path,media_type='image/png')
    @app.post('/api/issues/{issue}/attachments')
    async def attachment(issue,req:Request,a=Depends(actor)):
        with_store(lambda s:s.issue_view(issue,a));name=req.query_params.get('name','attachment')
        if len(name)>240 or not name.strip() or any(c in name for c in '\r\n/\\'):raise ValueError('Invalid filename')
        id=uid();folder=root/'attachments';folder.mkdir(exist_ok=True);path=folder/id
        size=upload_size(req,20*1024**2)
        with user_budget.reserve(str(a),size), budget.reserve(size):
            try:
                await save_stream(req,path,20*1024**2)
                def persist(s):s.add_attachment(id,issue,a,name,path)
                with_store(persist)
            except BaseException:path.unlink(missing_ok=True);raise
        return {'id':id,'name':name}
    @app.get('/api/issues/{issue}/attachments/{id}')
    def download(issue,id,inline:str|None=None,a=Depends(actor)):
        def lookup(s):
            item=s.issue_view(issue,a)
            r=s.db.execute('SELECT * FROM visible_attachments WHERE id=? AND issue=?',(id,issue)).fetchone()
            if not r:raise KeyError(id)
            image=item['shape'].get('image')==id or any(c['screenshot']==id for c in item['comments'])
            return dict(r),image
        r,image=with_store(lookup)
        if image and inline is not None:return FileResponse(r['path'],media_type='image/jpeg')
        return FileResponse(r['path'],media_type='application/octet-stream',filename=r['name'])
    @app.get('/api/documents/{doc}/changes')
    def journal(doc,after:int|None=None,a=Depends(actor)):
        if after is not None and after<0:raise ValueError('Invalid cursor')
        return with_store(lambda s:changes(s,doc,a,after))
    @app.websocket('/api/documents/{doc}/live')
    async def live(ws:WebSocket,doc:str):
        if public_origin and ws.headers.get('origin')!=public_origin.rstrip('/'):
            await ws.close(code=1008);return
        await hub.serve(ws,doc,resolve,with_store)
    @app.get("/favicon.ico")
    def favicon():
        return FileResponse(WEB/'favicon.ico', media_type='image/x-icon')

    @app.get("/static/{name}")
    def static(name):
        if not re.fullmatch(r'reaction-emoji-(?:[0-9]|1[0-5])\.webp',name) and name not in {
                        "workspace.js","workspace.css","geometry.mjs","live.mjs","reactions.mjs","sketch.mjs","emoji-glyphs.mjs","emoji.json","emoji.LICENSE.txt","reaction-emoji.LICENSE.txt",
                        'markup-model.mjs', 'markup-geometry.mjs', 'markup-svg.mjs', 'markup-controls.mjs', 'polygon-clip.mjs',
                        'page-scale.mjs', 'scale-dialog.mjs', 'assignee-search.mjs',
                        "mgl-review.svg","plan.svg","apple-touch-icon.png","review-preview.png",
                        "chatgpt-review.mjs","chatgpt-worker.mjs","pdf-pick.mjs","revit-pick.mjs","revit-title.mjs","revit-bridge.mjs","raster-pick.mjs",
                        "approval-queue.mjs","approval-queue.css","catalog-actions.mjs","reply-screenshot.mjs",
                        "mentions.mjs","sheet-reviews.mjs","split-view.mjs","sheet-turn.mjs","revit-sync.mjs","revision-check.mjs","smart-sync.css",
                        "drawing-qa.mjs","drawing-qa.css"}:raise HTTPException(404)
        return FileResponse(WEB/name)
    return app

def factory():
    storage_limit=int(os.environ.get('MGL_REVIEW_STORAGE_BYTES',str(20*1024**3)))
    user_storage_limit=int(os.environ.get('MGL_REVIEW_USER_STORAGE_BYTES',str(5*1024**3)))
    if min(storage_limit,user_storage_limit)<=0:raise ValueError('Storage budgets must be positive')
    if os.environ.get('MGL_ERP_BRIDGE_URL'):
        return create_app(os.environ.get('MGL_REVIEW_DATA','local-data'),{},ERPBridge(os.environ['MGL_ERP_BRIDGE_URL'],os.environ['MGL_ERP_BRIDGE_SECRET']),os.environ['MGL_ERP_LAUNCH_URL'],os.environ['MGL_REVIEW_ORIGIN'],storage_limit=storage_limit,user_storage_limit=user_storage_limit)
    config=Path(os.environ['MGL_REVIEW_ACCOUNTS']);return create_app(os.environ.get('MGL_REVIEW_DATA','local-data'),json.loads(config.read_text()),storage_limit=storage_limit,user_storage_limit=user_storage_limit,local_hosts_only=True)
