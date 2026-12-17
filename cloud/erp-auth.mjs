import { digest, hex, HttpError, idPattern, readJson, require, unixNow } from './http.mjs';

const flowCookie = '__Host-mgl_review_flow';
const codePattern = /^[a-f0-9]{64}$/;
export const erpOrigin = 'https://mgl-design-system.pages.dev';
export const erpProjectPattern = /^[1-9][0-9]{0,14}$/;
const erpConnect = erpOrigin + '/review/connect';
const stateSeconds = 15 * 60;

function flow(value, seconds) {
  return `${flowCookie}=${value}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=${seconds}`;
}

const nonce = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const clientIP = request => request.headers.get('CF-Connecting-IP') || 'unknown';

export function erpEnabled(env) {
  return env.AUTH_MODE === 'erp';
}

function binding(env) {
  require(env.ERP_AUTH, 503, 'ERP authentication is unavailable');
  return env.ERP_AUTH;
}

function verify(result) {
  if (result?.status === 200) return result;
  if (result?.status === 401) throw new HttpError(401, 'Sign in again with MGL ERP');
  if (result?.status === 403) throw new HttpError(403, 'MGL ERP denied access from this network');
  throw new HttpError(503, 'ERP authentication is temporarily unavailable');
}

export async function erpStart(url) {
  const verifier = nonce();
  const issue = url.searchParams.get('issue') || '';
  const document = url.searchParams.get('document') || '';
  const folder = url.searchParams.get('folder') || '';
  const project = url.searchParams.get('project') || '';
  const challenge = await digest(verifier);
  const destination = new URL(erpConnect);
  destination.searchParams.set('challenge', challenge);
  const target = idPattern.test(document) ? '.' + document
    : idPattern.test(folder) ? '.f-' + folder : erpProjectPattern.test(project) ? '.p-' + project : '';
  return new Response(null, { status: 303, headers: { Location: destination.href,
    'Set-Cookie': flow(`${verifier}.${idPattern.test(issue) ? issue : ''}${target}`, stateSeconds) } });
}

export function syncEmployees(db, employees) {
  return db.prepare(`WITH directory AS (
      SELECT json_extract(value,'$.id') AS id, json_extract(value,'$.name') AS name,
        json_extract(value,'$.role') AS role FROM json_each(?)
    )
    INSERT INTO accounts(id,name,role,token_hash,expires)
    SELECT id,name,role,'erp:'||id,0 FROM directory WHERE true
    ON CONFLICT(id) DO UPDATE SET name=excluded.name,role=excluded.role WHERE accounts.token_hash=excluded.token_hash`)
    .bind(JSON.stringify(employees));
}

export const syncEmployee = (db, employee) => syncEmployees(db, [employee]);

export async function erpFinish(db, request, env, sessionCookie, previousToken) {
  const { code } = await readJson(request);
  const cookie = request.headers.get('Cookie')?.match(/(?:^|;\s*)__Host-mgl_review_flow=([a-f0-9]{64})\.([a-f0-9]{32})?(?:\.((?:f-)?[a-f0-9]{32}|p-[1-9][0-9]{0,14}))?(?:;|$)/);
  require(typeof code === 'string' && codePattern.test(code) && cookie, 401, 'ERP sign-in expired. Start again.');
  const token = nonce();
  const hash = await digest(token);
  const service = binding(env);
  const { user, expires } = verify(await service.exchange(code, await digest(cookie[1]), hash, clientIP(request)));
  const stamp = unixNow();
  require(expires > stamp, 401, 'ERP sign-in expired. Start again.');
  const queries = [syncEmployee(db, user), db.prepare('DELETE FROM sessions WHERE expires<=?').bind(stamp),
    db.prepare('INSERT INTO sessions(hash,actor,expires,erp) VALUES(?,?,?,1)').bind(hash, user.id, expires)];
  const previous = previousToken ? await digest(previousToken) : null;
  if (previous) queries.push(db.prepare('DELETE FROM sessions WHERE hash=?').bind(previous));
  try { await db.batch(queries); }
  catch (error) {
    await service.revoke(hash).catch(() => {});
    throw error;
  }
  if (previous) await service.revoke(previous).catch(() => {});
  const headers = new Headers();
  headers.append('Set-Cookie', sessionCookie(token, expires - stamp));
  headers.append('Set-Cookie', flow('', 0));
  const target = cookie[3] ?? '';
  let path = '/';
  if (target.startsWith('p-')) path = '/erp-projects/' + target.slice(2);
  else if (target.startsWith('f-')) path = '/folders/' + target.slice(2);
  else if (target) path = '/projects/' + target;
  return Response.json({ path: path + (cookie[2] ? `?issue=${cookie[2]}` : '') }, { headers });
}

export const embeddedSessionHash = (project, token) => digest(`review-embed:${project}:${token}`);

export async function authorizeEmbed(db, request, env) {
  const { code, project, verifier } = await readJson(request);
  require(typeof project === 'string' && erpProjectPattern.test(project) &&
    typeof code === 'string' && codePattern.test(code) && typeof verifier === 'string' && codePattern.test(verifier),
  400, 'Invalid project connection');
  const token = nonce(), hash = await embeddedSessionHash(project, token);
  const challenge = await digest(`review-embed:${project}:${verifier}`);
  const service = binding(env);
  const { user, expires } = verify(await service.exchange(code, challenge, hash, clientIP(request)));
  try {
    const actor = await erpWho(request, env, hash, user.id, false);
    require(Object.hasOwn(actor.projects, 'mgl:' + project), 403, 'Project unavailable');
    const stamp = unixNow();
    require(expires > stamp, 401, 'Sign in again with MGL ERP');
    await db.batch([syncEmployee(db, user), db.prepare('DELETE FROM sessions WHERE expires<=?').bind(stamp),
      db.prepare('INSERT INTO sessions(hash,actor,expires,erp) VALUES(?,?,?,1)').bind(hash, user.id, expires)]);
  } catch (error) {
    await service.revoke(hash).catch(() => {});
    throw error;
  }
  return Response.json({ token: project + '.' + token });
}

export async function erpWho(request, env, hash, actorId, includeDirectory) {
  const result = verify(await binding(env).inspect(hash, clientIP(request), includeDirectory));
  require(result.user.id === actorId, 401, 'ERP session identity changed');
  const employees = result.employees.map(({ id, name, role, correctionOnly, management }) =>
    ({ id, name, role, ...(correctionOnly === true ? { correctionOnly } : {}), ...(management === true ? { management } : {}) }));
  const projectNames = Object.fromEntries(result.projects.map(project => [project.id, project.name]));
  const projects = Object.fromEntries(result.projects.map(project => [project.id,
    result.employees.filter(person => !project.pending || person.pending).map(person => person.id)]));
  return { id: result.user.id, name: result.user.name, role: result.user.role, employees, projects, projectNames,
    ...(result.user.correctionOnly === true ? { correctionOnly: true } : {}) };
}

export async function erpRevoke(env, hash) {
  if (env.ERP_AUTH) await env.ERP_AUTH.revoke(hash).catch(() => {});
}
