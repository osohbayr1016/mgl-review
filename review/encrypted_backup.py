"""Encrypt an already verified offline snapshot using an explicitly pinned GPG key.

No keys/passwords are stored by Review. Keep the recipient private key offsite.
Unseal authenticates the ciphertext through GPG and verifies the backup manifest
before publishing. Encryption provides confidentiality, not signer authentication.
"""
import argparse
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path
from .backup import verify, safe


def _gpg(home):
    args=['gpg','--batch','--no-tty']
    if home:args+=['--homedir',str(Path(home).resolve())]
    return args


def seal(snapshot,destination,fingerprint,*,home=None):
    snapshot,destination=Path(snapshot).resolve(),Path(destination).resolve()
    if not re.fullmatch(r'(?:[0-9A-Fa-f]{40}|[0-9A-Fa-f]{64})',fingerprint):raise ValueError('Use a full recipient key fingerprint')
    if destination.exists() or destination.is_relative_to(snapshot):raise ValueError('Use a new destination outside the snapshot')
    verify(snapshot);destination.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        out=Path(tmp)/'encrypted.gpg'
        # The exact primary key fingerprint is pinned by the operator. GPG
        # selects a valid encryption subkey; no interactive trust prompt.
        command=_gpg(home)+['--trust-model','always','--recipient',fingerprint,'--output',str(out),'--encrypt']
        with subprocess.Popen(command,stdin=subprocess.PIPE) as proc:
            try:
                with tarfile.open(fileobj=proc.stdin,mode='w|') as archive:
                    for p in sorted(snapshot.rglob('*')):
                        if p.is_symlink() or not (p.is_dir() or p.is_file()):raise ValueError('Unsafe backup entry')
                        archive.add(p,arcname=p.relative_to(snapshot).as_posix(),recursive=False)
                proc.stdin.close()
                if proc.wait()!=0:raise ValueError('GPG encryption failed')
            except BaseException:
                if proc.poll() is None:proc.kill()
                raise
        out.chmod(0o600)
        # Atomic creation without replacing an existing backup.
        os.link(out,destination)


def unseal(source,destination,*,home=None,max_bytes=40*1024**3,max_entries=200000):
    source,destination=Path(source).resolve(),Path(destination).resolve()
    if destination.exists() or max_bytes<=0 or max_entries<=0:raise ValueError('Use a new destination and positive restore limits')
    destination.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        stage=Path(tmp)/'snapshot';stage.mkdir(mode=0o700)
        command=_gpg(home)+['--decrypt',str(source)]
        seen=set();total=0
        with subprocess.Popen(command,stdout=subprocess.PIPE) as proc:
            try:
                with tarfile.open(fileobj=proc.stdout,mode='r|') as archive:
                    for entry in archive:
                        if entry.name in seen or len(seen)>=max_entries or not (entry.isdir() or entry.isreg()):raise ValueError('Invalid encrypted archive entry')
                        seen.add(entry.name);target=safe(stage,entry.name)
                        if entry.isdir():target.mkdir(parents=True,exist_ok=True);continue
                        total+=entry.size
                        if total>max_bytes:raise ValueError('Encrypted archive exceeds restore budget')
                        target.parent.mkdir(parents=True,exist_ok=True)
                        with archive.extractfile(entry) as src,target.open('xb') as dst:shutil.copyfileobj(src,dst,1024*1024)
                # Drain output so GPG verifies its final integrity packet.
                # A valid tar may contain zero padding; reject other trailing data.
                trailing=0
                while chunk:=proc.stdout.read(65536):
                    trailing+=len(chunk)
                    if trailing>65536 or any(chunk):raise ValueError('Unexpected archive trailing bytes')
                if proc.wait()!=0:raise ValueError('GPG decryption or integrity check failed')
            except BaseException:
                if proc.poll() is None:proc.kill()
                raise
        verify(stage)
        if destination.exists():raise FileExistsError(destination)
        os.rename(stage,destination)


def main():
    p=argparse.ArgumentParser(description=__doc__);sub=p.add_subparsers(dest='op',required=True)
    enc=sub.add_parser('seal');enc.add_argument('snapshot');enc.add_argument('destination');enc.add_argument('--recipient',required=True);enc.add_argument('--gnupg-home')
    dec=sub.add_parser('unseal');dec.add_argument('source');dec.add_argument('destination');dec.add_argument('--gnupg-home');dec.add_argument('--max-bytes',type=int,default=40*1024**3)
    a=p.parse_args()
    if a.op=='seal':seal(a.snapshot,a.destination,a.recipient,home=a.gnupg_home)
    else:unseal(a.source,a.destination,home=a.gnupg_home,max_bytes=a.max_bytes)

if __name__=='__main__':main()
