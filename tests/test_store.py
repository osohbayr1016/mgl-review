import tempfile, unittest, sqlite3
from pathlib import Path
from review.store import Store
from review.workflow import Issue, Point, Status, Conflict

class StoreTests(unittest.TestCase):
    def test_durable_workflow_and_outbox(self):
        with tempfile.TemporaryDirectory() as d:
            path=Path(d)/'review.sqlite'; s=Store(path)
            i=Issue('i','doc','r1',1,Point(.5,.5),'Move door','a','c')
            s.create(i); s.change('i','a',0,Status.IN_PROGRESS)
            with self.assertRaises(Conflict):s.change('i','a',0,Status.IN_PROGRESS)
            s.change('i','a',1,Status.PENDING,evidence_revision='r2')
            with self.assertRaises(PermissionError):s.change('i','a',2,Status.APPROVED)
            s.close(); s=Store(path)
            self.assertEqual(s.get('i').status,Status.PENDING)
            s.change('i','c',2,Status.APPROVED)
            self.assertEqual([x[:2] for x in s.pending()],[('i:0','a'),('i:1','c'),('i:2','c'),('i:3','a')])
            self.assertEqual(s.db.execute('SELECT COUNT(*) FROM review_events').fetchone()[0],4)
            s.mark_delivered('i:3'); s.mark_delivered('i:3');self.assertEqual(len(s.pending()),3)
            s.close()
    def test_rollback(self):
        s=Store(':memory:');s.create(Issue('i','d','r',1,Point(0,0),'fix','a','c'))
        s.db.execute("CREATE TRIGGER fail_event BEFORE INSERT ON review_events WHEN NEW.version=1 BEGIN SELECT RAISE(ABORT,'test failure'); END;")
        with self.assertRaises(sqlite3.IntegrityError):s.change('i','a',0,Status.IN_PROGRESS)
        self.assertEqual(s.get('i').version,0);self.assertEqual(len(s.pending()),1);s.close()
