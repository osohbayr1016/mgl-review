import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from review.app import create_app
from review.backup import backup, restore, verify
from review.encrypted_backup import seal, unseal
from test_api import ACCOUNTS, client, pdf

@unittest.skipUnless(shutil.which('gpg'),'GnuPG unavailable')
class EncryptedBackup(unittest.TestCase):
    def test_round_trip_tamper_and_budget(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);home=root/'keyring';home.mkdir(mode=0o700)
            cmd=['gpg','--homedir',str(home),'--batch','--pinentry-mode','loopback','--passphrase','']
            try:
                subprocess.run(cmd+['--quick-generate-key','Review test <test@example.invalid>','rsa2048','encr','1d'],check=True,capture_output=True,timeout=30)
                keys=subprocess.check_output(cmd+['--with-colons','--list-keys'],text=True)
                fingerprint=next(line.split(':')[9] for line in keys.splitlines() if line.startswith('fpr:'))
                data=root/'data';app=create_app(data,ACCOUNTS);ceo=client(app,'ceo');original=pdf('Encrypted backup original')
                rev=ceo.post('/api/upload?title=Plan',content=original).json()['revision']
                snapshot=root/'snapshot';backup(data,snapshot);encrypted=root/'backup.gpg'
                seal(snapshot,encrypted,fingerprint,home=home)
                self.assertNotIn(b'%PDF-',encrypted.read_bytes());self.assertEqual(encrypted.stat().st_mode&0o777,0o600)
                plain=root/'unsealed';unseal(encrypted,plain,home=home);self.assertEqual(verify(plain),verify(snapshot))
                recovered=root/'recovered';restore(plain,recovered);self.assertEqual((recovered/'revisions'/rev/'original.pdf').read_bytes(),original)
                with self.assertRaises(ValueError):unseal(encrypted,root/'oversized',home=home,max_bytes=10)
                self.assertFalse((root/'oversized').exists())
                broken=root/'broken.gpg';blob=encrypted.read_bytes();broken.write_bytes(blob[:-30]);
                with self.assertRaises((ValueError,EOFError,__import__('tarfile').TarError)):unseal(broken,root/'broken',home=home)
                self.assertFalse((root/'broken').exists())
            finally:
                subprocess.run(['gpgconf','--homedir',str(home),'--kill','gpg-agent'],capture_output=True)
