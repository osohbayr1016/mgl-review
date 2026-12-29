// Synthetic pre-migration revision for the layer API and Edge regressions.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { digest } from './http.mjs';

export const doc = 'a'.repeat(32), revision = 'b'.repeat(32), issue = 'c'.repeat(32);
export function drawing(extra='') {
  const art = '/OC /A BDC 1 0 0 rg 30 40 100 100 re f EMC\n/OC /B BDC 0 0 1 rg 210 40 100 100 re f EMC\n'+extra;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [5 0 R 6 0 R] /D << /Order [[(Design) 5 0 R 6 0 R]] /OFF [6 0 R] >> >> >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 460 380] /CropBox [10 20 410 320] /Rotate 90 /UserUnit 2 /Resources << /Properties << /A 5 0 R /B 6 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${art.length} >>\nstream\n${art}endstream`,
    '<< /Type /OCG /Name (Walls) >>','<< /Type /OCG /Name (Doors) >>'
  ];
  let source = '%PDF-1.7\n';
  const offsets = objects.map((body,i) => {
    const pos = source.length;
    source += `${i+1} 0 obj\n${body}\nendobj\n`;
    return String(pos).padStart(10,'0')+' 00000 n \n';
  });
  return Buffer.from(source+'xref\n0 7\n0000000000 65535 f \n'+offsets.join('')+
    'trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n'+source.length+'\n%%EOF\n');
}

export async function fixture(worker,source=drawing()) {
  const sqlite = new DatabaseSync(':memory:');
  const migrate = file => sqlite.exec(readFileSync(new URL('./migrations/'+file+'.sql',import.meta.url),'utf8'));
  for (const name of ['0001_review','0002_erp_auth','0003_pdf_uploads','0004_erp_notices','0005_native_raster_pages',
    '0006_prepared_pdf_pages','0007_deleted_markups','0008_review_folders','0009_batch_document_uploads']) migrate(name);
  const cookies = {};
  for (const actor of ['owner','peer','other']) {
    const token = crypto.randomUUID().replaceAll('-','').repeat(2);
    cookies[actor] = '__Host-mgl_review='+token;
    sqlite.prepare('INSERT INTO accounts VALUES(?,?,?,?,9999999999)').run(actor,actor,actor === 'peer'?'employee':'reviewer',actor);
    sqlite.prepare('INSERT INTO sessions VALUES(?,?,9999999999,0)').run(await digest(token),actor);
  }
  sqlite.exec(`INSERT INTO documents VALUES('${doc}','Layers drawing','owner');
    INSERT INTO members VALUES('${doc}','owner'),('${doc}','peer');
    INSERT INTO assets VALUES('original.pdf','owner',${source.length},1,'2026-12-11');
    INSERT INTO revisions VALUES('${revision}','${doc}','owner','original.pdf','hash',1,'2026-12-11');
    INSERT INTO review_prepared_pages VALUES('${revision}',1,600,800,1);
    UPDATE review_preview_jobs SET state='ready';
    INSERT INTO issues(id,document_id,revision_id,page,instruction,shape,assignee,reviewer,priority,status,version,event)
    VALUES('${issue}','${doc}','${revision}',1,'Review','{"kind":"pin","points":[{"x":0.6,"y":0.55}]}','peer','owner','normal','open',0,'{"recipient":"peer","actor":"owner","after":"open"}');`);
  migrate('0010_review_layers');
  migrate('0011_catalog_deletions');
  migrate('0012_issue_revit');
  migrate('0014_shared_markups');
  migrate('0013_reactions');
  migrate('0015_sheet_reviews');
  migrate('0016_sheet_names');
  migrate('0017_correction_numbers');
  migrate('0018_comment_mentions');
  migrate('0019_catalog_moves');
  migrate('0020_folder_renames');
  migrate('0021_comment_changes');
  migrate('0022_document_renames');
  const db = {
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      const bound = (...values) => ({
        bind:bound, run:async () => ({meta:statement.run(...values)}),
        first:async column => {
          const row = statement.get(...values);
          return (column ? row?.[column] : row) ?? null;
        },
        all:async () => ({success:true,results:statement.all(...values)}),
        execute:() => ({success:true,results:statement.all(...values)})
      });
      return bound();
    },
    batch:async queries => {
      sqlite.exec('BEGIN');
      try {
        const result = queries.map(q => q.execute());
        sqlite.exec('COMMIT');
        return result;
      } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    }
  };
  const hits = {full:0,range:0,fit:0};
  const env = {DB:{withSession:() => db},PRODUCTION_HOST:'layers.test',FILES:{
    get:async (key,{range}={}) => {
      if (key.endsWith('.png')) {
        if (key.endsWith('fit.png')) hits.fit++;
        const body = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
        return {body,size:body.length};
      }
      // Like R2, a missing key (such as a WebP overview never stored) is null.
      if (key !== 'original.pdf') return null;
      hits[range?'range':'full']++;
      return {body:range ? source.subarray(range.offset,range.offset+range.length) : source,size:source.length,httpEtag:'fixture'};
    }
  }};
  const request = (path,actor='owner',method='GET',body,range) => worker.fetch(new Request('https://layers.test/api/'+path,{
    headers:{Cookie:cookies[actor] ?? '', 'X-MGL-Review':'1','Content-Type':'application/json', ...(range?{Range:range}:{})},
    method,body:body && JSON.stringify(body)
  }),env,{waitUntil:()=>{}});
  return {sqlite,hits,request};
}
