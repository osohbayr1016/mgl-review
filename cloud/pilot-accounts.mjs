import { randomBytes, createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const accounts = [
  { id: 'reviewer', name: 'Test Reviewer', role: 'reviewer' },
  { id: 'architect', name: 'Test Architect', role: 'employee' },
  { id: 'observer', name: 'Test Observer', role: 'employee' }
].map(account => ({ ...account, token: randomBytes(32).toString('hex') }));
const expires = Math.floor(Date.now() / 1000) + 14 * 24 * 60 * 60;
const directory = new URL('.wrangler/', import.meta.url);
await mkdir(directory, { recursive: true });
const credentials = new URL('accounts.local.json', directory);
const sql = new URL('pilot-accounts.sql', directory);
const values = accounts.map(({ id, name, role, token }) => {
  const hash = createHash('sha256').update(token).digest('hex');
  return `('${id}','${name}','${role}','${hash}',${expires})`;
});
await writeFile(credentials, JSON.stringify({ expires: new Date(expires * 1000).toISOString(), accounts }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
await writeFile(sql, `INSERT INTO accounts(id,name,role,token_hash,expires) VALUES\n${values.join(',\n')}\nON CONFLICT(id) DO NOTHING;\n`, { flag: 'wx' });
console.log(`Generated credentials in ${fileURLToPath(credentials)}. Expiry ${new Date(expires * 1000).toISOString()}.`);
