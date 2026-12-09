"""Run once from the project root: python -m scripts.deliver_erp.
Production scheduler must call this with bounded retries, monitoring, and a lease.
No credentials are included in this repository.
"""
import json,os
from pathlib import Path
from contextlib import closing
from review.erp import ERPBridge,deliver_pending
from review.service import ReviewService

def main():
    bridge=ERPBridge(os.environ['MGL_ERP_BRIDGE_URL'],os.environ['MGL_ERP_BRIDGE_SECRET'])
    path=Path(os.environ.get('MGL_REVIEW_DATA','local-data'))/'review.sqlite'
    if not path.exists():raise SystemExit('Review database not found')
    with closing(ReviewService(path)) as service:
        result=deliver_pending(service,bridge,os.environ['MGL_REVIEW_ORIGIN'])
    print(json.dumps(result))
    return int(result['failed']>0)
if __name__=='__main__':raise SystemExit(main())
