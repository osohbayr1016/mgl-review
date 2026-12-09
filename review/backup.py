"""Offline snapshot/restore. Stop the server and notification runner before use.
Copies originals and associated assets, not configuration or active sessions.
The manifest detects accidental corruption, not malicious replacement of a backup.
"""
import argparse
import hashlib
import json
import os
import shutil
import sqlite3
import tempfile
from contextlib import closing
from pathlib import Path


def digest(path):
    with path.open('rb') as f: return hashlib.file_digest(f, 'sha256').hexdigest()


def safe(root, name):
    p = Path(name)
    if p.is_absolute() or '..' in p.parts or not p.parts:
        raise ValueError('Invalid backup path')
    candidate = root / p
    if not candidate.resolve().is_relative_to(root.resolve()) or any(q.is_symlink() for q in (candidate,*candidate.parents) if q!=root and q.is_relative_to(root)):
        raise ValueError('Unsafe backup path')
    return candidate


def check_db(db):
    if db.execute('PRAGMA integrity_check').fetchone()[0] != 'ok': raise ValueError('Database integrity check failed')


def references(db):
    for rid, original, manifest in db.execute('SELECT id,original,manifest FROM revisions'):
        yield 'revisions',rid,'original',original
        yield 'revisions',rid,'manifest',manifest
    for aid, path in db.execute('SELECT id,path FROM attachments'):
        yield 'attachments',aid,'path',path


def backup(source, destination):
    source,destination=Path(source).resolve(),Path(destination).resolve()
    if destination.exists() or destination.is_relative_to(source) or source.is_relative_to(destination):raise ValueError('Use a new separate backup directory')
    if not (source/'review.sqlite').is_file():raise ValueError('Source database missing')
    destination.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        stage=Path(tmp)/'snapshot';stage.mkdir(mode=0o700)
        with closing(sqlite3.connect(f'{(source/"review.sqlite").as_uri()}?mode=ro',uri=True)) as original, closing(sqlite3.connect(stage/'review.sqlite')) as db:
            original.backup(db);check_db(db)
            # Make the backup portable; clear all sessions before copying it out.
            db.execute('DELETE FROM erp_sessions')
            refs=list(references(db));folders=set()
            for table,key,column,value in refs:
                path=Path(value).resolve();rel=path.relative_to(source).as_posix()
                if not path.is_file():raise ValueError('Referenced asset missing')
                expected='revisions' if table=='revisions' else 'attachments'
                if not rel.startswith(expected+'/'):raise ValueError('Unexpected asset path')
                db.execute(f'UPDATE {table} SET {column}=? WHERE id=?',(rel,key))
                if table=='revisions' and column=='manifest':folders.add(path.parent.parent)
                elif table=='attachments':
                    out=safe(stage,rel);out.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(path,out)
            for folder in folders:
                rel=folder.relative_to(source).as_posix()
                for p in folder.rglob('*'):
                    if p.is_symlink():raise ValueError('Symlink in revision')
                shutil.copytree(folder,safe(stage,rel))
            for _,_,_,value in references(db):
                if not safe(stage,value).is_file():raise ValueError('Incomplete snapshot')
            db.commit();db.execute('PRAGMA journal_mode=DELETE')
        files={p.relative_to(stage).as_posix():digest(p) for p in sorted(stage.rglob('*')) if p.is_file()}
        (stage/'backup.json').write_text(json.dumps({'version':1,'files':files},indent=2))
        verify(stage);os.rename(stage,destination)
    return len(files)


def verify(source):
    root=Path(source).resolve();m=json.loads((root/'backup.json').read_text())
    if m.get('version')!=1 or not isinstance(m.get('files'),dict) or 'review.sqlite' not in m['files']:raise ValueError('Invalid backup manifest')
    actual={p.relative_to(root).as_posix() for p in root.rglob('*') if p.is_file() and p!=root/'backup.json'}
    if actual!=set(m['files']):raise ValueError('Backup file list mismatch')
    for name,expected in m['files'].items():
        if digest(safe(root,name))!=expected:raise ValueError('Backup checksum mismatch')
    with closing(sqlite3.connect(f'{(root/"review.sqlite").as_uri()}?mode=ro&immutable=1',uri=True)) as db:
        check_db(db)
        for _,_,_,value in references(db):
            if not safe(root,value).is_file():raise ValueError('Missing referenced backup asset')
        for original,manifest in db.execute('SELECT original,manifest FROM revisions'):
            spec=json.loads(safe(root,manifest).read_text())
            if digest(safe(root,original))!=spec['source_sha256']:raise ValueError('Original PDF checksum mismatch')
    return len(actual)


def restore(source,destination):
    source,destination=Path(source).resolve(),Path(destination).resolve()
    if destination.exists() or destination.is_relative_to(source) or source.is_relative_to(destination):raise ValueError('Restore requires a new separate data directory')
    verify(source);destination.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        stage=Path(tmp)/'restore';shutil.copytree(source,stage);stage.chmod(0o700)
        verify(stage)
        (stage/'backup.json').unlink()
        with closing(sqlite3.connect(stage/'review.sqlite')) as db:
            for table,key,column,value in list(references(db)):
                db.execute(f'UPDATE {table} SET {column}=? WHERE id=?',(str(safe(destination,value)),key))
            db.execute('DELETE FROM erp_sessions');db.commit();check_db(db)
        os.rename(stage,destination)


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('operation',choices=['create','verify','restore']);p.add_argument('source');p.add_argument('destination',nargs='?');p.add_argument('--offline',action='store_true',help='Confirm server and notification runner stopped');a=p.parse_args()
    if a.operation!='verify' and (not a.offline or not a.destination):p.error('Stop server/runner and provide destination plus --offline')
    if a.operation=='create':print(f'Backed up {backup(a.source,a.destination)} files')
    elif a.operation=='verify':print(f'Verified {verify(a.source)} files')
    else:restore(a.source,a.destination);print('Restored into new data directory')


if __name__=='__main__':main()
