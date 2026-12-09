"""Generate a private local pilot account config; never overwrite existing accounts."""
import json, os, secrets
from pathlib import Path
p=Path('accounts.local.json')
accounts={k:{'name':name,'role':role,'token':secrets.token_urlsafe(32)} for k,name,role in [('ceo','Local reviewer','reviewer'),('architect','Local architect','employee')]}
fd=os.open(p,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
with os.fdopen(fd,'w') as f:json.dump(accounts,f,indent=2)
print('Created accounts.local.json. Read your tokens from that file. Do not commit it.')
