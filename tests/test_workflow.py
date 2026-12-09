import unittest
from review.workflow import Issue, Point, Status, transition, Conflict

class Workflow(unittest.TestCase):
    def setUp(self):
        self.issue=Issue('i','d','r1',1,Point(.3,.8),'Move door 3000 mm','architect','ceo')
    def test_approval_cycle(self):
        i,e=transition(self.issue,'architect',0,Status.IN_PROGRESS)
        self.assertEqual(e.idempotency_key,'i:1')
        i,e=transition(i,'architect',1,Status.PENDING,evidence_revision='r2')
        self.assertEqual(e.recipient,'ceo')
        i,e=transition(i,'ceo',2,Status.APPROVED)
        self.assertEqual(i.status,Status.APPROVED)
        self.assertEqual(e.recipient,'architect')
        with self.assertRaises(ValueError):transition(i,'ceo',3,Status.REVISION,rejection_reason='again')
    def test_rejection_cycle(self):
        i,_=transition(self.issue,'architect',0,Status.IN_PROGRESS)
        i,_=transition(i,'architect',1,Status.PENDING,evidence_revision='r2')
        with self.assertRaises(ValueError):transition(i,'ceo',2,Status.REVISION)
        i,_=transition(i,'ceo',2,Status.REVISION,rejection_reason='Door swing is wrong')
        i,_=transition(i,'architect',3,Status.IN_PROGRESS)
        i,_=transition(i,'architect',4,Status.PENDING,evidence_revision='r3')
        self.assertEqual(i.evidence_revision,'r3')
    def test_permissions_and_stale_updates(self):
        with self.assertRaises(PermissionError):transition(self.issue,'ceo',0,Status.IN_PROGRESS)
        with self.assertRaises(Conflict):transition(self.issue,'architect',1,Status.IN_PROGRESS)
        i,_=transition(self.issue,'architect',0,Status.IN_PROGRESS)
        with self.assertRaises(ValueError):transition(i,'architect',1,Status.PENDING)
        i,_=transition(i,'architect',1,Status.PENDING,evidence_revision='r2')
        with self.assertRaises(PermissionError):transition(i,'architect',2,Status.APPROVED)
    def test_coordinates_and_identity(self):
        for x in (-.1,1.1,float('nan'),float('inf')):
            with self.assertRaises(ValueError):Point(x,.5)
        with self.assertRaises(ValueError):Issue('i','d','r',1,Point(.5,.5),'Move','ceo','ceo')

if __name__=='__main__':unittest.main()
