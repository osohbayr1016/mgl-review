"""Local authenticated QA jobs and immutable results tied to a PDF revision."""
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
import csv
from io import StringIO
import json
import logging
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock
from time import monotonic
from uuid import uuid4

from .resources import Busy, CapacityExceeded, RenderFailure
from .workflow import Conflict


LOG = logging.getLogger('mgl_review')
MAX_ACTIVE = 4
MAX_JOB_HISTORY = 128
REPORT_BYTES = 2 * 1024**2


def report_path(revision):
    return Path(revision['manifest']).parent / 'drawing-qa-v1.json'


def atomic_json(target, data):
    stage = target.with_name(target.name + '.tmp')
    try:
        stage.write_text(json.dumps(data, ensure_ascii=False), encoding='utf-8')
        os.replace(stage, target)
    finally:
        stage.unlink(missing_ok=True)


class DrawingQA:
    def __init__(self, renderer, budget):
        self.renderer, self.budget = renderer, budget
        self.lock = Lock()
        self.running = {}
        self.history = OrderedDict()
        self.pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix='drawing-qa')

    def read(self, revision):
        with self.lock:
            job = self.running.get(revision['id']) or self.history.get(revision['id'])
            state = {k: job[k] for k in ('id', 'status') if k in job} if job else {}
            return self._snapshot(revision, state)

    def _snapshot(self, revision, state):
        path = report_path(revision)
        if not path.is_file():
            return {'status': 'not_run', **state}
        report = json.loads(path.read_text(encoding='utf-8'))
        decisions = path.with_name('drawing-qa-decisions-v1.json')
        return {**state, 'status': 'ready', 'report': report,
                'decisions': json.loads(decisions.read_text(encoding='utf-8')) if decisions.is_file() else {}}

    def start(self, revision):
        rev = revision['id']
        with self.lock:
            if report_path(revision).is_file():
                return self._snapshot(revision, {})
            if active := self.running.get(rev):
                if active['status'] == 'canceling':
                    raise Conflict('Drawing QA cancellation is still in progress')
                return {'id': active['id'], 'status': active['status']}
            if len(self.running) >= MAX_ACTIVE:
                raise Busy('Drawing QA queue is full; retry shortly')
            job = {'id': uuid4().hex, 'status': 'queued', 'cancel': None}
            self.running[rev] = job
            self.history.pop(rev, None)
            self.pool.submit(self._run, revision, job)
            return {'id': job['id'], 'status': 'queued'}

    def _run(self, revision, job):
        rev, target = revision['id'], report_path(revision)
        started = monotonic()
        status = 'failed'
        try:
            with self.budget.reserve(REPORT_BYTES), TemporaryDirectory(dir=target.parent) as folder:
                stage, cancel = Path(folder) / 'report.json', Path(folder) / 'cancel'
                with self.lock:
                    if job['status'] == 'canceling':
                        return
                    job.update(status='running', cancel=cancel)
                outcome = self.renderer.run('drawing_qa', Path(revision['original']),
                                            Path(revision['manifest']), stage, cancel)
                with self.lock:
                    if job['status'] == 'canceling':
                        return
                    if outcome == 'ready' and stage.stat().st_size <= REPORT_BYTES:
                        os.replace(stage, target)
                        status = 'ready'
                    elif outcome == 'page_limit':
                        status = 'page_limit'
        except (Busy, CapacityExceeded, RenderFailure) as error:
            status = 'retryable'
            LOG.warning('drawing_qa_resource_limit job=%s type=%s', job['id'], type(error).__name__)
        except Exception as error:
            LOG.warning('drawing_qa_failed job=%s type=%s', job['id'], type(error).__name__)
        finally:
            with self.lock:
                job.update(status='canceled' if job['status'] == 'canceling' else status, cancel=None)
                self.running.pop(rev)
                self.history[rev] = job
                while len(self.history) > MAX_JOB_HISTORY:
                    self.history.popitem(last=False)
            LOG.info('drawing_qa_finished job=%s status=%s elapsed_ms=%d',
                     job['id'], job['status'], (monotonic()-started)*1000)

    def cancel(self, revision):
        with self.lock:
            if report_path(revision).is_file() or (job := self.running.get(revision['id'])) is None:
                raise Conflict('There is no active drawing QA job')
            if job['status'] != 'canceling':
                if path := job['cancel']:
                    try:
                        path.touch()
                    except FileNotFoundError:
                        pass  # The worker has already removed its staging directory.
                job['status'] = 'canceling'
            return {'id': job['id'], 'status': 'canceling'}

    def decide(self, revision, finding, reviewer, body):
        with self.lock:
            state = self._snapshot(revision, {})
            if state['status'] != 'ready' or not any(item['id'] == finding for item in state['report']['findings']):
                raise KeyError('Drawing QA finding unavailable')
            decisions = state['decisions']
            version = decisions.get(finding, {}).get('version', 0)
            if body.version != version:
                raise Conflict('Drawing QA decision changed; reload the report')
            decision = {'version': version+1, 'reviewer': str(reviewer),
                        'status': body.status, 'comment': body.comment}
            decisions[finding] = decision
            target = report_path(revision).with_name('drawing-qa-decisions-v1.json')
            with self.budget.reserve(REPORT_BYTES):
                atomic_json(target, decisions)
            return decision

    def close(self):
        with self.lock:
            for job in self.running.values():
                if path := job['cancel']:
                    try:
                        path.touch()
                    except FileNotFoundError:
                        pass
                job['status'] = 'canceling'
        self.pool.shutdown(wait=True)


def compare_reports(before, after):
    def by_sheet(report):
        result = {}
        for page in report['pages']:
            if sheet := page['sheet_id']:
                result.setdefault(sheet, []).append(page)
        return result

    old, new = by_sheet(before), by_sheet(after)
    matches = []
    for sheet in sorted(old.keys() | new.keys()):
        left, right = old.get(sheet, []), new.get(sheet, [])
        row = {'sheet_id': sheet, 'before': [p['page'] for p in left], 'after': [p['page'] for p in right]}
        if len(left) > 1 or len(right) > 1:
            status = 'ambiguous'
        elif not left:
            status = 'added' if before['inventory_complete'] else 'unconfirmed'
        elif not right:
            status = 'removed' if after['inventory_complete'] else 'unconfirmed'
        else:
            status = 'unchanged_text' if left[0]['text_sha256'] == right[0]['text_sha256'] else 'changed_text'
        matches.append({**row, 'status': status})
    return {'scope': 'native_text', 'sheets': matches, 'coverage': (
        'complete' if before['coverage'] == after['coverage'] == 'complete' else 'partial')}


def pdf_markups(state):
    for item in state['report']['findings']:
        x0, y0, x1, y1 = item['region']
        decision = state['decisions'].get(item['id'], {})
        yield {**item, 'shape': {'kind': 'rect', 'points': [{'x': x0, 'y': y0}, {'x': x1, 'y': y1}]},
               'status': 'approved' if decision.get('status') == 'accepted' else 'open',
               'assignee': decision.get('reviewer', ''),
               'instruction': f"{item['rule']} v{item['version']} | {item['evidence']} | "
                              f"{decision.get('status', 'pending')}\n{decision.get('comment', '')}"}


def csv_report(state):
    stream = StringIO(newline='')
    rows = csv.writer(stream)
    rows.writerow(['id', 'page', 'rule', 'version', 'severity', 'evidence', 'confidence',
                   'status', 'comment', 'coverage', 'x0', 'y0', 'x1', 'y1'])
    for item in state['report']['findings']:
        decision = state['decisions'].get(item['id'], {})
        values = [item[key] for key in ('id', 'page', 'rule', 'version', 'severity', 'evidence', 'confidence')]
        values.extend([decision.get('status', 'pending'), decision.get('comment', ''),
                       state['report']['coverage'], *item['region']])
        rows.writerow(["'" + value if isinstance(value, str) and value.lstrip().startswith(('=', '+', '-', '@'))
                       else value for value in values])
    return '\ufeff' + stream.getvalue()
