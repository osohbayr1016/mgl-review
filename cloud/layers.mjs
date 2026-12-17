import { idPattern, nonempty, now, require } from './http.mjs';
import { defaultLayout, effectiveLayers, rows } from '../web/layer-model.mjs';

export const layerColumn = `(SELECT json_object('version',version,'layout',json(layout)) FROM review_layers WHERE revision=r.id) AS layers`;
const key = /^(?:base|[0-9a-f]{32}|pdf-(?:g\d+|\d+R\d*))$/;
const color = value => value === null || (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value));
const opacity = value => Number.isInteger(value) && value >= 0 && value <= 100;
const bool = value => typeof value === 'boolean';

function validateViews(views) {
  require(Array.isArray(views) && views.length <= 32, 400, 'Use up to 32 saved views');
  const names = new Set();
  return views.map(view => {
    const name = nonempty(view?.name, 80, 'view name');
    require(!names.has(name), 400, 'Duplicate view name');
    names.add(name);
    const settings = view.settings;
    require(settings && typeof settings === 'object' && !Array.isArray(settings), 400, 'Invalid settings');
    for (const [id, options] of Object.entries(settings)) {
      require(key.test(id) && options && typeof options === 'object' && !Array.isArray(options), 400, 'Invalid layer');
      for (const [field, value] of Object.entries(options)) {
        const valid = ['visible','print','export','locked'].includes(field) ? bool(value)
          : field === 'color' ? color(value) : field === 'opacity' && opacity(value);
        require(valid && (id.startsWith('pdf-') || ['visible','print','export'].includes(field)), 400, 'Invalid layer option');
      }
    }
    return { name, settings };
  });
}

function validateLayout(layout, previous) {
  require(Array.isArray(layout?.nodes) && layout.nodes.length <= 256, 400, 'Use up to 256 layers and groups');
  const ids = new Set();
  const nodes = layout.nodes.map(n => {
    require(n && typeof n.id === 'string' && (n.id === 'base' || idPattern.test(n.id)) && !ids.has(n.id) &&
      bool(n.group) && bool(n.locked) && color(n.color) && opacity(n.opacity) && (n.id !== 'base' || !n.group),
      400, 'Invalid markup layer');
    ids.add(n.id);
    return {id:n.id, name:nonempty(n.name,80,'layer name'), parent:n.parent,
      group:n.group, locked:n.locked, color:n.color, opacity:n.opacity};
  });
  const flat = rows(nodes);
  require(ids.has('base') && flat.length === nodes.length && flat.every(r => r.depth < 8), 400, 'Invalid layer tree');
  const before = effectiveLayers(previous.nodes), after = effectiveLayers(nodes);
  const removed = previous.nodes.filter(n => !ids.has(n.id));
  require(removed.length <= 1, 400, 'Remove one layer at a time');
  for (const node of previous.nodes) {
    const next = nodes.find(n => n.id === node.id);
    require(!next || node.group === next.group, 400, 'Invalid layer type');
    if (before.get(node.id).locked) {
      require(next && node.name === next.name && node.color === next.color && node.opacity === next.opacity &&
        node.parent === next.parent, 409, 'Unlock this layer first');
    }
  }
  if (removed.length && !removed[0].group) require(!after.get('base').locked, 409, 'Unlock the default layer first');
  return {layout:{nodes,views:validateViews(layout.views)}, removed:removed[0]?.id};
}

export async function readLayers(db, revision, actor) {
  const [state, personal, assignments] = await db.batch([
    db.prepare('SELECT version,layout FROM review_layers WHERE revision=?').bind(revision.id),
    db.prepare('SELECT version,views FROM review_personal_views WHERE revision=? AND actor=?').bind(revision.id, actor.id),
    db.prepare(`SELECT id,layer_id FROM issues WHERE document_id=? AND revision_id=? AND deleted_at IS NULL
      UNION ALL SELECT id,layer_id FROM shared_markups WHERE document_id=? AND revision_id=? AND deleted_at IS NULL`)
      .bind(revision.doc, revision.id, revision.doc, revision.id)
  ]);
  const row = state.results[0], mine = personal.results[0];
  return {version:row?.version ?? 0, layout:row ? JSON.parse(row.layout) : defaultLayout(),
    personalVersion:mine?.version ?? 0, personal:mine ? JSON.parse(mine.views) : [],
    assignments:Object.fromEntries(assignments.results.map(i => [i.id,i.layer_id]))};
}

export async function writeLayers(db, revision, actor, body) {
  const {version} = body;
  require(Number.isSafeInteger(version) && version >= 0, 400, 'Layer version required');
  const stale = 'Layers changed in another tab. Check the current layers and try again.';
  if (body.personal !== undefined) {
    const views = validateViews(body.personal);
    const result = await db.prepare(`INSERT INTO review_personal_views(revision,actor,version,views)
      SELECT ?1,?2,?3+1,?4 WHERE ?3=0 OR EXISTS(SELECT 1 FROM review_personal_views WHERE revision=?1 AND actor=?2)
      ON CONFLICT(revision,actor) DO UPDATE SET version=excluded.version,views=excluded.views
      WHERE review_personal_views.version=?3`).bind(revision.id,actor.id,version,JSON.stringify(views)).run();
    require(result.meta.changes === 1, 409, stale);
    return {personalVersion:version+1,personal:views};
  }
  const owner = await db.prepare('SELECT owner FROM documents WHERE id=?').bind(revision.doc).first('owner');
  require(actor.role === 'reviewer' && owner === actor.id, 403, 'Drawing owner required');
  const current = await db.prepare('SELECT version,layout FROM review_layers WHERE revision=?').bind(revision.id).first();
  require(version === (current?.version ?? 0), 409, stale);
  const previous = current ? JSON.parse(current.layout) : defaultLayout();
  const {layout,removed} = body.move ? {layout:previous} : validateLayout(body.layout,previous);
  const styles = effectiveLayers(layout.nodes);
  const locked = [...styles.values()].filter(n => n.locked).map(n => n.id);
  const operation = {removed};
  if (body.move) {
    const {ids,to} = body.move, dest = styles.get(to);
    require(Array.isArray(ids) && ids.length > 0 && ids.length <= 3000 && new Set(ids).size === ids.length &&
      ids.every(id => typeof id === 'string' && idPattern.test(id)) && dest && !dest.group && !dest.locked, 400, 'Choose an unlocked markup layer and valid objects');
    const rows = await db.prepare(`SELECT id FROM shared_markups WHERE document_id=? AND revision_id=?
      AND id IN (SELECT value FROM json_each(?))`).bind(revision.doc,revision.id,JSON.stringify(ids)).all();
    const markupIds = new Set(rows.results.map(row => row.id));
    Object.assign(operation,{ids:ids.filter(id => !markupIds.has(id)),markupIds:[...markupIds],to});
  }
  const result = await db.prepare(`INSERT INTO review_layers(revision,version,layout,locked,actor,changed,operation)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(revision) DO UPDATE SET version=excluded.version,layout=excluded.layout,
    locked=excluded.locked,actor=excluded.actor,changed=excluded.changed,operation=excluded.operation
    WHERE review_layers.version=excluded.version-1`).bind(revision.id, version+1, JSON.stringify(layout),
    JSON.stringify(locked),actor.id,now(),JSON.stringify(operation)).run();
  require(result.meta.changes > 0, 409, stale);
  return {document_id:revision.doc, version:version+1, layout};
}
