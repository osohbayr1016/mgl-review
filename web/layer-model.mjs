export const baseLayer = () => ({ id:'base', name:'Markups', parent:null, group:false, locked:false, color:null, opacity:100 });
export const defaultLayout = () => ({ nodes:[baseLayer()], views:[] });
export const isNative = id => id.startsWith('pdf-');
export const layerId = item => item.layer_id || 'base';

// The tree is stored as an ordered list. Sibling order is front to back.
export function rows(nodes, parent = null, depth = 0) {
  const out = [];
  for (const node of nodes) if (node.parent === parent) {
    out.push({ node, depth });
    if (node.group) out.push(...rows(nodes, node.id, depth + 1));
  }
  return out;
}

export function ancestors(nodes, id) {
  const byId = new Map(nodes.map(node => [node.id,node]));
  const result = [];
  for (let node = byId.get(id); node; node = byId.get(node.parent)) {
    if (result.includes(node)) throw Error('A group cannot contain itself');
    result.unshift(node);
  }
  return result;
}

export function place(nodes, id, parent, before = null) {
  const node = nodes.find(n => n.id === id);
  if (!node || id === before) return nodes;
  if (parent && !nodes.some(n => n.id === parent && n.group)) throw Error('Choose a group');
  const rest = nodes.filter(n => n.id !== id);
  const index = rest.findIndex(n => n.id === before && n.parent === parent);
  rest.splice(index < 0 ? rest.length : index, 0, {...node, parent});
  if (ancestors(rest,id).some(n => n.locked)) throw Error('Unlock this group first');
  if (rows(rest).some(r => r.depth > 7)) throw Error('Use up to eight levels');
  return rest;
}

export function withoutLayer(nodes, id) {
  if (id === 'base') throw Error('Keep the default markup layer');
  const node = nodes.find(n => n.id === id);
  return rows(nodes).map(r => r.node).filter(n => n.id !== id)
    .map(n => n.parent === id ? {...n, parent:node.parent} : n);
}

export function nativeTree(config) {
  const nodes = [], seen = new Set();
  let groups = 0;
  function add(order, parent = null) {
    for (const entry of order ?? []) {
      if (typeof entry === 'string') {
        const group = config.getGroup(entry);
        if (!group || seen.has(entry)) continue;
        seen.add(entry);
        nodes.push({ ...baseLayer(), id:'pdf-'+entry, ref:entry, parent, name:group.name || entry,
          visible:group.visible, print:group.usage?.print?.printState !== 'OFF',
          radio:[...new Set((group.rbGroups ?? []).flatMap(set => [...set].map(id => 'pdf-'+id)))] });
      } else if (entry?.order) {
        if (!entry.name) { add(entry.order,parent); continue; }
        const id = 'pdf-g'+(++groups);
        nodes.push({ ...baseLayer(), id, parent, group:true, name:entry.name });
        add(entry.order,id);
      }
    }
  }
  add(config.getOrder());
  add([...config].map(([id]) => id));
  return nodes;
}

export function effectiveLayers(nodes, settings = {}, isolate = null) {
  const byId = new Map(), path = new Set(ancestors(nodes,isolate).map(n => n.id));
  let rank = 0;
  for (const {node} of rows(nodes)) {
    const parent = byId.get(node.parent);
    const local = {...node,...settings[node.id]};
    const isolated = !isolate || path.has(node.id) || parent?.isolated;
    const visible = isolate ? !!isolated : local.visible !== false && parent?.visible !== false;
    byId.set(node.id, {
      ...local, rank:rank++, isolated:node.id === isolate || !!parent?.isolated,
      visible, locked:!!(local.locked || parent?.locked),
      opacity:local.opacity * (parent?.opacity ?? 1) / 100,
      color:parent?.color || local.color,
      print:visible && local.print !== false && parent?.print !== false,
      export:visible && local.export !== false && parent?.export !== false
    });
  }
  return byId;
}

export function nativeOptions(nodes, styles, mode = 'visible') {
  const changes = [];
  for (const node of nodes) if (node.ref) {
    const style = styles.get(node.id);
    if (style[mode] !== node.visible || (style[mode] && (style.color || style.opacity !== 1))) {
      changes.push([node.ref, {visible:style[mode], color:style.color, opacity:style.opacity}]);
    }
  }
  return changes;
}
