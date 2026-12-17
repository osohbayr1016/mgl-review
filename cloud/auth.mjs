import { digest, hex, HttpError, readJson, require, unixNow } from './http.mjs';
import { embeddedSessionHash, erpWho, erpEnabled, erpFinish, erpRevoke } from './erp-auth.mjs';

const cookie = '__Host-mgl_review';
const sessionSeconds = 8 * 60 * 60;
const tokenPattern = /^[a-f0-9]{64}$/;
const accountPattern = /^[a-z0-9-]{1,40}$/;

function sessionToken(request) {
  const match = request.headers.get('Cookie')?.match(/(?:^|;\s*)__Host-mgl_review=([a-f0-9]{64})(?:;|$)/);
  return match?.[1];
}

function cookieValue(value, seconds) {
  return `${cookie}=${value}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=${seconds}`;
}

export async function who(db, request, env, includeDirectory) {
  const authorization = request.headers.get('Authorization');
  if (authorization === null) return whoByHash(db, request, env, await sessionHash(request), includeDirectory);
  const match = /^Bearer ([1-9][0-9]{0,14})\.([a-f0-9]{64})$/.exec(authorization);
  require(match && erpEnabled(env), 401, 'Sign in required');
  const [, project, token] = match;
  const actor = await whoByHash(db, request, env, await embeddedSessionHash(project, token), includeDirectory);
  const key = 'mgl:' + project;
  require(Object.hasOwn(actor.projects, key), 403, 'Project unavailable');
  const members = actor.projects[key];
  return { ...actor, embedProject: key, projects: { [key]: members }, projectNames: { [key]: actor.projectNames[key] },
    employees: actor.employees.filter(person => members.includes(person.id)) };
}

export async function sessionHash(request) {
  const token = sessionToken(request);
  require(token, 401, 'Sign in required');
  return digest(token);
}

export async function whoByHash(db, request, env, hash, includeDirectory) {
  const stamp = unixNow();
  const erp = erpEnabled(env);
  const actor = await db.prepare(`SELECT a.id,a.name,a.role FROM accounts a JOIN sessions s ON s.actor=a.id
    WHERE s.hash=? AND s.expires>? AND s.erp=? AND (s.erp=1 OR a.expires>?)`).bind(hash, stamp, Number(erp), stamp).first();
  require(actor, 401, 'Sign in required');
  return erp ? erpWho(request, env, hash, actor.id, includeDirectory) : actor;
}

export const finish = (db, request, env) => erpFinish(db, request, env, cookieValue, sessionToken(request));

export async function login(db, request) {
  const body = await readJson(request);
  const stamp = unixNow();
  const window = Math.floor(stamp / 600);
  const fingerprint = await digest(request.headers.get('CF-Connecting-IP') || 'local');
  const attempt = await db.prepare(`INSERT INTO login_windows(fingerprint,window,attempts) VALUES(?,?,1)
    ON CONFLICT(fingerprint) DO UPDATE SET attempts=CASE WHEN excluded.window=window THEN MIN(attempts+1,13) ELSE 1 END,
    window=excluded.window RETURNING attempts`).bind(fingerprint, window).first('attempts');
  if (attempt > 12) throw new HttpError(429, 'Too many sign-in attempts', { 'Retry-After': String(600 - stamp % 600) });
  require(typeof body.id === 'string' && accountPattern.test(body.id) && typeof body.token === 'string' && tokenPattern.test(body.token), 401, 'Invalid sign-in');
  const actor = await db.prepare('SELECT id,name,role,expires FROM accounts WHERE id=? AND token_hash=? AND expires>?')
    .bind(body.id, await digest(body.token), stamp).first();
  require(actor, 401, 'Invalid sign-in');
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  const ttl = Math.min(sessionSeconds, actor.expires - stamp);
  const previous = sessionToken(request);
  const statements = [
    db.prepare('DELETE FROM login_windows WHERE window < ?').bind(window - 6),
    db.prepare('DELETE FROM sessions WHERE expires <= ?').bind(stamp),
    db.prepare('INSERT INTO sessions(hash,actor,expires) VALUES(?,?,?)').bind(await digest(token), actor.id, stamp + ttl)
  ];
  if (previous) statements.push(db.prepare('DELETE FROM sessions WHERE hash=?').bind(await digest(previous)));
  await db.batch(statements);
  return Response.json({ id: actor.id, name: actor.name, role: actor.role }, { headers: { 'Set-Cookie': cookieValue(token, ttl) } });
}

export async function logout(db, request, env) {
  const token = sessionToken(request);
  if (token) {
    const hash = await digest(token);
    await db.prepare('DELETE FROM sessions WHERE hash=?').bind(hash).run();
    if (erpEnabled(env)) await erpRevoke(env, hash);
  }
  return Response.json({ ok: true }, { headers: { 'Set-Cookie': cookieValue('', 0) } });
}
