"""Offline disk cache maintenance. Stop API and background workers before applying.

Only regenerable PNG assets from published lazy-rendered revisions are eligible.
Oldest creation/modification time first (not LRU). Preserve initial sheet tiles.
"""
import argparse
import json
import re
import sqlite3
from contextlib import closing
from pathlib import Path


def candidates(root):
    root = Path(root).resolve()
    with closing(sqlite3.connect(f'{(root / "review.sqlite").as_uri()}?mode=ro', uri=True)) as db:
        rows = db.execute('SELECT id,manifest,original FROM revisions').fetchall()
    for rid, manifest, original in rows:
        if not re.fullmatch(r'[0-9a-f]{32}', rid):
            continue
        folder = root / 'revisions' / rid / 'tiles'
        if Path(manifest) != folder / 'manifest.json' or Path(original) != folder.parent / 'original.pdf':
            continue
        if any(p.is_symlink() for p in (folder, folder.parent, folder.parent.parent, Path(manifest), Path(original))):
            continue
        if not Path(original).is_file() or not Path(manifest).is_file():
            continue
        spec = json.loads(Path(manifest).read_text())
        if spec.get('lazy_tiles') is not True:
            continue
        for p in folder.rglob('*.png'):
            rel = p.relative_to(folder).as_posix()
            if any(q.is_symlink() for q in (p, *p.parents) if q.is_relative_to(folder)):
                continue
            if re.fullmatch(r'previews/[1-9][0-9]*-(320|1200)\.png', rel) or (re.fullmatch(r'[1-9][0-9]*/[0-5]/[0-9]+_[0-9]+\.png', rel) and not rel.startswith('1/0/')):
                if p.is_file():
                    stat = p.stat();yield stat.st_mtime_ns, p, stat.st_size


def prune(root, keep_bytes, *, apply=False):
    if keep_bytes < 0:
        raise ValueError('Cache budget must be nonnegative')
    entries = sorted(candidates(root), key=lambda x: (x[0], str(x[1])))
    before = total = sum(size for _, _, size in entries)
    count = 0
    for _, p, size in entries:
        if total <= keep_bytes:
            break
        if apply:
            p.unlink()
        total -= size; count += 1
    return {'mode':'applied' if apply else 'dry-run','eligible_bytes_before':before,'eligible_bytes_after':total,'files_selected':count,'bytes_reclaimed':before-total}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('data');parser.add_argument('--keep-bytes',type=int,required=True)
    parser.add_argument('--apply',action='store_true');parser.add_argument('--offline',action='store_true')
    args=parser.parse_args()
    if args.apply and not args.offline:
        parser.error('Stop all writers, then confirm --offline before applying')
    print(json.dumps(prune(args.data,args.keep_bytes,apply=args.apply),indent=2))


if __name__=='__main__':main()
