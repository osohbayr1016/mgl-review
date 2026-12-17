"""Small bounded resource controls for a single-process standalone deployment."""
import json
import queue
import weakref
import logging
import os
import shutil
import subprocess
import sys
import sqlite3
import threading
import time
from collections import OrderedDict, Counter
from pathlib import Path
from contextlib import contextmanager, closing

LOG = logging.getLogger('mgl_review')
PDF_ERRORS = {
    'encrypted_pdf': 'Encrypted PDFs are unsupported',
    'invalid_pdf': 'Malformed or unreadable PDF',
    'page_limit': 'PDF page count outside processing budget',
}


class Busy(Exception):
    pass


class RenderFailure(Exception):
    pass


class CapacityExceeded(Exception):
    pass


def _stop(proc):
    if proc.poll() is None:proc.kill()
    proc.wait()
    for stream in (proc.stdin,proc.stdout):
        if stream:stream.close()


def _close_idle(idle):
    while idle:
        proc,_=idle.pop()
        _stop(proc)


class Renderer:
    """Bounded reusable child processes, with per-task wall timeout and recycling.

    Cached disk tiles bypass workers. Native raster cache survives warm tasks.
    """
    def __init__(self, concurrency=2, timeout=90, queue=12, recycle=64):
        self.slots = threading.BoundedSemaphore(concurrency)
        self.pending = threading.BoundedSemaphore(concurrency+queue)
        self.timeout, self.recycle = timeout, recycle
        self.lock = threading.Lock()
        self.stats = Counter()
        self.idle = []
        self.closed = False
        self.finalizer = weakref.finalize(self,_close_idle,self.idle)

    def _start(self):
        env = {k: os.environ[k] for k in ('PATH','SYSTEMROOT','WINDIR','TEMP','TMP','TMPDIR','LANG','LC_ALL') if k in os.environ}
        env['PYTHONDONTWRITEBYTECODE']='1'
        return subprocess.Popen([sys.executable,'-u','-m','engine.worker'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,encoding='utf-8',cwd=Path(__file__).resolve().parents[1],env=env)

    def _execute(self,op,args):
        payload=json.dumps({'op':op,'args':[str(a) if isinstance(a,Path) else a for a in args]})+'\n'
        if len(payload.encode())>8*1024**2:raise ValueError('PDF task metadata too large')
        with self.lock:
            if self.closed:raise RenderFailure('Renderer shut down')
            proc,count=self.idle.pop() if self.idle else (None,0)
        if proc is not None and proc.poll() is not None:
            _stop(proc);proc=None;count=0
        if proc is None:
            proc=self._start()
            with self.lock:self.stats['starts']+=1
        answer=queue.Queue(maxsize=1)
        def exchange(proc=proc):
            try:
                proc.stdin.write(payload);proc.stdin.flush()
                answer.put(proc.stdout.readline(65536))
            except (OSError,ValueError):answer.put('')
        thread=threading.Thread(target=exchange,daemon=True);thread.start()
        keep=False
        try:
            try:line=answer.get(timeout=self.timeout)
            except queue.Empty as exc:raise RenderFailure('PDF task exceeded time budget') from exc
            if not line or not line.endswith('\n'):raise RenderFailure('PDF worker stopped unexpectedly')
            try:result=json.loads(line)
            except ValueError as exc:raise RenderFailure('Invalid PDF worker response') from exc
            if not isinstance(result,dict) or type(result.get('ok')) is not bool:raise RenderFailure('Invalid PDF worker response')
            keep=result['ok'] and count+1<self.recycle
            return result
        finally:
            if keep:
                with self.lock:
                    if not self.closed:self.idle.append((proc,count+1));proc=None
            if proc is not None:
                # Kill first to unblock pipe reads/writes, then close and reap.
                if proc.poll() is None:proc.kill()
                thread.join(timeout=2);_stop(proc)

    def run(self,op,*args):
        if not self.pending.acquire(blocking=False):
            with self.lock:self.stats['busy']+=1
            raise Busy('Renderer busy; retry shortly')
        if not self.slots.acquire(timeout=5):
            self.pending.release()
            with self.lock:self.stats['busy']+=1
            raise Busy('Renderer queue wait exceeded; retry shortly')
        start=time.monotonic()
        try:
            result=self._execute(op,args)
            if not result['ok']:
                if result.get('kind')=='missing':raise KeyError('Drawing asset unavailable')
                raise ValueError(PDF_ERRORS.get(result.get('kind'), 'PDF task failed or exceeded resource limits'))
            with self.lock:self.stats['completed']+=1
            return result['result']
        except Exception:
            with self.lock:self.stats['failed']+=1
            raise
        finally:
            with self.lock:self.stats['elapsed_ms']+=round((time.monotonic()-start)*1000)
            self.slots.release();self.pending.release()

    def snapshot(self):
        with self.lock:return dict(self.stats)

    def close(self):
        with self.lock:
            self.closed=True
            self.finalizer()


class StorageBudget:
    """Reserve a bounded maximum for each writer; reconcile against actual disk usage.

    Single server process only. External writers must not use this data directory.
    """
    def __init__(self, root, limit=20*1024**3, minimum_free=256*1024**2):
        self.root, self.limit, self.minimum_free = Path(root), limit, minimum_free
        self.lock = threading.Lock()
        self.reserved = 0

    def used(self):
        total=0
        for p in self.root.rglob('*'):
            try:
                if p.is_file() and not p.is_symlink():total+=p.stat().st_size
            except FileNotFoundError:pass
        return total

    @contextmanager
    def reserve(self, size):
        with self.lock:
            if size < 0 or self.used() + self.reserved + size > self.limit or shutil.disk_usage(self.root).free < self.reserved + size + self.minimum_free:
                raise CapacityExceeded('Storage budget exceeded')
            self.reserved += size
        try: yield
        finally:
            with self.lock: self.reserved -= size


class UserStorageBudget:
    """Quota for committed original PDF/attachment bytes plus in-flight uploads.

    Derived tiles are shared, governed by the global storage budget. Single API
    process only; on-disk files are immutable and missing files fail closed.
    """
    def __init__(self, dbpath, limit=5*1024**3):
        if limit<=0:raise ValueError('User storage budget must be positive')
        self.dbpath,self.limit=dbpath,limit
        self.lock=threading.Lock();self.reserved=Counter()

    def used(self, actor):
        with closing(sqlite3.connect(self.dbpath,timeout=5)) as db:
            rows=db.execute('SELECT original FROM revisions WHERE author=? UNION ALL SELECT path FROM attachments WHERE actor=?',(actor,actor)).fetchall()
        try:return sum(Path(path).stat().st_size for (path,) in rows)
        except OSError as exc:raise CapacityExceeded('User storage cannot be reconciled') from exc

    @contextmanager
    def reserve(self,actor,size):
        with self.lock:
            if size<0 or self.used(actor)+self.reserved[actor]+size>self.limit:
                raise CapacityExceeded('Employee upload quota exceeded')
            self.reserved[actor]+=size
        try:yield
        finally:
            with self.lock:
                self.reserved[actor]-=size
                if not self.reserved[actor]:del self.reserved[actor]


class LoginLimit:
    def __init__(self, attempts=8, window=60, max_clients=2048):
        self.attempts, self.window, self.max_clients = attempts, window, max_clients
        self.clients = OrderedDict()
        self.lock = threading.RLock()

    def allow(self, client, now=None, *, record=True):
        now = time.monotonic() if now is None else now
        with self.lock:
            # Expired entries can be removed in first-attempt order.
            while self.clients and next(iter(self.clients.values()))[0] + self.window <= now:
                self.clients.popitem(last=False)
            start, count = self.clients.get(client, (now, 0))
            if start + self.window <= now: start, count = now, 0
            if client not in self.clients and len(self.clients) >= self.max_clients: return False
            if count >= self.attempts: return False
            if record:self.clients[client] = (start, count+1)
            return True

    def authenticate(self, client, verify):
        """Atomically check and record a failure; valid logins do not burn quota."""
        with self.lock:
            if not self.allow(client,record=False):return None
            if verify():return True
            self.allow(client)
            return False


class BoundedJSON:
    """ASGI body guard; raw upload and attachment streams have their own budgets."""
    def __init__(self,app,limit=256*1024):self.app,self.limit=app,limit
    async def __call__(self,scope,receive,send):
        import re
        from starlette.responses import JSONResponse
        path=scope.get('path','')
        if scope['type']!='http' or scope.get('method') in ('GET','HEAD') or path=='/api/upload' or re.fullmatch(r'/api/issues/[^/]+/attachments',path):
            return await self.app(scope,receive,send)
        limit=768*1024 if scope['method']=='POST' and re.fullmatch(r'/api/issues/[^/]+/screenshots',path) else self.limit
        body=bytearray()
        while True:
            msg=await receive()
            if msg['type']=='http.disconnect':return
            if len(body)+len(msg.get('body',b''))>limit:
                return await JSONResponse({'detail':'Request too large'},413)(scope,receive,send)
            body.extend(msg.get('body',b''))
            if not msg.get('more_body',False):break
        delivered=False
        async def replay():
            nonlocal delivered
            if not delivered:
                delivered=True;return {'type':'http.request','body':bytes(body),'more_body':False}
            return await receive()
        return await self.app(scope,replay,send)
