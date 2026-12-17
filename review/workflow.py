"""Review domain rules. Authenticated actors must be supplied by a trusted server."""
from dataclasses import dataclass, replace
from enum import StrEnum
import math

class Status(StrEnum):
    OPEN = 'open'
    IN_PROGRESS = 'in_progress'
    PENDING = 'pending_approval'
    REVISION = 'revision_requested'
    APPROVED = 'approved'

@dataclass(frozen=True)
class Point:
    x: float
    y: float
    def __post_init__(self):
        if not all(math.isfinite(v) and 0 <= v <= 1 for v in (self.x, self.y)):
            raise ValueError('Coordinates outside normalized page')

@dataclass(frozen=True)
class Issue:
    id: str
    document_id: str
    revision_id: str
    page: int
    anchor: Point
    instruction: str
    assignee: str
    reviewer: str
    status: Status = Status.OPEN
    version: int = 0
    evidence_revision: str | None = None
    rejection_reason: str | None = None
    evidence_attachment: str | None = None
    deleted_at: str | None = None
    revit: dict[str,str] | None = None
    def __post_init__(self):
        if not all(isinstance(x, str) and x.strip() for x in (self.id,self.document_id,self.revision_id,self.instruction,self.assignee,self.reviewer)):
            raise ValueError('Missing issue identity or instruction')
        if self.assignee == self.reviewer:
            raise ValueError('Self review prohibited')
        if not isinstance(self.page,int) or self.page < 1: raise ValueError('Invalid page')

@dataclass(frozen=True)
class Event:
    issue_id: str
    version: int
    actor: str
    before: Status
    after: Status
    recipient: str
    evidence_revision: str | None = None
    evidence_attachment: str | None = None
    reason: str | None = None
    note: str | None = None
    @property
    def idempotency_key(self):
        return f'{self.issue_id}:{self.version}'

class Conflict(ValueError): pass


def transition(issue: Issue, actor: str, expected_version: int, target: Status, *, evidence_revision: str | None = None, rejection_reason: str | None = None, evidence_attachment: str | None = None, note: str | None = None) -> tuple[Issue, Event]:
    """Pure state transition. Persistence must CAS version and append event atomically.

    Caller must validate actor/project membership and evidence document ownership.
    """
    if issue.version != expected_version: raise Conflict('Stale issue version')
    allowed = {
        (Status.OPEN, Status.IN_PROGRESS): issue.assignee,
        (Status.REVISION, Status.IN_PROGRESS): issue.assignee,
        (Status.IN_PROGRESS, Status.PENDING): issue.assignee,
        (Status.PENDING, Status.APPROVED): issue.reviewer,
        (Status.PENDING, Status.REVISION): issue.reviewer,
    }
    if target == Status.PENDING and note is not None:
        if not isinstance(note, str) or not note.strip() or len(note.strip()) > 4000:
            raise ValueError('Invalid completion note')
        note = note.strip()
        allowed[Status.OPEN, Status.PENDING] = issue.assignee
        allowed[Status.REVISION, Status.PENDING] = issue.assignee
    else:
        note = None
    required = allowed.get((issue.status,target))
    if required is None: raise ValueError('Invalid transition')
    if actor != required: raise PermissionError('Actor cannot perform transition')
    if target == Status.PENDING and (
            not (note or evidence_revision or evidence_attachment) or
            (evidence_revision and evidence_attachment) or evidence_revision == issue.revision_id):
        raise ValueError('Provide a completion note, corrected revision or supporting attachment')
    if target == Status.REVISION and not (rejection_reason or '').strip():
        raise ValueError('Rejection requires a reason')
    new = replace(issue,status=target,version=issue.version+1,
        evidence_revision=evidence_revision if target == Status.PENDING else issue.evidence_revision,
        rejection_reason=rejection_reason.strip() if target == Status.REVISION else None,
        evidence_attachment=evidence_attachment if target == Status.PENDING else issue.evidence_attachment)
    recipient = issue.reviewer if actor == issue.assignee else issue.assignee
    return new, Event(issue.id,new.version,actor,issue.status,target,recipient,new.evidence_revision,new.evidence_attachment,new.rejection_reason,note)
