import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import worker from './worker.mjs';
import { digest } from './http.mjs';
import { deliverNotice, retryNotices } from './erp-notices.mjs';
import { erpTasks, uploadInput, uploadStatements } from './review.mjs';
import { publishedBatchUpload } from './upload-keys.mjs';

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  for (const name of ['0001_review.sql', '0002_erp_auth.sql', '0003_pdf_uploads.sql', '0004_erp_notices.sql',
    '0005_native_raster_pages.sql', '0006_prepared_pdf_pages.sql', '0007_deleted_markups.sql', '0008_review_folders.sql',
    '0009_batch_document_uploads.sql', '0010_review_layers.sql', '0011_catalog_deletions.sql', '0012_issue_revit.sql',
    '0013_reactions.sql', '0014_shared_markups.sql', '0015_sheet_reviews.sql', '0016_sheet_names.sql', '0017_correction_numbers.sql',
    '0018_comment_mentions.sql', '0019_catalog_moves.sql', '0020_folder_renames.sql', '0021_comment_changes.sql', '0022_document_renames.sql']) {
    sqlite.exec(readFileSync(new URL(`./migrations/${name}`, import.meta.url), 'utf8'));
  }
  sqlite.exec("INSERT INTO accounts VALUES('reviewer','Pilot','reviewer','unused',9999999999)");
  const prepare = sql => {
    const statement = sqlite.prepare(sql);
    const bound = (...params) => ({
      bind: (...values) => bound(...values),
      first: async column => {
        const row = statement.get(...params);
        return (column ? row?.[column] : row) ?? null;
      },
      all: async () => ({ success: true, results: statement.all(...params) }),
      run: async () => ({ meta: statement.run(...params) }),
      execute: () => {
        const result = statement.all(...params);
        return { success: true, results: result };
      }
    });
    return bound();
  };
  const db = { prepare, batch: async statements => {
    sqlite.exec('BEGIN');
    try {
      const results = statements.map(statement => statement.execute());
      sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }
  } };
  const user = { id: 'mgl:5', name: 'ERP reviewer', role: 'reviewer', pending: true };
  const engineer = { id: 'mgl:6', name: 'Engineer', role: 'employee', pending: true };
  const architect = { id: 'mgl:7', name: 'Architect', role: 'employee', pending: false };
  const admin = { id: 'mgl:8', name: 'ERP administrator', role: 'reviewer', pending: true };
  const restricted = { id: 'mgl:10', name: 'ERP worker', role: 'employee', pending: false, correctionOnly: true };
  const activeProject = { id: 'mgl:11', name: 'Active Project', pending: false };
  const project = { id: 'mgl:9', name: 'Test Project', pending: true };
  let active = true;
  let projectAccess = true;
  let engineerActive = true;
  let challenge;
  let grant;
  let employeeGrant;
  let adminGrant;
  let restrictedGrant;
  let adminHasProject = true;
  const env = {
    DB: { withSession: () => db }, FILES: { list: async () => ({ objects: [] }) },
    PRODUCTION_HOST: 'mgl-review.pages.dev', AUTH_MODE: 'erp',
    ERP_AUTH: {
      health: async () => true,
      exchange: async (code, proof, session) => {
        if (grant || code !== '6'.repeat(64) || challenge !== proof) return { status: 401 };
        grant = session;
        return { status: 200, user, expires: Math.floor(Date.now() / 1000) + 1000 };
      },
      inspect: async (session, _ip, directory) => {
        const employees = directory ? [user, ...(engineerActive ? [engineer] : []), architect, admin,
          ...(restrictedGrant ? [restricted] : [])] : [];
        const projects = projectAccess ? [project, ...(restrictedGrant ? [activeProject] : [])] : [];
        if (session === restrictedGrant) return { status: 200, user: restricted, projects: [activeProject], employees };
        if (session === adminGrant) {
          return { status: 200, user: admin, projects: adminHasProject ? [project] : [], employees };
        }
        if (session === employeeGrant && engineerActive) return { status: 200, user: engineer, projects, employees };
        if (!active || session !== grant) return { status: 401 };
        return { status: 200, user, projects, employees };
      },
      deliverNotice: async () => 'accepted',
      revoke: async () => { active = false; }
    }
  };
  const request = async (path, init) => {
    const pending = [];
    const response = await worker.fetch(new Request(`https://mgl-review.pages.dev${path}`, init), env, { waitUntil: promise => pending.push(promise) });
    await Promise.all(pending);
    return response;
  };
  const signInEngineer = async () => {
    const token = '2'.repeat(64);
    employeeGrant = await digest(token);
    sqlite.prepare("INSERT INTO accounts VALUES('mgl:6','Old engineer name','employee','erp:mgl:6',0)").run();
    sqlite.prepare("INSERT INTO sessions VALUES(?,'mgl:6',9999999999,1)").run(employeeGrant);
    return { Cookie: `__Host-mgl_review=${token}` };
  };
  const signInAdmin = async () => {
    const token = '8'.repeat(64);
    adminGrant = await digest(token);
    sqlite.prepare("INSERT INTO accounts VALUES('mgl:8','ERP administrator','reviewer','erp:mgl:8',0)").run();
    sqlite.prepare("INSERT INTO sessions VALUES(?,'mgl:8',9999999999,1)").run(adminGrant);
    return { Cookie: `__Host-mgl_review=${token}` };
  };
  const signInRestricted = async () => {
    const token = '1'.repeat(64);
    restrictedGrant = await digest(token);
    sqlite.prepare("INSERT INTO accounts VALUES(?,'ERP worker','employee',?,0)").run(restricted.id, 'erp:' + restricted.id);
    sqlite.prepare('INSERT INTO sessions VALUES(?,?,9999999999,1)').run(restrictedGrant, restricted.id);
    return { Cookie: `__Host-mgl_review=${token}` };
  };
  return { db, sqlite, env, request, signInEngineer, signInAdmin, signInRestricted, revokeAdminProject: () => { adminHasProject = false; }, setChallenge: value => { challenge = value; },
    removeProject: () => { projectAccess = false; }, deactivateEngineer: () => { engineerActive = false; } };
}

test('a committed ERP assignment queues a durable notice and deduplicates retries', async () => {
  const { db, sqlite } = fixture();
  try {
    const issue = 'a'.repeat(32);
    sqlite.exec(`INSERT INTO accounts VALUES('mgl:6','Architect','employee','fixture',9999999999);
      INSERT INTO documents VALUES('drawing','Plan','reviewer');
      INSERT INTO document_projects VALUES('drawing','mgl:9');
      INSERT INTO members VALUES('drawing','mgl:6');
      INSERT INTO assets VALUES('original','reviewer',12,1,'2026-12-09');
      INSERT INTO revisions VALUES('rev','drawing','reviewer','original','hash',3,'2026-12-09');`);
    sqlite.prepare(`INSERT INTO issues(id,document_id,revision_id,page,instruction,shape,assignee,reviewer,priority,status,version,event)
      VALUES(?,'drawing','rev',2,'Check','{}','mgl:6','reviewer','normal','open',0,?)`)
      .run(issue, JSON.stringify({ recipient: 'mgl:6', actor: 'reviewer', after: 'open' }));
    await assert.rejects(deliverNotice(db, { deliverNotice: async () => { throw Error('Offline'); } }, issue, 0), /Offline/);
    assert.equal(sqlite.prepare('SELECT attempts FROM erp_notices').get().attempts, 1);
    sqlite.exec('UPDATE erp_notices SET next_attempt=0');
    const sent = [];
    const service = { deliverNotice: async notice => { sent.push(notice); return 'accepted'; } };
    await Promise.all([retryNotices(db, service), retryNotices(db, service)]);
    assert.deepEqual(sent, [{ issue, version: 0, recipient: 'mgl:6', project: 'mgl:9', page: 2, status: 'open' }]);
    assert.equal(sqlite.prepare('SELECT outcome FROM erp_notices').get().outcome, 'accepted');
  } finally { sqlite.close(); }
});

test('browser-prepared sheets publish once per page and retain ERP authorization', async t => {
  const { sqlite, env, request, signInEngineer, removeProject } = fixture();
  t.after(() => sqlite.close());
  const headers = await signInEngineer();
  const revision = 'b'.repeat(32), drawing = 'c'.repeat(32);
  sqlite.exec(`INSERT INTO documents VALUES('${drawing}','Prepared plan','reviewer');
    INSERT INTO document_projects VALUES('${drawing}','mgl:9');
    INSERT INTO members VALUES('${drawing}','mgl:6');
    INSERT INTO assets VALUES('revisions/${revision}/original.pdf','reviewer',100,1,'2026-12-09');
    INSERT INTO revisions VALUES('${revision}','${drawing}','reviewer','revisions/${revision}/original.pdf','hash',3,'2026-12-09');`);
  const files = new Map();
  env.FILES.put = async (key, data) => files.set(key, data);
  env.FILES.get = async key => files.has(key) ? { size: files.get(key).length, body: files.get(key) } : null;
  env.FILES.head = async key => files.has(key) ? { size: files.get(key).length } : null;
  function mockPNG(width, height) {
    const png = new Uint8Array(33);
    const header = new DataView(png.buffer);
    [0x89504e47, 0x0d0a1a0a, 13, 0x49484452, width, height].forEach((n, i) => header.setUint32(i * 4, n));
    return png;
  }
  const prefix = `/api/revisions/${revision}`;
  const upload = (page, geometry, fitSize = [1600, 800], extra = {}) => {
    const data = new Uint8Array(70);
    new DataView(data.buffer).setUint32(0, 33);
    data.set(mockPNG(...fitSize), 4);
    data.set(mockPNG(192, 96), 37);
    return request(`${prefix}/prepared/${page}`, { method: 'PUT', body: data,
      headers: { ...headers, 'X-MGL-Review': '1', 'X-Review-Geometry': geometry, ...extra } });
  };
  const mongolian = JSON.stringify([800, 400, 2, { number: 'A-102', title: 'Давхрын байгуулалт' }])
    .replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  assert.equal((await upload(1, '[800,400,2,{"number":"A-101","title":"Floor plan"}]')).status, 200);
  // Dimensions must match the declared geometry exactly.
  assert.equal((await upload(2, '[800,400,2,null]', [1500, 800])).status, 422);
  assert.equal((await upload(2, 'not json')).status, 422);
  assert.equal((await upload(4, '[800,400,2,null]')).status, 404);
  // The request-protection header is required for every write.
  assert.equal((await upload(3, '[800,400,2,null]', undefined, { 'X-MGL-Review': '0' })).status, 403);
  const third = await (await upload(3, '[800,400,2,null]')).json();
  assert.deepEqual(third, { page: 3, prepared: 2, total: 3 });
  assert.equal(files.size, 4);
  let workspace = await (await request(`/api/documents/${drawing}/workspace`, { headers })).json();
  assert.equal(workspace.manifest.preparation_state, 'queued');
  assert.equal(workspace.manifest.preparation_bytes, 132);
  assert.deepEqual(workspace.manifest.prepared_pages, [[1, 800, 400, 2], [3, 800, 400, 2]]);
  assert.deepEqual(workspace.manifest.sheet_names, { 1: { number: 'A-101', title: 'Floor plan' } });
  const url = `${prefix}/prepared/1/fit.png`;
  const asset = await request(url, { headers });
  assert.equal(asset.status, 200);
  assert.equal(asset.headers.get('cache-control'), 'private, max-age=31536000, immutable');
  assert.equal(asset.headers.get('x-review-private-immutable'), null);
  assert.equal((await request(url, { headers, method: 'HEAD' })).status, 200);
  assert.equal((await request(`${prefix}/prepared/2/fit.png`, { headers })).status, 404);
  assert.equal((await request(url)).status, 401);
  assert.equal((await upload(2, mongolian)).status, 200);
  // A second browser preparing the same sheet changes nothing.
  assert.deepEqual(await (await upload(2, '[800,400,2,null]')).json(), { page: 2, prepared: 3, total: 3 });
  assert.equal(files.size, 6);
  const manifest = await (await request(`${prefix}/manifest`, { headers })).json();
  assert.equal(manifest.preparation_state, 'ready');
  assert.equal(manifest.preparation_bytes, 198);
  assert.deepEqual(manifest.sheet_names, { 1: { number: 'A-101', title: 'Floor plan' }, 2: { number: 'A-102', title: 'Давхрын байгуулалт' } });
  removeProject();
  assert.equal((await request(`${prefix}/manifest`, { headers })).status, 404);
  assert.equal((await request(url, { headers })).status, 404);
  assert.equal((await upload(1, '[800,400,2,null]')).status, 404);
});

test('browser-prepared sheets respect the per-revision preview storage limit', async t => {
  const { sqlite, env, request, signInEngineer } = fixture();
  t.after(() => sqlite.close());
  const headers = await signInEngineer();
  const revision = 'f'.repeat(32), drawing = 'e'.repeat(32);
  sqlite.exec(`INSERT INTO documents VALUES('${drawing}','Large drawing','reviewer');
    INSERT INTO document_projects VALUES('${drawing}','mgl:9');
    INSERT INTO members VALUES('${drawing}','mgl:6');
    INSERT INTO assets VALUES('revisions/${revision}/original.pdf','reviewer',100,1,'2026-12-09');
    INSERT INTO revisions VALUES('${revision}','${drawing}','reviewer','revisions/${revision}/original.pdf','hash',2,'2026-12-09');
    UPDATE review_preview_jobs SET stored_bytes=${256 * 1024 ** 2 - 50};`);
  env.FILES.put = async () => assert.fail('No storage write above the limit');
  const data = new Uint8Array(70);
  const view = new DataView(data.buffer);
  view.setUint32(0, 33);
  for (const [offset, width, height] of [[4, 1600, 800], [37, 192, 96]]) {
    [0x89504e47, 0x0d0a1a0a, 13, 0x49484452, width, height].forEach((n, i) => view.setUint32(offset + i * 4, n));
  }
  const response = await request(`/api/revisions/${revision}/prepared/1`, { method: 'PUT', body: data,
    headers: { ...headers, 'X-MGL-Review': '1', 'X-Review-Geometry': '[800,400,2,null]' } });
  assert.equal(response.status, 413);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM review_prepared_pages').get().n, 0);
});
test('ERP mode rejects pilot login, binds the handoff to the browser, and applies live project access', async () => {
  const { sqlite, request, setChallenge, removeProject } = fixture();
  const issue = 'a'.repeat(32);
  const headers = { 'X-MGL-Review': '1', 'Content-Type': 'application/json' };
  const body = JSON.stringify({ code: '6'.repeat(64) });
  try {
    assert.equal((await request('/api/login', { method: 'POST', headers, body: '{}' })).status, 404);
    assert.equal((await request('/api/auth/erp/callback', { method: 'POST', headers, body })).status, 401);
    const start = await request(`/api/auth/erp/start?issue=${issue}`);
    assert.equal(start.status, 303);
    assert.match(start.headers.get('set-cookie'), /Secure; HttpOnly; SameSite=Lax/);
    const destination = new URL(start.headers.get('location'));
    assert.equal(destination.origin, 'https://mgl-design-system.pages.dev');
    assert.equal(destination.pathname, '/review/connect');
    const flow = start.headers.get('set-cookie').split(';')[0];
    assert.equal(destination.searchParams.get('challenge'), await digest(flow.split('=')[1].split('.')[0]));
    setChallenge(destination.searchParams.get('challenge'));
    const finish = await request('/api/auth/erp/callback', { method: 'POST', body, headers: { ...headers, Cookie: flow } });
    assert.equal(finish.status, 200);
    assert.deepEqual(await finish.json(), { path: `/?issue=${issue}` });
    const [session] = finish.headers.getSetCookie();
    assert.match(session, /Secure; HttpOnly; SameSite=Strict/);
    const signedIn = { ...headers, Cookie: session.split(';')[0] };
    assert.equal((await request('/api/auth/erp/callback', { method: 'POST', body, headers: { ...headers, Cookie: flow } })).status, 401);

    const doc = 'b'.repeat(32);
    const old = 'c'.repeat(32);
    const add = sqlite.prepare('INSERT INTO documents VALUES(?,?,?)');
    add.run(doc, 'ERP drawing', 'mgl:5');
    add.run(old, 'Pilot drawing', 'reviewer');
    sqlite.prepare('INSERT INTO document_projects VALUES(?,?)').run(doc, 'mgl:9');
    const membership = sqlite.prepare('INSERT INTO members VALUES(?,?)');
    membership.run(doc, 'mgl:5');
    membership.run(old, 'mgl:5');
    const profile = await (await request('/api/bootstrap', { headers: signedIn })).json();
    assert.equal(profile.me.projectNames['mgl:9'], 'Test Project');
    assert.deepEqual(profile.documents.map(drawing => drawing.id), [doc]);
    assert.equal((await request(`/api/documents/${old}/members`, { headers: signedIn })).status, 404);
    assert.equal((await request(`/api/documents/${doc}/members`, { headers: signedIn })).status, 200);
    removeProject();
    assert.equal((await request(`/api/documents/${doc}/members`, { headers: signedIn })).status, 404);
    assert.equal((await request('/api/logout', { method: 'POST', headers: signedIn })).status, 200);
    assert.equal((await request('/api/bootstrap', { headers: signedIn })).status, 401);
  } finally { sqlite.close(); }
});

test('PDF catalog opens only the requested authorized drawing and ERP returns to that path', async t => {
  const { sqlite, request, setChallenge, removeProject } = fixture();
  t.after(() => sqlite.close());
  const [first, second, hidden, issue, revision, latest] = 'abcdef'.split('').map(letter => letter.repeat(32));
  const start = await request(`/api/auth/erp/start?document=${second}&issue=${issue}`);
  setChallenge(new URL(start.headers.get('location')).searchParams.get('challenge'));
  const finish = await request('/api/auth/erp/callback', { method: 'POST',
    headers: { 'X-MGL-Review': '1', 'Content-Type': 'application/json', Cookie: start.headers.get('set-cookie').split(';')[0] },
    body: JSON.stringify({ code: '6'.repeat(64) }) });
  assert.equal(finish.status, 200);
  assert.deepEqual(await finish.json(), { path: `/projects/${second}?issue=${issue}` });
  const headers = { Cookie: finish.headers.getSetCookie()[0].split(';')[0] };
  sqlite.exec(`INSERT INTO documents VALUES ('${first}','First','mgl:5'),('${second}','Second','mgl:5'),('${hidden}','Hidden','mgl:5');
    INSERT INTO document_projects VALUES ('${first}','mgl:9'),('${second}','mgl:9'),('${hidden}','mgl:9');
    INSERT INTO members VALUES ('${first}','mgl:5'),('${second}','mgl:5');
    INSERT INTO assets VALUES ('old.pdf','mgl:5',100,1,'2026-12-10'),('latest.pdf','mgl:5',100,1,'2026-12-11');
    INSERT INTO revisions VALUES ('${revision}','${second}','mgl:5','old.pdf','hash',2,'2026-12-10'),
      ('${latest}','${second}','mgl:5','latest.pdf','hash',3,'2026-12-11');
    INSERT INTO issues(id,document_id,revision_id,page,instruction,shape,assignee,reviewer,priority,status,version,event)
      VALUES ('${issue}','${second}','${revision}',2,'Move door','{"kind":"pin","points":[{"x":0.5,"y":0.5}]}','reviewer','mgl:5','normal','open',0,
        json_object('recipient','reviewer','actor','mgl:5','after','open'));`);
  const get = async suffix => {
    const response = await request('/api/bootstrap' + suffix, { headers });
    assert.equal(response.status, 200);
    return response.json();
  };
  const catalog = await get('');
  assert.deepEqual(catalog.documents.map(item => item.id), [first, second]);
  assert.equal(catalog.workspace, undefined);
  const drawing = await get('?open=1&document=' + second);
  assert.equal(drawing.documentId, second);
  assert.equal(drawing.workspace.revision, latest);
  for (const query of [`?open=1&document=${second}&issue=${issue}`, `?open=1&issue=${issue}`]) {
    const exact = await get(query);
    assert.equal(exact.documentId, second);
    assert.equal(exact.workspace.revision, revision);
    assert.equal(exact.linked.page, 2);
  }
  const denied = await get(`?open=1&document=${hidden}&issue=${issue}`);
  assert.equal(denied.workspace, undefined);
  assert.equal(denied.linked.error, 'Correction not found');
  removeProject();
  assert.equal((await get('?open=1&document=' + second)).workspace, undefined);
});

test('folder creation, listing and markups preserve ERP scope and drawing membership', async t => {
  const { sqlite, request, setChallenge, signInEngineer, removeProject } = fixture();
  t.after(() => sqlite.close());
  const [folder, shared, privateDoc, sharedRevision, privateRevision, correction, privateCorrection] =
    [...'1234567'].map(letter => letter.repeat(32));
  const start = await request('/api/auth/erp/start?folder=' + folder);
  setChallenge(new URL(start.headers.get('location')).searchParams.get('challenge'));
  const write = { 'X-MGL-Review': '1', 'Content-Type': 'application/json' };
  const finish = await request('/api/auth/erp/callback', { method:'POST',
    headers:{ ...write, Cookie:start.headers.get('set-cookie').split(';')[0] },
    body:JSON.stringify({ code:'6'.repeat(64) }) });
  assert.equal(finish.status, 200);
  assert.deepEqual(await finish.json(), { path:'/folders/' + folder });
  const reviewer = { ...write, Cookie:finish.headers.getSetCookie()[0].split(';')[0] };
  const employee = { ...write, ...await signInEngineer() };
  const create = (headers, project='mgl:9') => request('/api/folders', { method:'POST', headers,
    body:JSON.stringify({ id:folder, title:'Issue for construction', project }) });
  const bootstrap = async headers => (await request('/api/bootstrap', { headers })).json();
  const markups = (headers, doc) => request(`/api/documents/${doc}/issues`, { headers });
  assert.equal((await create(employee)).status, 403);
  assert.equal((await create(reviewer,'mgl:17')).status, 403);
  assert.equal((await create(reviewer)).status, 200);
  assert.equal((await create(reviewer)).status, 200);
  assert.equal((await bootstrap(reviewer)).folders.length, 1);
  assert.deepEqual((await bootstrap(employee)).folders, []);
  sqlite.exec(`INSERT INTO documents VALUES ('${shared}','Roof','mgl:5'),('${privateDoc}','Floor','mgl:5');
    INSERT INTO document_projects VALUES ('${shared}','mgl:9'),('${privateDoc}','mgl:9');
    INSERT INTO folder_documents VALUES ('${shared}','${folder}','shared'),('${privateDoc}','${folder}','private');
    INSERT INTO members VALUES ('${shared}','mgl:5'),('${shared}','mgl:6'),('${privateDoc}','mgl:5');
    INSERT INTO assets VALUES ('roof.pdf','mgl:5',101,1,'2026-12-11'),('floor.pdf','mgl:5',101,1,'2026-12-11');
    INSERT INTO revisions VALUES ('${sharedRevision}','${shared}','mgl:5','roof.pdf','hash',1,'2026-12-11'),
      ('${privateRevision}','${privateDoc}','mgl:5','floor.pdf','hash',1,'2026-12-11');`);
  for (const [id, document, revision] of [[correction,shared,sharedRevision],[privateCorrection,privateDoc,privateRevision]]) {
    sqlite.prepare(`INSERT INTO issues(id,document_id,revision_id,page,instruction,shape,assignee,reviewer,priority,status,version,event)
      VALUES (?,?,?,1,'Check roof','{"kind":"pin","points":[{"x":0.5,"y":0.5}]}','mgl:6','mgl:5','normal','open',0,
        json_object('recipient','mgl:6','actor','mgl:5','after','open'))`).run(id,document,revision);
  }
  const index = await bootstrap(employee);
  assert.deepEqual(index.folders.map(item => item.id), [folder]);
  assert.deepEqual(index.documents.map(item => [item.id,item.folder_id]), [[shared,folder]]);
  assert.deepEqual((await (await markups(employee,shared)).json()).map(item => item.id), [correction]);
  assert.equal((await markups(employee,privateDoc)).status, 404);
  assert.deepEqual((await (await markups(reviewer,privateDoc)).json()).map(item => item.id), [privateCorrection]);
  const upload = (headers, project) => request(`/api/pdf-uploads?title=Roof&project=${project}&folder=${folder}&entry=${'8'.repeat(32)}`,
    { method:'POST', headers, body:JSON.stringify({ id:'8'.repeat(32), bytes:101, pages:1, fileKey:'9'.repeat(64) }) });
  assert.equal((await upload(reviewer,'mgl:17')).status, 400);
  assert.equal((await upload(employee,'mgl:9')).status, 404);
  const remove = (group,id,headers,version) => request('/api/'+group+'/'+id,{
    method:'DELETE',headers,body:JSON.stringify({version}) });
  const folderVersion = index.folders[0].version;
  assert.equal((await remove('folders',folder,employee,folderVersion)).status,403);
  assert.equal((await remove('folders',folder,reviewer,0)).status,409);
  assert.equal((await remove('folders',folder,reviewer,folderVersion)).status,200);
  assert.equal((await upload(reviewer,'mgl:9')).status,404);
  assert.equal((await create(reviewer)).status,409);
  assert.deepEqual((await bootstrap(reviewer)).folders,[]);
  assert.deepEqual((await bootstrap(employee)).documents.map(d=>[d.id,d.folder_id]),[[shared,null]]);
  assert.throws(()=>sqlite.prepare("INSERT INTO folder_documents VALUES ('late',?,'late')").run(folder),/Catalog item deleted/);
  const version=index.documents[0].version;
  assert.equal((await remove('documents',shared,employee,version)).status,403);
  assert.equal((await remove('documents',shared,reviewer,version-1)).status,409);
  assert.equal((await remove('documents',shared,reviewer,version)).status,200);
  assert.deepEqual((await bootstrap(employee)).documents,[]);
  assert.deepEqual((await bootstrap(reviewer)).documents.map(d=>d.id),[privateDoc]);
  for(const path of [`documents/${shared}/workspace`,`documents/${shared}/changes`,`issues/${correction}`,
    `revisions/${sharedRevision}/original`,`revisions/${sharedRevision}/prepared/1/fit.png`]){
    assert.equal((await request('/api/'+path,{headers:reviewer})).status,404);
  }
  for(const path of ['notifications','my-work','my-work?history=1']){
    assert.deepEqual(await (await request('/api/'+path,{headers:employee})).json(),[]);
  }
  assert.equal(sqlite.prepare('SELECT outcome FROM erp_notices WHERE issue=?').get(correction).outcome,'skipped');
  assert.equal(sqlite.prepare('SELECT actor FROM deleted_documents WHERE doc=?').get(shared).actor,'mgl:5');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM revisions').get().n,2);
  assert.throws(()=>sqlite.prepare("INSERT INTO comments VALUES('late',?,'mgl:6','late','now')").run(correction),/Catalog item deleted/);
  removeProject();
  assert.deepEqual((await bootstrap(employee)).folders, []);
  assert.equal((await markups(employee,shared)).status, 404);
  assert.equal((await upload(reviewer,'mgl:9')).status, 404);
});

test('only the current project reviewer who owns a folder can rename it, preserving its links and history', async t => {
  const { sqlite, request, signInAdmin, signInEngineer, revokeAdminProject } = fixture();
  t.after(() => sqlite.close());
  const write = { 'X-MGL-Review':'1', 'Content-Type':'application/json' };
  const owner = { ...write, ...await signInAdmin() }, peer = { ...write, ...await signInEngineer() };
  const [id,other,foreign,doc] = [...'abcd'].map(c=>c.repeat(32));
  sqlite.exec(`INSERT INTO review_folders VALUES
    ('${id}','Plans','mgl:8','mgl:9','today'),('${other}','Other','reviewer','mgl:9','today'),
    ('${foreign}','Foreign','mgl:8','mgl:19','today');`);
  const list = async (headers=owner) => (await request('/api/bootstrap',{headers})).json();
  const rename = (title,version,headers=owner,folder=id) => request('/api/folders/'+folder,{
    method:'PATCH',headers,body:JSON.stringify({title,version,project:'mgl:19',owner:'mgl:6'}) });
  const remove = version => request('/api/folders/'+id,{method:'DELETE',headers:owner,body:JSON.stringify({version})});
  assert.equal((await rename('Test',0,write)).status,401);
  assert.equal((await rename('Test',0,owner,other)).status,409);
  assert.equal((await rename('Test',0,owner,foreign)).status,409);
  for (const value of ['  ', 'a'.repeat(161), null, 12]) assert.equal((await rename(value,0)).status,400);
  for (const v of [-1,0.5,'0',undefined]) assert.equal((await rename('Test',v)).status,400);
  const empty = await rename('  Архитектур  ',0);
  assert.equal(empty.status,200);
  assert.deepEqual(await empty.json(),{id,title:'Архитектур',version:1});
  assert.deepEqual((await list(peer)).folders,[]);
  sqlite.exec(`INSERT INTO documents VALUES ('${doc}','Roof','reviewer');
    INSERT INTO document_projects VALUES ('${doc}','mgl:9');
    INSERT INTO members VALUES ('${doc}','mgl:8'),('${doc}','mgl:6');
    INSERT INTO folder_documents VALUES ('${doc}','${id}','receipt');`);
  assert.equal((await rename('Stale after upload',1)).status,409);
  const before = await list(peer), version = before.folders[0].version;
  assert.equal((await rename('Test',version,peer)).status,403);
  const saved = await rename('Roof plans',version);
  assert.deepEqual(await saved.json(),{id,title:'Roof plans',version:version+1});
  assert.equal((await rename('Stale',version)).status,409);
  assert.equal((await remove(version)).status,409);
  const after = await list(peer);
  assert.deepEqual(after.folders,[{id,title:'Roof plans',owner:'mgl:8',owner_name:'ERP administrator',erp_project:'mgl:9',
    created:'today',modified:'today',version:version+1}]);
  assert.deepEqual(after.documents,before.documents);
  assert.equal(sqlite.prepare('SELECT upload_key FROM folder_documents WHERE folder=?').get(id).upload_key,'receipt');
  assert.equal((await remove(version+1)).status,200);
  assert.equal((await rename('Deleted',version+1)).status,409);
  assert.deepEqual(sqlite.prepare('SELECT * FROM folder_renames ORDER BY version').all()
    .map(row=>[row.actor,row.old_title,row.title]),[['mgl:8','Plans','Архитектур'],['mgl:8','Архитектур','Roof plans']]);
  const remaining='e'.repeat(32);
  assert.equal((await request('/api/folders',{method:'POST',headers:owner,
    body:JSON.stringify({id:remaining,title:'Remaining',project:'mgl:9'})})).status,200);
  revokeAdminProject();
  assert.equal((await rename('Revoked',0,owner,remaining)).status,409);
});

test('a reviewer can file shared PDFs together without acquiring ownership or changing upload receipts', async t => {
  const { sqlite, request, signInAdmin, signInEngineer, revokeAdminProject } = fixture();
  t.after(() => sqlite.close());
  const write = { 'X-MGL-Review':'1', 'Content-Type':'application/json' };
  const admin = { ...write, ...await signInAdmin() }, peer = { ...write, ...await signInEngineer() };
  const [a,b,privateDoc,first,second,foreign,other] = [...'abcdef0'].map(c=>c.repeat(32));
  sqlite.exec(`INSERT INTO review_folders VALUES
    ('${first}','First','mgl:8','mgl:9','today'),('${second}','Second','mgl:8','mgl:9','today'),
    ('${foreign}','Foreign','mgl:8','mgl:19','today'),('${other}','Other','reviewer','mgl:9','today');
    INSERT INTO documents VALUES ('${a}','A','reviewer'),('${b}','B','mgl:8'),('${privateDoc}','Private','reviewer');
    INSERT INTO document_projects VALUES ('${a}','mgl:9'),('${b}','mgl:9'),('${privateDoc}','mgl:9');
    INSERT INTO members VALUES ('${a}','reviewer'),('${a}','mgl:8'),('${a}','mgl:6'),('${b}','mgl:8');
    INSERT INTO folder_documents VALUES ('${b}','${first}','original');
    INSERT INTO assets VALUES('plan','reviewer',100,1,'today');
    INSERT INTO revisions VALUES('v1','${a}','reviewer','plan','hash',4,'today');`);
  const snapshot = async (headers=admin) => (await request('/api/bootstrap',{headers})).json();
  const move = (documents,folder,headers=admin) => request('/api/documents/move',{
    method:'POST',headers,body:JSON.stringify({documents,folder}) });
  const selection = catalog => catalog.documents.map(({id,version,folder_id:from})=>({id,version,from}));
  const initial = await snapshot(), batch = selection(initial);
  const remove = (group,id,version) => request('/api/'+group+'/'+id,{
    method:'DELETE',headers:admin,body:JSON.stringify({version}) });
  assert.deepEqual((await snapshot(peer)).folders,[]);
  assert.equal((await move(batch,second,peer)).status,403);
  assert.equal((await move(batch,foreign)).status,409);
  assert.equal((await move(batch,other)).status,409);
  assert.equal((await move([batch[0],batch[0]],second)).status,400);
  assert.equal((await move([...batch,{id:privateDoc,version:0,from:null}],second)).status,409);
  assert.equal((await move([batch[0],{...batch[1],version:5}],second)).status,409);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM catalog_moves').get().n,0);
  const result = await move(batch,second);
  assert.equal(result.status,200);
  const moved = await result.json();
  assert.deepEqual(moved.documents.map(d=>[d.folder_id,d.owner]),[[second,'reviewer'],[second,'mgl:8']]);
  assert.deepEqual((await snapshot(peer)).folders.map(f=>f.id),[second]);
  assert.deepEqual((await snapshot(peer)).documents.map(d=>d.id),[a]);
  assert.equal((await move(batch,second)).status,409);
  assert.equal((await remove('documents',a,moved.documents[0].version)).status,403);
  assert.equal((await remove('documents',b,batch[1].version)).status,409);
  for(const f of initial.folders)assert.equal((await remove('folders',f.id,f.version)).status,409);
  const returned = await (await move(selection(moved),null)).json();
  assert.deepEqual(returned.documents.map(d=>d.folder_id),[null,null]);
  assert.deepEqual((await snapshot(peer)).folders,[]);
  assert.equal(sqlite.prepare('SELECT upload_key FROM folder_documents WHERE folder=? AND doc=?').get(first,b).upload_key,'original');
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM catalog_moves WHERE actor='mgl:8'").get().n,4);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM members').get().n,4);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM revisions').get().n,1);
  assert.equal((await remove('folders',second,returned.folders.find(f=>f.id===second).version)).status,200);
  assert.equal((await move(selection(returned),second)).status,409);
  sqlite.prepare("INSERT INTO catalog_moves(doc,destination,actor,moved_at,version) VALUES (?,?,'reviewer','today',?)")
    .run(a,other,returned.documents[0].version);
  assert.equal((await snapshot()).documents[0].folder_id,other);
  assert.equal((await move(selection(await snapshot()),first)).status,409);
  revokeAdminProject();
  assert.equal((await move([selection(returned)[1]],first)).status,409);
});

test('new uploads share with the whole permitted ERP directory without a member list', async t => {
  const { db, sqlite, request, signInEngineer, signInAdmin, revokeAdminProject, removeProject } = fixture();
  t.after(() => sqlite.close());
  const engineer = await signInEngineer();
  const admin = await signInAdmin();
  const uploader = { id: 'reviewer', role: 'reviewer', projects: { 'mgl:9': ['mgl:6', 'mgl:8'] },
    employees: [
      { id: 'mgl:6', name: 'Engineer', role: 'employee' },
      { id: 'mgl:7', name: 'Outside project', role: 'employee' },
      { id: 'mgl:8', name: 'Admin', role: 'reviewer' }
    ] };
  for (let number = 100; number < 140; number++) {
    const id = 'mgl:' + number;
    uploader.projects['mgl:9'].push(id);
    uploader.employees.push({ id, name: 'Team employee ' + number, role: 'employee' });
  }
  const folder = '1'.repeat(32), drawing = '2'.repeat(32), legacy = '3'.repeat(32);
  sqlite.prepare("INSERT INTO review_folders VALUES(?, 'Test folder', 'reviewer', 'mgl:9', '2026-12-11')").run(folder);
  const input = uploadInput(new URLSearchParams({ title: 'Sheet', project: 'mgl:9', share: 'project',
    folder, entry: '4'.repeat(32), member: 'mgl:7' }));
  await db.batch(await uploadStatements(db, uploader, input, drawing));
  const members = sqlite.prepare('SELECT actor FROM members WHERE doc=? ORDER BY actor');
  assert.deepEqual(members.all(drawing).map(row => row.actor), ['reviewer', ...uploader.projects['mgl:9']].sort());
  assert.equal(sqlite.prepare("SELECT name FROM accounts WHERE id='mgl:6'").get().name, 'Engineer');
  assert.equal(sqlite.prepare("SELECT id FROM accounts WHERE id='mgl:7'").get(), undefined);
  const oldInput = uploadInput(new URLSearchParams({ title: 'Private sheet', project: 'mgl:9' }));
  await db.batch(await uploadStatements(db, uploader, oldInput, legacy));
  assert.deepEqual(members.all(legacy).map(row => row.actor), ['reviewer']);

  const list = async headers => (await request('/api/bootstrap', { headers })).json();
  assert.deepEqual((await list(engineer)).folders.map(item => item.id), [folder]);
  assert.deepEqual((await list(admin)).folders.map(item => item.id), [folder]);
  assert.deepEqual((await list(engineer)).documents.map(item => item.id), [drawing]);
  revokeAdminProject();
  assert.deepEqual((await list(admin)).documents, []);
  removeProject();
  assert.deepEqual((await list(engineer)).documents, []);
});

test('embedded ERP connection is bound to one project and only permits catalog, uploads and filing', async t => {
  const { sqlite, request, env, setChallenge, removeProject } = fixture();
  t.after(() => sqlite.close());
  const verifier = 'e'.repeat(64);
  setChallenge(await digest('review-embed:9:' + verifier));
  const write = { Origin:'https://mgl-review.pages.dev','X-MGL-Review':'1','Content-Type':'application/json' };
  const connect = (project, headers=write) => request('/api/auth/erp/embed', { method:'POST', headers,
    body:JSON.stringify({ project, verifier, code:'6'.repeat(64) }) });
  assert.equal((await connect('9', { ...write, Origin:'https://example.com' })).status, 403);
  assert.equal((await connect('19')).status, 401);
  const connection = await connect('9');
  assert.equal(connection.status, 200);
  assert.equal(connection.headers.has('Set-Cookie'), false);
  const { token } = await connection.json();
  assert.match(token, /^9\.[a-f0-9]{64}$/);
  assert.equal((await connect('9')).status, 401);
  const headers = { ...write, Authorization:'Bearer ' + token };
  sqlite.exec(`INSERT INTO documents VALUES ('allow','Scoped drawing','mgl:5'),('deny','Other drawing','mgl:5');
    INSERT INTO document_projects VALUES ('allow','mgl:9'),('deny','mgl:19');
    INSERT INTO members VALUES ('allow','mgl:5'),('deny','mgl:5');`);
  const inspect = env.ERP_AUTH.inspect;
  env.ERP_AUTH.inspect = async (...args) => {
    const result = await inspect(...args);
    if (result.status === 200) result.projects.push({ id:'mgl:19',name:'Other project',pending:false });
    return result;
  };
  const scoped = await (await request('/api/bootstrap?open=1', { headers })).json();
  assert.deepEqual(Object.keys(scoped.me.projects), ['mgl:9']);
  assert.deepEqual(scoped.documents.map(drawing => drawing.id), ['allow']);
  assert.equal(scoped.workspace, undefined);
  assert.equal((await request('/api/revisions/' + 'a'.repeat(32) + '/original', { headers })).status, 403);
  assert.equal((await request('/api/notifications', { headers })).status, 403);
  assert.equal((await request('/api/bootstrap', { headers:{ Authorization:'Bearer 19.' + token.split('.')[1] } })).status, 401);
  assert.equal((await request('/api/bootstrap', { headers:{ Cookie:'__Host-mgl_review=' + token.split('.')[1] } })).status, 401);
  const folder = project => request('/api/folders', { method:'POST', headers,
    body:JSON.stringify({ id:'c'.repeat(32),title:'Embed folder',project }) });
  assert.equal((await folder('mgl:19')).status, 403);
  assert.equal((await folder('mgl:9')).status, 200);
  const change = (path, method, body) => request(path, { method, headers, body:JSON.stringify(body) });
  const drawing = 'd'.repeat(32), foreign = 'f'.repeat(32), shared = 'b'.repeat(32), target = 'c'.repeat(32), other = 'e'.repeat(32);
  sqlite.exec(`INSERT INTO documents VALUES('${drawing}','Plan','mgl:5'),('${foreign}','Other project','mgl:5'),('${shared}','Shared','reviewer');
    INSERT INTO document_projects VALUES('${drawing}','mgl:9'),('${foreign}','mgl:19'),('${shared}','mgl:9');
    INSERT INTO members VALUES('${drawing}','mgl:5'),('${foreign}','mgl:5'),('${shared}','mgl:5');
    INSERT INTO review_folders VALUES('${other}','Colleague folder','reviewer','mgl:9','2026-12-09');`);
  assert.equal((await change('/api/folders/' + target, 'PATCH', { title:'Renamed',version:0 })).status, 200);
  assert.equal((await change('/api/folders/' + other, 'PATCH', { title:'Taken',version:0 })).status, 409);
  assert.equal((await change('/api/documents/' + drawing, 'PATCH', { title:'Renamed plan',version:0 })).status, 200);
  assert.equal((await change('/api/documents/' + shared, 'PATCH', { title:'Taken',version:0 })).status, 409);
  assert.equal((await change('/api/documents/' + foreign, 'PATCH', { title:'Taken',version:0 })).status, 409);
  const file = (id, version, folder) => change('/api/documents/move', 'POST', { folder, documents:[{ id,version,from:null }] });
  assert.equal((await file(foreign, 0, null)).status, 400);
  assert.equal((await file(foreign, 0, target)).status, 409);
  assert.equal((await file(drawing, 1, other)).status, 409);
  const filed = await file(drawing, 1, target);
  assert.equal(filed.status, 200);
  assert.equal((await filed.json()).documents.find(item => item.id === drawing).folder_id, target);
  assert.equal((await change('/api/folders/' + target, 'DELETE', { version:2 })).status, 403);
  assert.equal((await change('/api/documents/' + drawing, 'DELETE', { version:2 })).status, 403);
  const upload = query => request('/api/pdf-uploads?' + query, { method:'POST', headers,
    body:JSON.stringify({ id:'8'.repeat(32), bytes:101, pages:1, fileKey:'9'.repeat(64) }) });
  assert.equal((await upload('doc=allow')).status, 403);
  assert.equal((await upload('title=Sheet&project=mgl:19')).status, 403);
  removeProject();
  assert.equal((await request('/api/documents', { headers })).status, 403);
});

test('the PDF list names people, dates and sizes, and renames keep history and upload receipts', async t => {
  const { sqlite, env, request, signInEngineer, signInAdmin } = fixture();
  t.after(() => sqlite.close());
  const engineer = await signInEngineer(), admin = await signInAdmin();
  const write = { 'X-MGL-Review':'1','Content-Type':'application/json' };
  const doc = 'a'.repeat(32), folder = 'b'.repeat(32), first = 'c'.repeat(32), second = 'd'.repeat(32), key = 'e'.repeat(32);
  sqlite.exec(`INSERT INTO documents VALUES('${doc}','Plan','mgl:8');
    INSERT INTO document_projects VALUES('${doc}','mgl:9');
    INSERT INTO members VALUES('${doc}','mgl:8'),('${doc}','mgl:6');
    INSERT INTO assets VALUES('one','mgl:8',1000,1,'2026-12-09T01:00:00.000Z'),('two','mgl:6',4823450,1,'2026-12-11T01:00:00.000Z');
    INSERT INTO revisions VALUES('${first}','${doc}','mgl:8','one','hash',2,'2026-12-09T01:00:00.000Z'),
      ('${second}','${doc}','mgl:6','two','hash',3,'2026-12-11T01:00:00.000Z');
    INSERT INTO review_folders VALUES('${folder}','Issue','mgl:8','mgl:9','2026-12-08T01:00:00.000Z');
    INSERT INTO folder_documents VALUES('${doc}','${folder}','${key}');`);
  const list = async () => (await request('/api/bootstrap', { headers:admin })).json();
  const before = await list(), [drawing] = before.documents;
  assert.deepEqual([drawing.owner_name, drawing.uploader, drawing.modified, drawing.bytes, drawing.pages, drawing.revision],
    ['ERP administrator', 'Old engineer name', '2026-12-11T01:00:00.000Z', 4823450, 3, second]);
  assert.deepEqual([before.folders[0].owner_name, before.folders[0].modified], ['ERP administrator', '2026-12-08T01:00:00.000Z']);
  const rename = (headers, title, version) => request('/api/documents/' + doc, { method:'PATCH',
    headers:{ ...write, ...headers }, body:JSON.stringify({ title,version }) });
  assert.equal((await rename(engineer, 'Taken', drawing.version)).status, 403);
  for (const title of ['', '  ', 'x'.repeat(241)]) assert.equal((await rename(admin, title, drawing.version)).status, 400);
  assert.equal((await rename(admin, 'Plan', drawing.version)).status, 409);
  const saved = await rename(admin, '  Давхрын план  ', drawing.version);
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { id:doc,title:'Давхрын план',version:drawing.version + 1 });
  assert.equal((await rename(admin, 'Stale', drawing.version)).status, 409);
  const [renamed] = (await list()).documents;
  assert.deepEqual([renamed.title, renamed.version, renamed.revision], ['Давхрын план', drawing.version + 1, second]);
  assert.equal((await rename(admin, 'План 2', renamed.version)).status, 200);
  assert.deepEqual(sqlite.prepare('SELECT old_title,title,actor FROM document_renames ORDER BY version').all().map(row => ({ ...row })),
    [{ old_title:'Plan',title:'Давхрын план',actor:'mgl:8' },{ old_title:'Давхрын план',title:'План 2',actor:'mgl:8' }]);
  const receipt = title => publishedBatchUpload(env.DB.withSession(), { id:'mgl:8',projects:{ 'mgl:9':[] } },
    { folder,entry:key,title,project:'mgl:9' }, 2, 1000);
  assert.equal((await receipt('Plan')).document, doc);
  await assert.rejects(receipt('План 2'), /Upload selection changed/);
  env.FILES.get = async () => ({ body:'pdf',httpEtag:'"one"' });
  const file = await request(`/api/revisions/${second}/original`, { headers:engineer });
  assert.equal(file.headers.get('Content-Disposition'), "attachment; filename*=UTF-8''" + encodeURIComponent('План 2.pdf'));
});

test('only embedded project pages can be framed and the standalone project survives sign-in', async t => {
  const { sqlite, request, env, setChallenge } = fixture();
  t.after(() => sqlite.close());
  env.ASSETS = { fetch: async () => new Response('<html></html>') };
  for (const path of ['/embed/9', '/embed/9/folders/' + 'f'.repeat(32)]) {
    const response = await request(path);
    assert.match(response.headers.get('Content-Security-Policy'), /frame-ancestors https:\/\/mgl-design-system\.pages\.dev;/);
    assert.equal(response.headers.get('X-Frame-Options'), null);
    assert.equal(response.headers.get('Cross-Origin-Embedder-Policy'), 'credentialless');
  }
  for (const path of ['/', '/embed/bad', '/erp-projects/9']) {
    const response = await request(path);
    assert.match(response.headers.get('Content-Security-Policy'), /frame-ancestors 'none';/);
    assert.equal(response.headers.get('X-Frame-Options'), 'DENY');
  }
  const renderer = await request('/static/pdfjs/' + 'a'.repeat(20) + '/pdf.worker.min.mjs?embed=1');
  assert.equal(renderer.headers.get('Cross-Origin-Embedder-Policy'), 'credentialless');
  assert.equal(renderer.headers.get('X-Frame-Options'), 'DENY');
  const start = await request('/api/auth/erp/start?project=9');
  setChallenge(new URL(start.headers.get('location')).searchParams.get('challenge'));
  const finish = await request('/api/auth/erp/callback', { method:'POST',
    headers:{ 'X-MGL-Review':'1','Content-Type':'application/json',Cookie:start.headers.get('set-cookie').split(';')[0] },
    body:JSON.stringify({ code:'6'.repeat(64) }) });
  assert.equal(finish.status, 200);
  assert.deepEqual(await finish.json(), { path:'/erp-projects/9' });
});

test('ERP drawing access governs shared markup and its private image without creating notices', async t => {
  const {sqlite,request,env,signInEngineer,signInAdmin,removeProject}=fixture();
  t.after(()=>sqlite.close());
  const write={'X-MGL-Review':'1','Content-Type':'application/json'};
  const headers={...write,...await signInEngineer()}, admin={...write,...await signInAdmin()};
  const doc='a'.repeat(32), revision='b'.repeat(32);
  sqlite.prepare("INSERT INTO documents VALUES(?,'Shared sheet','mgl:8')").run(doc);
  sqlite.prepare("INSERT INTO document_projects VALUES(?,'mgl:9')").run(doc);
  sqlite.prepare("INSERT INTO members VALUES(?,'mgl:8')").run(doc);
  sqlite.exec("INSERT INTO assets VALUES('shared.pdf','mgl:8',100,1,'2026-12-14')");
  sqlite.prepare("INSERT INTO revisions VALUES(?,?,'mgl:8','shared.pdf','hash',1,'2026-12-14')").run(revision,doc);
  const images=new Map();
  env.FILES.put=async(key,bytes)=>{images.set(key,bytes);return {size:bytes.length};};
  env.FILES.get=async key=>({body:images.get(key),httpEtag:'image'});
  const jpeg=Buffer.from([255,216,255,192,0,11,8,0,24,0,24,1,1,17,0,255,217]);
  const route='/api/documents/'+doc+'/markups';
  const shape={kind:'image',image:'c'.repeat(32),points:[{x:.3,y:.4},{x:.6,y:.7}]};
  const send=()=>request(route,{headers,method:'POST',body:JSON.stringify({revision,page:1,shape,image:jpeg.toString('base64')})});
  assert.equal((await send()).status,404);
  assert.equal(images.size,0);
  sqlite.prepare("INSERT INTO members VALUES(?,'mgl:6')").run(doc);
  const result=await send();
  assert.equal(result.status,200);
  const item=await result.json();
  assert.equal(item.author,'mgl:6');
  assert.notEqual(item.shape.image,shape.image);
  const path='/api/markups/'+item.id;
  const image=await request(path+'/image',{headers:admin});
  assert.equal(image.headers.get('Content-Type'),'image/jpeg');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()),jpeg);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM erp_notices').get().n,0);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM issues').get().n,0);
  removeProject();
  assert.equal((await send()).status,404);
  assert.equal((await request(route,{headers})).status,404);
  assert.equal((await request(path+'/image',{headers})).status,404);
  assert.equal((await request(path,{headers,method:'DELETE',body:'{"version":0}'})).status,404);
  assert.equal((await request(path+'/image',{headers:admin})).status,200);
});

test('sheet review access and ranking follow current ERP project membership', async t => {
  const {sqlite,request,signInEngineer,removeProject}=fixture();
  t.after(()=>sqlite.close());
  const headers={...await signInEngineer(),'X-MGL-Review':'1','Content-Type':'application/json'};
  const doc='4'.repeat(32),revision='5'.repeat(32),path='/api/revisions/'+revision+'/reviews';
  sqlite.exec(`INSERT INTO documents VALUES ('${doc}','Structure','mgl:6');
    INSERT INTO document_projects VALUES ('${doc}','mgl:9');
    INSERT INTO members VALUES ('${doc}','mgl:6');
    INSERT INTO assets VALUES ('roof.pdf','mgl:6',101,1,'2026-12-11');
    INSERT INTO revisions VALUES ('${revision}','${doc}','mgl:6','roof.pdf','hash',2,'2026-12-11');`);
  const put=(status,version)=>request(path,{headers,method:'PUT',body:JSON.stringify({status,page:2,version})});
  assert.equal((await put('reviewing',0)).status,200);
  assert.equal((await put('clear',1)).status,200);
  const rank=async()=> (await request('/api/reviewers',{headers})).json();
  assert.deepEqual((await rank()).map(s=>[s.name,s.completed]),[['Engineer',1]]);
  removeProject();
  assert.deepEqual(await rank(),[]);
  assert.equal((await request(path,{headers})).status,404);
  assert.equal((await put('reviewing',2)).status,404);
});

test('the reviewer and assignee can edit the assigned markup within their workflow permissions', async t => {
  const {sqlite,request,setChallenge,signInEngineer,signInAdmin}=fixture();
  t.after(()=>sqlite.close());
  const start=await request('/api/auth/erp/start');
  setChallenge(new URL(start.headers.get('location')).searchParams.get('challenge'));
  const headers={'X-MGL-Review':'1','Content-Type':'application/json',Cookie:start.headers.get('set-cookie').split(';')[0]};
  const finish=await request('/api/auth/erp/callback',{method:'POST',headers,body:JSON.stringify({code:'6'.repeat(64)})});
  headers.Cookie=finish.headers.getSetCookie()[0].split(';')[0];
  const employee={...headers,...await signInEngineer()},otherAdmin={...headers,...await signInAdmin()};
  const doc='b'.repeat(32),revision='c'.repeat(32);
  sqlite.prepare("INSERT INTO documents VALUES(?,'Geometry','mgl:5')").run(doc);
  sqlite.prepare("INSERT INTO document_projects VALUES(?,'mgl:9')").run(doc);
  sqlite.prepare("INSERT INTO members VALUES(?,'mgl:5')").run(doc);
  sqlite.prepare("INSERT INTO members VALUES(?,'mgl:8')").run(doc);
  sqlite.exec("INSERT INTO assets VALUES('fixture.pdf','mgl:5',100,1,'2026-12-09')");
  sqlite.prepare("INSERT INTO revisions VALUES(?,?,'mgl:5','fixture.pdf','hash',2,'2026-12-09')").run(revision,doc);
  const points=[{x:.1,y:.2},{x:.45,y:.6}],body={page:1,revision,assignee:'mgl:6',instruction:'Check geometry',priority:'high',due:'2026-12-20'};
  const submit=shape=>request('/api/documents/'+doc+'/issues',{method:'POST',headers,body:JSON.stringify({...body,shape})});
  assert.equal((await submit({kind:'region',sheet:3,points})).status,400);
  assert.equal((await submit({kind:'hyperlink',url:'javascript:alert(1)',points})).status,400);
  const brush={kind:'brush',points,pressure:[.125,.9]};
  const saved=await submit(brush);
  assert.equal(saved.status,200);
  const issue=await saved.json();
  assert.deepEqual(issue.shape,brush);
  const path='/api/issues/'+issue.id;
  const patch=(shape,auth=headers,fields={})=>request(path+'/markup',{method:'PATCH',headers:auth,body:JSON.stringify({...body,version:0,shape,...fields})});
  const region={kind:'region',points,sheet:2,angle:25,flip:true,locked:true};
  assert.equal((await patch({...region,sheet:4})).status,400);
  assert.equal((await patch(region,otherAdmin)).status,403);
  assert.equal((await patch(region)).status,200);
  assert.equal((await patch(brush)).status,409);
  const updated=await (await request(path,{headers:employee})).json();
  assert.deepEqual(updated.shape,region);
  assert.equal(updated.version,1);
  assert.equal((await patch(brush,employee)).status,409);
  const edit=await patch(brush,employee,{version:1,instruction:'Updated markup',priority:'low',due:null});
  assert.equal(edit.status,200);
  const revised=await edit.json();
  assert.deepEqual(revised.shape,brush);
  assert.deepEqual([revised.instruction,revised.assignee,revised.priority,revised.due,revised.status,revised.version],
    ['Updated markup','mgl:6','high','2026-12-20','open',2]);
  assert.equal(revised.history.at(-1).actor,'mgl:6');
  assert.equal(revised.history.at(-1).previous.instruction,'Check geometry');
  assert.equal((await request(path+'/markup',{method:'DELETE',headers:employee,body:JSON.stringify({version:2})})).status,403);
  const transition=(target,version,note)=>request(path+'/transition',{method:'POST',headers:employee,body:JSON.stringify({target,version,note})});
  assert.equal((await transition('in_progress',2)).status,200);
  assert.equal((await patch(region,employee,{version:3})).status,200);
  assert.equal((await transition('pending_approval',4,'Adjusted the markup')).status,200);
  assert.equal((await patch(brush,employee,{version:5})).status,400);
  assert.equal((await transition('approved',5)).status,403);
});

test('ERP assignment atomically shares the drawing with an eligible employee', async t => {
  const { sqlite, request, signInEngineer, setChallenge, deactivateEngineer } = fixture();
  t.after(() => sqlite.close());
  const headers = { 'X-MGL-Review': '1', 'Content-Type': 'application/json' };
  const start = await request('/api/auth/erp/start');
  const flow = start.headers.get('set-cookie').split(';')[0];
  setChallenge(new URL(start.headers.get('location')).searchParams.get('challenge'));
  const finish = await request('/api/auth/erp/callback', { method: 'POST', headers: { ...headers, Cookie: flow },
    body: JSON.stringify({ code: '6'.repeat(64) }) });
  assert.equal(finish.status, 200);
  const signedIn = { ...headers, Cookie: finish.headers.getSetCookie()[0].split(';')[0] };
  const employee = await signInEngineer();
  const doc = 'b'.repeat(32);
  const revision = 'c'.repeat(32);
  sqlite.prepare("INSERT INTO documents VALUES(?,'ERP drawing','mgl:5')").run(doc);
  sqlite.prepare("INSERT INTO document_projects VALUES(?,'mgl:9')").run(doc);
  sqlite.prepare("INSERT INTO members VALUES(?,'mgl:5')").run(doc);
  sqlite.exec("INSERT INTO assets VALUES('fixture.pdf','mgl:5',100,1,'2026-12-09')");
  sqlite.prepare("INSERT INTO revisions VALUES(?,?,'mgl:5','fixture.pdf','hash',1,'2026-12-09')").run(revision, doc);
  const drawingPath = `/api/documents/${doc}`;
  const assign = (assignee, page = 1) => request(`${drawingPath}/issues`, { method: 'POST', headers: signedIn,
    body: JSON.stringify({ assignee, revision, page, instruction: 'Review drawing', shape: { kind: 'pin', points: [{ x: 0.5, y: 0.5 }] } }) });
  const memberIds = () => sqlite.prepare('SELECT actor FROM members WHERE doc=? ORDER BY actor').all(doc).map(row => row.actor);

  assert.equal((await request(`${drawingPath}/workspace`, { headers: employee })).status, 404);
  assert.equal((await assign('mgl:5')).status, 400);
  assert.equal((await assign('mgl:7')).status, 400);
  assert.equal((await assign('mgl:99')).status, 400);
  assert.equal((await assign('mgl:6', 2)).status, 400);
  assert.deepEqual(memberIds(), ['mgl:5']);

  sqlite.exec("CREATE TRIGGER reject_assignment BEFORE INSERT ON issues BEGIN SELECT RAISE(ABORT,'simulated write failure'); END");
  const log = t.mock.method(console, 'error', () => {});
  const failed = await assign('mgl:6');
  log.mock.restore();
  assert.equal(failed.status, 503, (await failed.json()).detail);
  assert.deepEqual(memberIds(), ['mgl:5']);
  assert.equal(sqlite.prepare("SELECT name FROM accounts WHERE id='mgl:6'").get().name, 'Old engineer name');
  sqlite.exec('DROP TRIGGER reject_assignment');

  const saved = await assign('mgl:6');
  assert.equal(saved.status, 200);
  const issue = await saved.json();
  assert.equal(issue.assignee, 'mgl:6');
  assert.deepEqual(memberIds(), ['mgl:5', 'mgl:6']);
  assert.equal(sqlite.prepare("SELECT name FROM accounts WHERE id='mgl:6'").get().name, 'Engineer');
  assert.equal((await request(`/api/issues/${issue.id}`, { headers: employee })).status, 200);
  assert.equal((await assign('mgl:6')).status, 200);
  assert.deepEqual(memberIds(), ['mgl:5', 'mgl:6']);
  deactivateEngineer();
  assert.equal((await assign('mgl:6')).status, 400);
  assert.equal((await request(`/api/issues/${issue.id}`, { headers: employee })).status, 401);
});

test('an active ERP worker can receive a correction through owner assignment without bulk drawing access', async t => {
  const { db, sqlite, request, signInEngineer, signInRestricted, setChallenge } = fixture();
  t.after(() => sqlite.close());
  const employee = await signInEngineer(), restricted = await signInRestricted();
  const write = { 'X-MGL-Review': '1', 'Content-Type': 'application/json' };
  const post = (path, headers, body) => request(path, { method: 'POST', headers: { ...headers, ...write }, body: JSON.stringify(body) });
  const start = await request('/api/auth/erp/start');
  setChallenge(new URL(start.headers.get('location')).searchParams.get('challenge'));
  const finish = await post('/api/auth/erp/callback', { Cookie: start.headers.get('set-cookie').split(';')[0] }, { code: '6'.repeat(64) });
  assert.equal(finish.status, 200);
  const owner = { Cookie: finish.headers.getSetCookie()[0].split(';')[0] };
  const bootstrap = async headers => (await request('/api/bootstrap', { headers })).json();
  const directory = await bootstrap(owner);
  assert(directory.me.projects['mgl:11'].includes('mgl:10'));
  assert(!directory.me.projects['mgl:9'].includes('mgl:10'));
  assert(directory.employees.some(person => person.id === 'mgl:10' && person.role === 'employee'));
  const scope = { ...directory.me, employees: directory.employees };
  const doc = 'b'.repeat(32), another = 'c'.repeat(32), revision = 'd'.repeat(32);
  const input = uploadInput(new URLSearchParams({ title: 'Active drawing', project: 'mgl:11', share: 'project' }));
  for (const id of [doc, another]) await db.batch(await uploadStatements(db, scope, input, id));
  sqlite.exec(`INSERT INTO assets VALUES('active.pdf','mgl:5',100,1,'2026-12-15');
    INSERT INTO revisions VALUES('${revision}','${doc}','mgl:5','active.pdf','hash',1,'2026-12-15');`);
  const drawings = () => sqlite.prepare("SELECT doc FROM members WHERE actor='mgl:10' ORDER BY doc").all().map(row => row.doc);
  assert.deepEqual(drawings(), []);
  const unassigned = await bootstrap(restricted);
  assert.deepEqual(unassigned.me.projectNames, {});
  assert.deepEqual(unassigned.employees.map(person => person.id), ['mgl:10']);
  const assignment = { assignee: 'mgl:10', revision, page: 1, instruction: 'Check drawing', shape: { kind: 'pin', points: [{ x: .5, y: .5 }] } };
  const path = `/api/documents/${doc}/issues`;
  assert.equal((await post(path, employee, assignment)).status, 400);
  const saved = await post(path, owner, assignment);
  assert.equal(saved.status, 200, await saved.clone().text());
  const { id } = await saved.json();
  assert.deepEqual(drawings(), [doc]);
  assert.equal((await request(`/api/issues/${id}`, { headers: restricted })).status, 200);
  assert.equal((await request(`/api/documents/${another}/members`, { headers: restricted })).status, 404);
  const assigned = await bootstrap(restricted);
  assert.deepEqual(assigned.me.projectNames, { 'mgl:11': 'Active Project' });
  assert.deepEqual((await post(`/api/issues/${id}/transition`, restricted, { version: 0, target: 'pending_approval', note: 'Checked' })).status, 200);
  assert.equal((await post(`/api/issues/${id}/transition`, restricted, { version: 1, target: 'approved' })).status, 403);
});

test('a drawing member can assign a markup to another member with the drawing owner as reviewer', async t => {
  const { sqlite, request, signInEngineer, signInAdmin, revokeAdminProject } = fixture();
  t.after(() => sqlite.close());
  const write = { 'X-MGL-Review': '1', 'Content-Type': 'application/json' };
  const author = { ...write, ...await signInEngineer() };
  const assignee = { ...write, ...await signInAdmin() };
  const doc = 'e'.repeat(32), revision = 'a'.repeat(32);
  sqlite.exec(`INSERT INTO accounts VALUES('mgl:5','Owner','reviewer','erp:mgl:5',0);
    INSERT INTO documents VALUES('${doc}','Shared drawing','mgl:5');
    INSERT INTO document_projects VALUES('${doc}','mgl:9');
    INSERT INTO members VALUES('${doc}','mgl:5'),('${doc}','mgl:6');
    INSERT INTO assets VALUES('shared-drawing.pdf','mgl:5',100,1,'2026-12-14');
    INSERT INTO revisions VALUES('${revision}','${doc}','mgl:5','shared-drawing.pdf','original',1,'2026-12-14');`);
  const shape = { kind: 'pin', points: [{ x: .4, y: .5 }] };
  const post = (path, headers, body) => request(path, { method: 'POST', headers, body: JSON.stringify(body) });
  const path = `/api/documents/${doc}/issues`;
  const assign = (id, headers = author) => post(path, headers, { assignee: id, reviewer: 'mgl:6', revision, page: 1, shape, instruction: 'Check door clearance' });
  assert.equal((await assign('mgl:8')).status, 400);
  assert.equal((await assign('mgl:5')).status, 400);
  assert.equal((await assign('mgl:6')).status, 400);
  assert.equal((await assign('mgl:6', assignee)).status, 404);
  assert.equal(sqlite.prepare('SELECT count(*) AS total FROM members WHERE doc=?').get(doc).total, 2);
  sqlite.prepare('INSERT INTO members VALUES(?,?)').run(doc, 'mgl:8');
  assert.equal((await assign('mgl:7')).status, 400);
  const saved = await assign('mgl:8');
  assert.equal(saved.status, 200);
  const issue = await saved.json();
  assert.deepEqual([issue.assignee, issue.reviewer, issue.history[0].actor], ['mgl:8', 'mgl:5', 'mgl:6']);
  assert.equal(sqlite.prepare('SELECT count(*) AS total FROM erp_notices WHERE issue=?').get(issue.id).total, 1);
  const edit = (headers) => request(`/api/issues/${issue.id}/markup`, { method: 'PATCH', headers,
    body: JSON.stringify({ version: 0, shape, instruction: 'Measured door clearance' }) });
  assert.equal((await edit(author)).status, 403);
  assert.equal((await edit(assignee)).status, 200);
  const workflow = `/api/issues/${issue.id}/transition`;
  assert.equal((await post(workflow, assignee, { target: 'pending_approval', version: 1, note: 'Measured clearance' })).status, 200);
  assert.equal((await post(workflow, assignee, { target: 'approved', version: 2 })).status, 403);
  revokeAdminProject();
  assert.equal((await edit(assignee)).status, 404);
});

test('a drawing member can assign an ERP Management teammate and share only that drawing', async t => {
  const { db, sqlite, env, request, signInEngineer, signInRestricted } = fixture();
  t.after(() => sqlite.close());
  const author = await signInEngineer(), manager = await signInRestricted();
  const inspect = env.ERP_AUTH.inspect;
  env.ERP_AUTH.inspect = async (...args) => {
    const result = await inspect(...args);
    if (result.status !== 200) return result;
    return { ...result, employees: result.employees.map(person => ['mgl:8', 'mgl:10'].includes(person.id)
      ? { ...person, management: true } : person) };
  };
  const write = { 'X-MGL-Review': '1', 'Content-Type': 'application/json' };
  const post = (path, headers, body) => request(path, { method: 'POST', headers: { ...headers, ...write }, body: JSON.stringify(body) });
  const doc = 'e'.repeat(32), another = 'f'.repeat(32), pending = 'a'.repeat(32), revision = 'b'.repeat(32);
  sqlite.exec(`INSERT INTO accounts VALUES('mgl:5','Owner','reviewer','erp:mgl:5',0);
    INSERT INTO documents VALUES('${doc}','Shared drawing','mgl:5'),('${another}','Separate drawing','mgl:5'),('${pending}','Pending drawing','mgl:5');
    INSERT INTO document_projects VALUES('${doc}','mgl:11'),('${another}','mgl:11'),('${pending}','mgl:9');
    INSERT INTO members VALUES('${doc}','mgl:5'),('${doc}','mgl:6'),('${another}','mgl:5'),('${pending}','mgl:5'),('${pending}','mgl:6');
    INSERT INTO assets VALUES('mgmt.pdf','mgl:5',100,1,'2026-12-15');
    INSERT INTO revisions VALUES('${revision}','${doc}','mgl:5','mgmt.pdf','hash',1,'2026-12-15');`);
  const path = `/api/documents/${doc}/issues`;
  const body = { revision, page: 1, instruction: 'Check drawing', shape: { kind: 'pin', points: [{ x: .5, y: .5 }] } };
  const drawings = () => sqlite.prepare("SELECT doc FROM members WHERE actor='mgl:10' ORDER BY doc").all().map(row => row.doc);
  const directory = await (await request('/api/bootstrap', { headers: author })).json();
  assert(directory.employees.some(person => person.id === 'mgl:10' && person.management === true));
  assert.equal((await post(path, author, { ...body, assignee: 'mgl:7', management: true })).status, 400);
  assert.equal((await post(path, author, { ...body, assignee: 'mgl:10', page: 2 })).status, 400);
  assert.equal((await post(`/api/documents/${pending}/issues`, author, { ...body, assignee: 'mgl:10' })).status, 400);
  assert.deepEqual(drawings(), []);
  const saved = await post(path, author, { ...body, assignee: 'mgl:10' });
  assert.equal(saved.status, 200, await saved.clone().text());
  const issue = await saved.json();
  assert.deepEqual([issue.assignee, issue.reviewer, issue.history[0].actor], ['mgl:10', 'mgl:5', 'mgl:6']);
  assert.deepEqual(drawings(), [doc]);
  assert.equal((await request(`/api/issues/${issue.id}`, { headers: manager })).status, 200);
  assert.equal((await request(`/api/documents/${another}/members`, { headers: manager })).status, 404);
  const managerDirectory = await (await request('/api/bootstrap', { headers: manager })).json();
  assert.deepEqual(Object.keys(managerDirectory.me.projects), ['mgl:11']);
  assert(managerDirectory.me.projects['mgl:11'].includes('mgl:8'));
  const next = await post(path, manager, { ...body, assignee: 'mgl:8' });
  assert.equal(next.status, 200, await next.clone().text());
  assert.equal((await next.json()).assignee, 'mgl:8');
  assert.equal((await post(`/api/issues/${issue.id}/transition`, manager, { version: 0, target: 'approved' })).status, 400);
  assert.equal((await post(`/api/issues/${issue.id}/transition`, manager, { version: 0, target: 'pending_approval', note: 'Checked' })).status, 200);
  assert.equal((await post(`/api/issues/${issue.id}/transition`, manager, { version: 1, target: 'approved' })).status, 403);
});

test('an ERP admin can receive and submit a correction while a different admin approves it', async t => {
  const { sqlite, env, request, setChallenge, signInAdmin, signInEngineer, revokeAdminProject } = fixture();
  t.after(() => sqlite.close());
  const headers = { 'X-MGL-Review': '1', 'Content-Type': 'application/json' };
  const start = await request('/api/auth/erp/start');
  setChallenge(new URL(start.headers.get('location')).searchParams.get('challenge'));
  const finish = await request('/api/auth/erp/callback', { method: 'POST',
    headers: { ...headers, Cookie: start.headers.get('set-cookie').split(';')[0] },
    body: JSON.stringify({ code: '6'.repeat(64) }) });
  assert.equal(finish.status, 200);
  const owner = { ...headers, Cookie: finish.headers.getSetCookie()[0].split(';')[0] };
  const admin = { ...headers, ...await signInAdmin() };
  const engineer = { ...headers, ...await signInEngineer() };
  const doc = 'd'.repeat(32), revision = 'f'.repeat(32), corrected = 'a'.repeat(32);
  sqlite.exec(`INSERT INTO documents VALUES('${doc}','Admin correction drawing','mgl:5');
    INSERT INTO document_projects VALUES('${doc}','mgl:9');
    INSERT INTO members VALUES('${doc}','mgl:5');
    INSERT INTO assets VALUES('admin-original.pdf','mgl:5',100,1,'2026-12-11');
    INSERT INTO revisions VALUES('${revision}','${doc}','mgl:5','admin-original.pdf','original',1,'2026-12-11');`);

  const delivered = [];
  env.ERP_AUTH.deliverNotice = async notice => { delivered.push(notice); return 'accepted'; };
  const assign = assignee => request(`/api/documents/${doc}/issues`, { method: 'POST', headers: owner,
    body: JSON.stringify({ assignee, revision, page: 1, instruction: 'Check section',
      shape: { kind: 'pin', points: [{ x: 0.5, y: 0.5 }] } }) });
  assert.equal((await request(`/api/documents/${doc}/workspace`, { headers: admin })).status, 404);
  assert.equal((await assign('mgl:5')).status, 400);
  const response = await assign('mgl:8');
  assert.equal(response.status, 200, 'Assignment to a distinct eligible ERP admin is allowed');
  const issue = await response.json();
  assert.equal(issue.assignee, 'mgl:8');
  assert.equal(issue.reviewer, 'mgl:5');
  assert.deepEqual(delivered, [{ issue: issue.id, version: 0, recipient: 'mgl:8', project: 'mgl:9', page: 1, status: 'open' }]);

  const path = `/api/issues/${issue.id}`;
  const work = async actor => (await (await request('/api/my-work', { headers: actor })).json()).map(item => item.id);
  const transition = (actor, version, target, evidence) => request(path + '/transition', {
    method: 'POST', headers: actor, body: JSON.stringify({ version, target, evidence })
  });
  assert.equal((await request(path, { headers: admin })).status, 200);
  assert.deepEqual(await work(admin), [issue.id]);
  assert.deepEqual(await work(owner), []);
  const tasks = (id, role = 'reviewer', scope = ['mgl:9']) => erpTasks(env.DB.withSession(), id, role, scope);
  assert.deepEqual(await tasks('mgl:8'), [{ id:issue.id, erp_project:'mgl:9', title:'Admin correction drawing',
    page:1, instruction:'Check section', status:'open', priority:'normal', due:null }]);
  assert.deepEqual(await tasks('mgl:5'), []);
  assert.deepEqual(await tasks('mgl:8', 'reviewer', ['mgl:10']), []);
  assert.deepEqual(await tasks('mgl:8', 'reviewer', []), []);
  await assert.rejects(tasks('reviewer'));
  assert.equal((await transition(engineer, 0, 'in_progress')).status, 404);
  assert.equal((await transition(owner, 0, 'in_progress')).status, 403);
  assert.equal((await transition(admin, 0, 'in_progress')).status, 200);

  sqlite.exec(`INSERT INTO assets VALUES('admin-corrected.pdf','mgl:8',100,1,'2026-12-11');
    INSERT INTO revisions VALUES('${corrected}','${doc}','mgl:8','admin-corrected.pdf','fixed',1,'2026-12-11');`);
  assert.equal((await transition(admin, 1, 'pending_approval', corrected)).status, 200);
  assert.deepEqual(await work(admin), []);
  assert.deepEqual(await work(owner), [issue.id]);
  assert.deepEqual(await tasks('mgl:8'), []);
  assert.deepEqual(await tasks('mgl:5','employee'), []);
  assert.equal((await tasks('mgl:5'))[0].status, 'pending_approval');
  assert.equal((await transition(admin, 2, 'approved')).status, 403);
  assert.equal((await transition(owner, 2, 'approved')).status, 200);
  assert.deepEqual(await tasks('mgl:5'), []);
  assert.deepEqual(delivered.map(({ status, recipient }) => [status, recipient]), [
    ['open', 'mgl:8'], ['pending_approval', 'mgl:5'], ['approved', 'mgl:8']
  ]);
  revokeAdminProject();
  assert.equal((await request(path, { headers: admin })).status, 404);
});
test('screenshot and reply publish together with membership, mention and image limits', async t => {
  const {sqlite,env,request,signInEngineer,signInAdmin,removeProject}=fixture();
  t.after(()=>sqlite.close());
  const headers={'X-MGL-Review':'1','Content-Type':'application/json'};
  const owner={...headers,...await signInAdmin()}, employee={...headers,...await signInEngineer()};
  const doc='8'.repeat(32), revision='9'.repeat(32);
  sqlite.exec(`INSERT INTO documents VALUES('${doc}','Screenshot test','mgl:8');
    INSERT INTO document_projects VALUES('${doc}','mgl:9');
    INSERT INTO members VALUES('${doc}','mgl:8');
    INSERT INTO assets VALUES('plan.pdf','mgl:8',100,1,'2026-12-11');
    INSERT INTO revisions VALUES('${revision}','${doc}','mgl:8','plan.pdf','hash',1,'2026-12-11');`);
  const post=(path,actor,body)=>request(path,{method:'POST',headers:actor,body:JSON.stringify(body)});
  const issue=await (await post('/api/documents/'+doc+'/issues',owner,{assignee:'mgl:6',revision,page:1,
    instruction:'Check door',shape:{kind:'pin',points:[{x:.5,y:.5}]}})).json();
  const path='/api/issues/'+issue.id, route=path+'/screenshots';
  const files=new Map();
  env.FILES.put=async(key,bytes)=>{files.set(key,bytes);return {size:bytes.length};};
  env.FILES.get=async key=>({body:files.get(key),httpEtag:'image'});
  env.FILES.delete=async key=>files.delete(key);
  const jpeg=Buffer.from([255,216,255,192,0,11,8,0,24,6,64,1,1,17,0,255,217]);
  const screenshot=jpeg.toString('base64');
  const body={screenshot,text:'@Engineer шалгана уу',mentions:[{id:'mgl:6',start:0}]};
  assert.equal((await post(route,headers,body)).status,401);
  assert.equal((await post(route,owner,{...body,screenshot:'bad'})).status,400);
  assert.equal((await post(route,owner,{screenshot:'a'.repeat(769*1024)})).status,413);
  assert.equal((await post(route,owner,{...body,mentions:[{id:'mgl:7',start:0}]})).status,400);
  const oversized=Buffer.from(jpeg);
  oversized.writeUInt16BE(1601,9);
  assert.equal((await post(route,employee,{screenshot:oversized.toString('base64')})).status,400);
  assert.equal(files.size,0);
  // A failed attachment insert must not leave a comment, mention, file or reservation behind.
  sqlite.exec("CREATE TRIGGER fail_image BEFORE INSERT ON attachments BEGIN SELECT RAISE(ABORT,'Catalog item deleted'); END");
  assert.equal((await post(route,owner,body)).status,409);
  sqlite.exec('DROP TRIGGER fail_image');
  assert.equal(files.size,0);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM comments').get().n,0);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM assets').get().n,1);
  const saved=await post(route,owner,body);
  assert.equal(saved.status,200);
  const result=await saved.json(), comment=result.comments[0];
  assert.equal(result.version,0);
  assert.equal(comment.screenshot,result.attachments[0].id);
  assert.equal(comment.mentions[0].id,'mgl:6');
  const url=path+'/attachments/'+comment.screenshot+'?inline';
  const image=await request(url,{headers:employee});
  assert.equal(image.headers.get('Content-Type'),'image/jpeg');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()),jpeg);
  assert.equal((await (await post(route,employee,{screenshot})).json()).comments[1].text,'');
  const delta=await (await request('/api/documents/'+doc+'/issue-delta?id='+issue.id,{headers:employee})).json();
  assert.equal(delta[0].comments[0].screenshot,comment.screenshot);
  const edit=path+'/comments/'+comment.id;
  const caption=await request(edit,{method:'PATCH',headers:owner,body:JSON.stringify({version:0,text:''})});
  assert.equal((await caption.json()).comments[0].screenshot,comment.screenshot);
  const removed=await request(edit,{method:'DELETE',headers:owner,body:JSON.stringify({version:1})});
  const after=await removed.json();
  assert.equal(after.attachments.length,1);
  assert.equal((await request(url,{headers:employee})).status,404);
  assert.equal((await request(url.split('?')[0],{headers:owner})).status,404);
  assert.equal((await post(path+'/transition',employee,{version:0,target:'in_progress'})).status,200);
  const proof=after.comments[0].screenshot;
  assert.equal((await post(path+'/transition',employee,{version:1,target:'pending_approval',attachment:comment.id})).status,400);
  assert.equal((await post(path+'/transition',employee,{version:1,target:'pending_approval',attachment:proof})).status,200);
  const withdrawn=await request(path+'/comments/'+proof,{method:'DELETE',headers:employee,body:JSON.stringify({version:0})});
  assert.deepEqual((await withdrawn.json()).comments,[]);
  assert.equal((await request(path+'/attachments/'+proof,{headers:owner})).status,200);
  removeProject();
  assert.equal((await request(url,{headers:employee})).status,404);
  assert.equal((await post(route,employee,body)).status,404);
  assert.equal(files.size,2);
});

test('only the reply author can edit or withdraw it, with versioned audit, replay and current mentions',async t=>{
  const {sqlite,request,signInAdmin,signInEngineer,removeProject}=fixture();
  t.after(()=>sqlite.close());
  const headers={'X-MGL-Review':'1','Content-Type':'application/json'};
  const owner={...headers,...await signInAdmin()}, employee={...headers,...await signInEngineer()};
  const doc='a'.repeat(32),revision='b'.repeat(32),docPath='/api/documents/'+doc;
  sqlite.exec(`INSERT INTO documents VALUES('${doc}','Comments','mgl:8');
    INSERT INTO document_projects VALUES('${doc}','mgl:9');
    INSERT INTO members VALUES('${doc}','mgl:8');
    INSERT INTO assets VALUES('plan.pdf','mgl:8',100,1,'today');
    INSERT INTO revisions VALUES('${revision}','${doc}','mgl:8','plan.pdf','hash',1,'today');`);
  const write=(path,headers,body,method='POST')=>request(path,{headers,method,body:JSON.stringify(body)});
  const assign=async()=> (await write(docPath+'/issues',owner,{assignee:'mgl:6',revision,page:1,
    instruction:'Check door',shape:{kind:'pin',points:[{x:.5,y:.5}]}})).json();
  const issue=await assign(),other=await assign(),path='/api/issues/'+issue.id;
  const original=await (await write(path+'/comments',employee,{text:'Before'})).json();
  const reply=original.comments[0],route=path+'/comments/'+reply.id;
  const get=async path=>(await request(path,{headers:owner})).json();
  const inbox=async()=> (await get('/api/notifications?details=1')).filter(n=>n.kind==='mention');
  const cursor=(await get(docPath+'/changes')).seq;
  const body={text:'🚪 @ERP administrator шалгана уу',mentions:[{id:'mgl:8',start:3}],version:0};
  assert.equal(reply.version,0);
  for(const method of ['PATCH','DELETE']){
    assert.equal((await write(route,headers,body,method)).status,401);
    assert.equal((await write(route,owner,body,method)).status,403);
    assert.equal((await write(route.replace(issue.id,other.id),employee,body,method)).status,404);
    assert.equal((await write(route,employee,{...body,version:'0'},method)).status,400);
  }
  for(const text of [' ','wrong name','x'.repeat(4001)]){
    assert.equal((await write(route,employee,{...body,text},'PATCH')).status,400);
  }
  const updated=await (await write(route,employee,body,'PATCH')).json();
  assert.deepEqual(updated.history,original.history);
  const [edited]=updated.comments;
  assert.deepEqual([edited.id,edited.version,edited.created,edited.text],[reply.id,1,reply.created,body.text]);
  assert(edited.edited_at);
  assert.deepEqual(edited.mentions,[{id:'mgl:8',start:3,end:21}]);
  const [notice]=await inbox();
  assert.equal(notice.message,body.text);
  const receipt='/api/notifications/'+encodeURIComponent(notice.key)+'/read';
  assert.equal((await write(receipt,owner,{})).status,200);
  for(const method of ['PATCH','DELETE'])assert.equal((await write(route,employee,body,method)).status,409);
  assert.equal((await write(route,employee,{...body,version:1,text:body.text+'!'},'PATCH')).status,200);
  assert.deepEqual((await inbox()).map(n=>[n.message,n.seen]),[[body.text+'!',true]]);
  assert.equal((await write(route,employee,{text:'No mention',version:2},'PATCH')).status,200);
  assert.deepEqual(await inbox(),[]);
  assert.equal((await write(route,employee,{...body,version:3},'PATCH')).status,200);
  assert.equal((await inbox())[0].seen,false);
  const final=await (await write(route,employee,{version:4},'DELETE')).json();
  assert.deepEqual(final.comments,[]);
  assert.equal(final.version,0);
  assert.deepEqual(await inbox(),[]);
  assert.equal((await write(receipt,owner,{})).status,404);
  assert.equal((await write(route,employee,{...body,version:5},'PATCH')).status,404);
  assert.deepEqual((await get(docPath+'/issue-delta?id='+issue.id))[0].comments,[]);
  assert.deepEqual((await get(docPath+'/workspace')).issues[0].comments,[]);
  const events=(await get(docPath+'/changes?after='+cursor)).events;
  assert.deepEqual(events.map(e=>[e.kind,e.ref]),Array(5).fill(['comment',issue.id]));
  const history=sqlite.prepare('SELECT * FROM comment_changes WHERE comment=? ORDER BY version').all(reply.id);
  assert.equal(history[0].previous_text,'Before');
  assert.equal(history[4].previous_text,body.text);
  assert.equal(history[4].text,null);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM erp_notices').get().n,2);
  const next=await (await write(path+'/comments',employee,{text:'Second'})).json();
  removeProject();
  assert.equal((await write(path+'/comments/'+next.comments[0].id,employee,body,'PATCH')).status,404);
});

test('the work conversation replays replies and persists a text-only completion across rework', async t => {
  const { sqlite, env, request, setChallenge, signInEngineer, signInAdmin, removeProject } = fixture();
  t.after(() => sqlite.close());
  const headers = { 'X-MGL-Review': '1', 'Content-Type': 'application/json' };
  const start = await request('/api/auth/erp/start');
  const flow = start.headers.get('set-cookie').split(';')[0];
  setChallenge(new URL(start.headers.get('location')).searchParams.get('challenge'));
  const finish = await request('/api/auth/erp/callback', { method: 'POST', headers: { ...headers, Cookie: flow },
    body: JSON.stringify({ code: '6'.repeat(64) }) });
  assert.equal(finish.status, 200);
  const owner = { ...headers, Cookie: finish.headers.getSetCookie()[0].split(';')[0] };
  const employee = { ...headers, ...await signInEngineer() };
  const outsider = { ...headers, ...await signInAdmin() };
  const doc = '8'.repeat(32), revision = '9'.repeat(32);
  sqlite.exec(`INSERT INTO documents VALUES('${doc}','Conversation drawing','mgl:5');
    INSERT INTO document_projects VALUES('${doc}','mgl:9');
    INSERT INTO members VALUES('${doc}','mgl:5');
    INSERT INTO assets VALUES('conversation.pdf','mgl:5',100,1,'2026-12-11');
    INSERT INTO revisions VALUES('${revision}','${doc}','mgl:5','conversation.pdf','original',1,'2026-12-11');`);
  const post = (path, actor, body) => request(path, { method: 'POST', headers: actor, body: JSON.stringify(body) });
  const docPath = `/api/documents/${doc}`;
  const assigned = await post(docPath + '/issues', owner, { assignee: 'mgl:6', revision, page: 1,
    instruction: 'Move the door', shape: { kind: 'pin', points: [{ x: 0.5, y: 0.5 }] } });
  assert.equal(assigned.status, 200);
  const issue = await assigned.json(), path = '/api/issues/' + issue.id;
  const inbox = async actor => (await request('/api/notifications?details=1', { headers: actor })).json();
  const [assignment] = await inbox(employee);
  assert.equal(assignment.instruction, 'Move the door');
  assert.equal(assignment.title, 'Conversation drawing');
  assert.equal(assignment.page, 1);
  assert.equal(assignment.seen, false);
  const [summary] = await (await request('/api/notifications', { headers: employee })).json();
  assert.equal(summary.key, assignment.key);
  assert.equal(summary.instruction, undefined);
  assert.deepEqual(await inbox(outsider), []);
  const readPath = '/api/notifications/' + encodeURIComponent(assignment.key) + '/read';
  assert.equal((await post(readPath, owner, {})).status, 404);
  assert.equal((await post(readPath, employee, {})).status, 200);
  assert.equal((await inbox(employee))[0].seen, true);
  const cursor = (await (await request(docPath + '/workspace', { headers: owner })).json()).seq;
  const reply = (actor, text) => post(path + '/comments', actor, { text });
  assert.equal((await reply(outsider, 'No access')).status, 404);
  // Replies in the same millisecond must follow insertion order, even with descending IDs.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const ids = ['ffffffff-ffff-4fff-bfff-ffffffffffff', '00000000-0000-4000-8000-000000000001'];
  const random = t.mock.method(crypto, 'randomUUID', () => ids.shift());
  try {
    assert.equal((await reply(employee, 'Does the door swing change?')).status, 200);
    assert.equal((await reply(owner, 'Keep the existing swing.')).status, 200);
  } finally {
    random.mock.restore();
    t.mock.timers.reset();
  }
  const delta = await (await request(docPath + '/changes?after=' + cursor, { headers: employee })).json();
  assert.deepEqual(delta.events.map(event => [event.kind,event.ref]), [['comment',issue.id],['comment',issue.id]]);
  const thread = (await (await request(docPath + '/issue-delta?id=' + issue.id, { headers: employee })).json())[0];
  assert.equal(thread.comments[0].created, thread.comments[1].created);
  assert.deepEqual(thread.comments.map(comment => comment.text), ['Does the door swing change?','Keep the existing swing.']);

  const notices = [];
  env.ERP_AUTH.deliverNotice = async notice => { notices.push(notice); return 'accepted'; };
  const candidates = await request(docPath + '/mentionable',{headers:owner});
  assert.deepEqual(await candidates.json(),[{id:'mgl:6',name:'Engineer'}]);
  assert.equal((await request(docPath + '/mentionable',{headers:outsider})).status,404);
  const mention = (text,mentions) => post(path+'/comments',owner,{text,mentions});
  for (const [id,label] of [['mgl:8','ERP administrator'],['mgl:5','ERP reviewer'],['mgl:6','EngineerX']]) {
    assert.equal((await mention('@'+label,[{id,start:0}])).status,400);
  }
  const refs = [{id:'mgl:6',start:3},{id:'mgl:6',start:14}];
  const text = '🚪 @Engineer, @Engineer!';
  const mentioned = await mention(text,refs);
  assert.equal(mentioned.status,200);
  const result = await mentioned.json();
  assert.equal(result.comments.length,3);
  assert.equal(result.version,issue.version);
  assert.deepEqual(result.comments.at(-1).mentions,refs.map(r=>({...r,end:r.start+9})));
  const alerts = (await inbox(employee)).filter(x=>x.kind==='mention');
  assert.equal(alerts.length,1);
  assert.equal(alerts[0].comment_id,result.comments.at(-1).id);
  assert.equal(alerts[0].message,text);
  const markRead = '/api/notifications/'+encodeURIComponent(alerts[0].key)+'/read';
  assert.equal((await post(markRead,owner,{})).status,404);
  assert.equal((await post(markRead,employee,{})).status,200);
  assert.equal((await inbox(employee)).find(x=>x.kind==='mention').seen,true);
  // A third member joins the discussion without changing the assignment or workflow.
  sqlite.prepare('INSERT INTO members VALUES(?,?)').run(doc,'mgl:8');
  const third = await mention('@ERP administrator, @Engineer', [{id:'mgl:8',start:0},{id:'mgl:6',start:20}]);
  assert.equal(third.status,200);
  assert.equal((await third.json()).assignee,'mgl:6');
  const [invitation] = await inbox(outsider);
  assert.equal(invitation.kind,'mention');
  assert.equal(invitation.seen,false);
  assert.equal((await request(path,{headers:outsider})).status,200);
  sqlite.prepare('DELETE FROM members WHERE doc=? AND actor=?').run(doc,'mgl:8');
  assert.deepEqual(await inbox(outsider),[]);
  assert.equal((await post('/api/notifications/'+encodeURIComponent(invitation.key)+'/read',outsider,{})).status,404);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM erp_notices').get().n,1);
  const transition = (actor, body) => post(path + '/transition', actor, body);
  assert.equal((await transition(employee, { target:'pending_approval', version:0 })).status, 400);
  assert.equal((await transition(employee, { target:'pending_approval', version:0, note:'  ' })).status, 400);
  assert.equal((await transition(owner, { target:'pending_approval', version:0, note:'Not mine' })).status, 403);
  const sent = await transition(employee, { target:'pending_approval', version:0, note:'Moved it 300 mm to clear the beam.' });
  assert.equal(sent.status, 200);
  assert.equal((await sent.json()).history.at(-1).note, 'Moved it 300 mm to clear the beam.');
  const [submission] = await inbox(owner);
  assert.equal(submission.note, 'Moved it 300 mm to clear the beam.');
  assert.equal(submission.instruction, 'Move the door');
  assert.equal(notices.at(-1).recipient, 'mgl:5');
  const work = async (actor, suffix='') => (await (await request('/api/my-work' + suffix, { headers:actor })).json());
  assert.equal((await work(employee)).length, 0);
  assert.equal((await work(employee,'?history=1'))[0].status, 'pending_approval');
  assert.equal((await work(owner))[0].id, issue.id);
  assert.equal((await transition(employee,{target:'approved',version:1})).status, 403);
  assert.equal((await transition(owner,{target:'revision_requested',version:1,reason:'Confirm the clear opening.'})).status, 200);
  assert.equal((await inbox(employee))[0].reason, 'Confirm the clear opening.');
  assert.equal((await work(employee))[0].status, 'revision_requested');
  assert.equal((await transition(employee,{target:'pending_approval',version:2,note:'Checked: the clear opening is 900 mm.'})).status, 200);
  assert.equal((await transition(owner,{target:'approved',version:3})).status, 200);
  assert.equal((await work(employee,'?history=1'))[0].status, 'approved');
  assert.deepEqual(await work(outsider,'?history=1'), []);
  const steps = (await (await request(path,{headers:owner})).json()).history;
  assert.deepEqual(steps.filter(event=>event.note).map(event=>event.note), [
    'Moved it 300 mm to clear the beam.', 'Checked: the clear opening is 900 mm.'
  ]);
  removeProject();
  assert.deepEqual(await inbox(employee), []);
});

test('Revit links are versioned, authorized, replayed and excluded from notifications',async t=>{
  const {sqlite,request,setChallenge,signInEngineer,signInAdmin,removeProject}=fixture();
  t.after(()=>sqlite.close());
  const start=await request('/api/auth/erp/start');
  setChallenge(new URL(start.headers.get('location')).searchParams.get('challenge'));
  const headers={'X-MGL-Review':'1','Content-Type':'application/json'};
  const finish=await request('/api/auth/erp/callback',{method:'POST',
    headers:{...headers,Cookie:start.headers.get('set-cookie').split(';')[0]},
    body:JSON.stringify({code:'6'.repeat(64)})});
  const owner={...headers,Cookie:finish.headers.getSetCookie()[0].split(';')[0]};
  const engineer={...headers,...await signInEngineer()},admin={...headers,...await signInAdmin()};
  const doc='2'.repeat(32),revision='3'.repeat(32);
  sqlite.exec(`INSERT INTO documents VALUES('${doc}','Revit plan','mgl:5');
    INSERT INTO document_projects VALUES('${doc}','mgl:9');
    INSERT INTO members VALUES('${doc}','mgl:5'),('${doc}','mgl:8');
    INSERT INTO assets VALUES('original.pdf','mgl:5',100,1,'2026-12-11');
    INSERT INTO revisions VALUES('${revision}','${doc}','mgl:5','original.pdf','hash',1,'2026-12-11');`);
  const base='/api/documents/'+doc;
  const issue=await (await request(base+'/issues',{method:'POST',headers:owner,
    body:JSON.stringify({revision,page:1,assignee:'mgl:6',instruction:'Check this element',
      shape:{kind:'pin',points:[{x:0.5,y:0.5}]}})})).json();
  const path='/api/issues/'+issue.id;
  const put=(headers,version,target)=>request(path+'/revit',{method:'PUT',headers,body:JSON.stringify({version,target})});
  const uid='12345678-0000-4567-8000-0123456789ab-';
  const target={model:'c'.repeat(64),view:uid+'00000012',element:uid+'0000000000000034'};
  const sync=async headers=>(await request('/api/revit/corrections',{headers})).json();
  assert.equal((await request('/api/revit/corrections?after=bad',{headers:owner})).status,400);
  assert.deepEqual((await sync(owner)).items,[]);
  assert.equal((await sync(engineer)).items[0].mine,1);
  assert.equal((await put(admin,0,target)).status,403);
  for(const invalid of [undefined,{}, {...target,element:target.view},{...target,model:'file:///model'},
    {...target,view:'bad'},{...target,path:'bad'}])assert.equal((await put(owner,0,invalid)).status,400);
  const linked=await (await put(engineer,0,target)).json();
  assert.deepEqual(linked.revit,target);
  const desktop=await sync(owner);
  assert.equal(desktop.actor,'mgl:5');
  assert.deepEqual(desktop.items[0].revit,target);
  assert.equal(desktop.items[0].mine,0);
  assert.equal(desktop.items[0].history,undefined);
  assert.deepEqual((await (await request('/api/revit/corrections?after='+issue.id,{headers:engineer})).json()).items,[]);
  assert.equal(linked.status,'open');
  assert.equal(linked.version,1);
  assert.equal((await put(owner,0,null)).status,409);
  assert.equal((await (await put(owner,1,target)).json()).version,1);
  assert.deepEqual((await (await request(base+'/workspace',{headers:owner})).json()).issues[0].revit,target);
  const delta=await (await request(base+'/issue-delta?id='+issue.id,{headers:engineer})).json();
  assert.equal(delta[0].history.at(-1).kind,'revit_linked');
  const cleared=await (await put(owner,1,null)).json();
  assert.equal(cleared.revit,null);
  assert.equal((await sync(engineer)).items[0].unlinked,1);
  assert.deepEqual((await sync(owner)).items,[]);
  assert.deepEqual(cleared.history.at(-1).previous,target);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM erp_notices').get().n,1);
  assert.equal((await (await request('/api/notifications',{headers:engineer})).json()).length,1);
  assert.deepEqual(await (await request('/api/notifications',{headers:owner})).json(),[]);
  removeProject();
  assert.equal((await put(engineer,2,target)).status,404);
  assert.deepEqual((await sync(engineer)).items,[]);
});

test('only the markup author can delete it, with audit, live removal and notification cancellation', async t => {
  const { sqlite, env, request, setChallenge, signInEngineer, signInAdmin } = fixture();
  t.after(() => sqlite.close());
  const headers = { 'X-MGL-Review': '1', 'Content-Type': 'application/json' };
  const start = await request('/api/auth/erp/start');
  setChallenge(new URL(start.headers.get('location')).searchParams.get('challenge'));
  const finish = await request('/api/auth/erp/callback', { method: 'POST',
    headers: { ...headers, Cookie: start.headers.get('set-cookie').split(';')[0] },
    body: JSON.stringify({ code: '6'.repeat(64) }) });
  assert.equal(finish.status, 200);
  const author = { ...headers, Cookie: finish.headers.getSetCookie()[0].split(';')[0] };
  const employee = { ...headers, ...await signInEngineer() };
  const otherAdmin = { ...headers, ...await signInAdmin() };
  const doc = '7'.repeat(32), revision = '9'.repeat(32), attachment = '5'.repeat(32);
  sqlite.exec(`INSERT INTO documents VALUES('${doc}','Markup drawing','mgl:5');
    INSERT INTO document_projects VALUES('${doc}','mgl:9');
    INSERT INTO members VALUES('${doc}','mgl:5'),('${doc}','mgl:8');
    INSERT INTO assets VALUES('original.pdf','mgl:5',100,1,'2026-12-11');
    INSERT INTO revisions VALUES('${revision}','${doc}','mgl:5','original.pdf','hash',1,'2026-12-11');`);
  env.ERP_AUTH.deliverNotice = async () => { throw Error('Temporary ERP outage'); };
  const log = t.mock.method(console, 'warn', () => {});
  const assign = await request(`/api/documents/${doc}/issues`, { method: 'POST', headers: author,
    body: JSON.stringify({ assignee:'mgl:6',revision,page:1,instruction:'Remove this obsolete markup',
      shape:{kind:'pin',points:[{x:0.5,y:0.5}]} }) });
  log.mock.restore();
  assert.equal(assign.status, 200);
  const issue = await assign.json(), path = '/api/issues/' + issue.id;
  sqlite.exec(`INSERT INTO assets VALUES('proof.pdf','mgl:6',40,1,'2026-12-11');
    INSERT INTO attachments VALUES('${attachment}','${issue.id}','mgl:6','Proof','proof.pdf','2026-12-11');`);
  assert.equal((await request(path+'/transition',{method:'POST',headers:employee,
    body:JSON.stringify({version:0,target:'in_progress'})})).status,200);
  assert.equal((await (await request('/api/my-work',{headers:employee})).json()).length,1);
  const cursor=(await (await request(`/api/documents/${doc}/workspace`,{headers:author})).json()).seq;
  const remove=(actor,version)=>request(path+'/markup',{method:'DELETE',headers:actor,body:JSON.stringify({version})});
  assert.equal((await remove(employee,1)).status,403);
  assert.equal((await remove(otherAdmin,1)).status,403);
  assert.equal((await remove(author,0)).status,409);
  assert.equal(sqlite.prepare('SELECT outcome FROM erp_notices').get().outcome,null);

  const result=await remove(author,1);
  assert.equal(result.status,200);
  const deleted=await result.json();
  assert.deepEqual(deleted,{id:issue.id,document_id:doc,version:2,deleted_at:deleted.deleted_at});
  assert(deleted.deleted_at);
  assert.equal((await remove(author,2)).status,404);
  assert.equal((await request(path,{headers:author})).status,404);
  assert.equal((await request(path+'/attachments/'+attachment,{headers:employee})).status,404);
  assert.equal((await request(path+'/comments',{method:'POST',headers:employee,body:JSON.stringify({text:'Gone'})})).status,404);
  assert.deepEqual(await (await request('/api/my-work',{headers:employee})).json(),[]);
  assert.deepEqual(await (await request('/api/notifications',{headers:employee})).json(),[]);
  assert.deepEqual(await (await request(`/api/documents/${doc}/issues`,{headers:employee})).json(),[]);
  assert.deepEqual((await (await request(`/api/documents/${doc}/changes?after=${cursor}`,{headers:employee})).json()).events
    .map(event=>[event.kind,event.ref]),[['issue',issue.id]]);
  assert.deepEqual(await (await request(`/api/documents/${doc}/issue-delta?id=${issue.id}`,{headers:employee})).json(),[deleted]);
  assert.equal(sqlite.prepare('SELECT outcome FROM erp_notices').get().outcome,'skipped');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM attachments').get().n,1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM revisions').get().n,1);
  assert.equal(sqlite.prepare("SELECT json_extract(body,'$.kind') AS kind FROM issue_events ORDER BY version DESC LIMIT 1").get().kind,'markup_deleted');
  assert.throws(()=>sqlite.prepare("INSERT INTO comments VALUES('race',?,'mgl:6','late','2026-12-11')").run(issue.id),/Markup deleted/);
});

test('every PDF size uses multipart parts that stream into R2 without Worker hashing', async t => {
  const { sqlite, env, request, signInAdmin } = fixture();
  t.after(() => sqlite.close());
  // Workers runtime stream that enforces the declared body length.
  globalThis.FixedLengthStream ??= class extends TransformStream {
    constructor(length) {
      let seen = 0;
      super({ transform(chunk, controller) { seen += chunk.length; controller.enqueue(chunk); },
        flush() { if (seen !== length) throw Error('Length mismatch'); } });
    }
  };
  const headers = { 'X-MGL-Review': '1', 'Content-Type': 'application/json', ...await signInAdmin() };
  const objects = new Map(), parts = new Map();
  env.FILES.createMultipartUpload = async (key, options) => ({ uploadId: 'r2-' + key, key, options });
  env.FILES.resumeMultipartUpload = key => ({
    async uploadPart(number, body) {
      const data = new Uint8Array(await new Response(body).arrayBuffer());
      parts.set(number, data);
      return { partNumber: number, etag: 'etag-' + number + '-' + data.length };
    },
    async complete(list) {
      const data = Buffer.concat(list.map(({ partNumber }) => parts.get(partNumber)));
      const object = { size: data.length, etag: 'multipart-etag', customMetadata: { upload: 'a'.repeat(32) } };
      objects.set(key, object);
      return object;
    },
    async abort() {}
  });
  env.FILES.head = async key => objects.get(key) ?? null;
  const pdf = Buffer.from('%PDF-1.7\n' + 'x'.repeat(300));
  const start = await request('/api/pdf-uploads?title=Small%20plan&project=mgl:9&share=project', { method: 'POST', headers,
    body: JSON.stringify({ id: 'a'.repeat(32), bytes: pdf.length, pages: 1, fileKey: 'b'.repeat(64) }) });
  assert.equal(start.status, 200, await start.clone().text());
  assert.deepEqual(await start.json(), { id: 'a'.repeat(32), partSize: 8 * 1024 ** 2, uploadedParts: [] });
  const put = (body, length = body.length) => request(`/api/pdf-uploads/${'a'.repeat(32)}/parts/1`, { method: 'PUT',
    headers: { ...headers, 'Content-Type': 'application/pdf', 'Content-Length': String(length) }, body });
  assert.equal((await put(Buffer.from('not a pdf'.padEnd(pdf.length)))).status, 400);
  assert.equal((await put(pdf.subarray(0, 10), 10)).status, 400);
  assert.equal((await put(pdf)).status, 200);
  const complete = await request(`/api/pdf-uploads/${'a'.repeat(32)}/complete`, { method: 'POST', headers });
  assert.equal(complete.status, 200, await complete.clone().text());
  const { document, revision, pages } = await complete.json();
  assert.equal(pages, 1);
  const stored = sqlite.prepare('SELECT r.doc,r.sha256,u.content_etag,j.state FROM revisions r JOIN pdf_uploads u ON u.revision_id=r.id JOIN review_preview_jobs j ON j.revision=r.id WHERE r.id=?').get(revision);
  assert.deepEqual({ ...stored }, { doc: document, sha256: '', content_etag: 'multipart-etag', state: 'queued' });
  assert.equal((await request('/api/upload?title=Old', { method: 'POST', headers, body: pdf })).status, 404);
  assert.deepEqual(Object.keys(await (await request('/api/auth/config')).json()), ['mode', 'pdfLimit', 'pdfPartSize', 'attachmentLimit']);
});

test('prepared sheets accept lossless WebP, serve it from the same URL and reject lossy or mixed images', async t => {
  const { sqlite, env, request, signInEngineer } = fixture();
  t.after(() => sqlite.close());
  const headers = await signInEngineer();
  const revision = 'b'.repeat(32), drawing = 'c'.repeat(32);
  sqlite.exec(`INSERT INTO documents VALUES('${drawing}','WebP plan','reviewer');
    INSERT INTO document_projects VALUES('${drawing}','mgl:9');
    INSERT INTO members VALUES('${drawing}','mgl:6');
    INSERT INTO assets VALUES('revisions/${revision}/original.pdf','reviewer',100,1,'2026-12-21');
    INSERT INTO revisions VALUES('${revision}','${drawing}','reviewer','revisions/${revision}/original.pdf','hash',2,'2026-12-21');`);
  const files = new Map();
  env.FILES.put = async (key, data, options) => files.set(key, { data, type: options?.httpMetadata?.contentType });
  env.FILES.get = async key => files.has(key) ? { size: files.get(key).data.length, body: files.get(key).data } : null;
  env.FILES.head = async key => files.has(key) ? { size: files.get(key).data.length } : null;
  const webp = (width, height, chunk = 'VP8L') => {
    const image = new Uint8Array(40);
    const view = new DataView(image.buffer);
    image.set(new TextEncoder().encode('RIFF'), 0);
    view.setUint32(4, image.length - 8, true);
    image.set(new TextEncoder().encode('WEBP' + chunk), 8);
    view.setUint32(16, image.length - 20, true);
    image[20] = 0x2f;
    view.setUint32(21, (width - 1) | ((height - 1) << 14), true);
    return image;
  };
  const png = (width, height) => {
    const image = new Uint8Array(33);
    const view = new DataView(image.buffer);
    [0x89504e47, 0x0d0a1a0a, 13, 0x49484452, width, height].forEach((n, i) => view.setUint32(i * 4, n));
    return image;
  };
  const upload = (page, fit, thumb) => {
    const body = new Uint8Array(4 + fit.length + thumb.length);
    new DataView(body.buffer).setUint32(0, fit.length);
    body.set(fit, 4);
    body.set(thumb, 4 + fit.length);
    return request(`/api/revisions/${revision}/prepared/${page}`, { method: 'PUT', body,
      headers: { ...headers, 'X-MGL-Review': '1', 'X-Review-Geometry': '[800,400,2,null]' } });
  };
  assert.equal((await upload(1, webp(1600, 800, 'VP8 '), webp(192, 96, 'VP8 '))).status, 422);
  assert.equal((await upload(1, webp(1600, 800), png(192, 96))).status, 422);
  assert.equal((await upload(1, webp(1600, 799), webp(192, 96))).status, 422);
  assert.equal((await upload(1, webp(1600, 800), webp(192, 96))).status, 200);
  assert.equal((await upload(2, png(1600, 800), png(192, 96))).status, 200);
  assert.deepEqual([...files].map(([key, { type }]) => [key.split('/').slice(-2).join('/'), type]), [
    ['1/fit.webp', 'image/webp'], ['1/thumb.webp', 'image/webp'], ['2/fit.png', 'image/png'], ['2/thumb.png', 'image/png']]);
  for (const [page, type] of [[1, 'image/webp'], [2, 'image/png']]) {
    for (const kind of ['fit', 'thumb']) {
      const response = await request(`/api/revisions/${revision}/prepared/${page}/${kind}.png`, { headers });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), type);
    }
  }
  assert.equal(sqlite.prepare('SELECT state FROM review_preview_jobs').get().state, 'ready');
});
