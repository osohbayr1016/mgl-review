import { ancestors, baseLayer, defaultLayout, effectiveLayers, isNative, nativeOptions, place, rows, withoutLayer } from './layer-model.mjs';

const $ = id => document.getElementById(id);
function el(tag, className='', text='') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}
function row(...children) {
  const box = el('div','layer-line');
  box.append(...children);
  return box;
}
function choice(label, options, current) {
  const select = el('select');
  select.setAttribute('aria-label',label);
  select.append(...options.map(([key,value]) => new Option(value,key)));
  select.value = current;
  return select;
}

export function createLayers({id, initial, owner, api, pdf, icon, signal, objects, apply, repaint, redraw, output}) {
  let {layout, version} = initial ?? {layout:defaultLayout(),version:0};
  let personal = [], personalVersion = 0, settings = {}, natives = [], isolated = null;
  let saveScope = 'personal';
  let styles = effectiveLayers(layout.nodes), focus = 'base', current = 'base';
  let nativeState = 'idle', loading, lastOptions = '[]', busy = false, exporting, dragging;
  const selection = new Set(), collapsed = new Set();
  const panel = $('layerPanel'), body = $('layerBody'), status = $('layerStatus');
  const path = '/revisions/'+id+'/layers';
  const style = layer => styles.get(layer) ?? styles.get('base');
  const nodes = () => [...layout.nodes,...natives];
  const message = value => { if (!signal.aborted) status.textContent = value; };
  const guard = fn => async event => {
    if (signal.aborted || busy) return;
    message('');
    try { await fn(event); }
    catch (error) { if (error.name !== 'AbortError') message(error.message); }
  };
  function button(label, fn, glyph, disabled=false, plain=false) {
    const b = el('button',glyph && !plain ? 'icon-button' : 'layer-action');
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label',label);
    if (glyph) b.append(icon(glyph));
    if (!glyph || plain) b.append(label);
    b.disabled = disabled;
    b.onclick = guard(fn);
    return b;
  }
  function recompute() {
    const all = nodes();
    if (isolated && !all.some(n => n.id === isolated)) isolated = null;
    styles = effectiveLayers(all,settings,isolated);
    if (!styles.has(focus)) focus = 'base';
    if (!styles.has(current)) current = 'base';
    const options = nativeOptions(natives,styles), key = JSON.stringify(options);
    if (key !== lastOptions) {
      lastOptions = key;
      pdf.setLayers(id,options);
      redraw(!!options.length);
    }
    repaint();
    render();
  }
  async function refresh() {
    const data = await api(path,{signal});
    signal.throwIfAborted();
    if (data.version >= version) {
      layout = data.layout;
      version = data.version;
      apply(data.assignments);
    }
    if (data.personalVersion >= personalVersion) {
      personalVersion = data.personalVersion;
      personal = data.personal;
    }
    recompute();
  }
  async function readNative() {
    nativeState = 'reading';
    render();
    try {
      const data = await pdf.pdfLayers(id);
      signal.throwIfAborted();
      natives = data;
      nativeState = 'ready';
      recompute();
    } catch (error) {
      nativeState = 'error';
      if (!signal.aborted) render();
      throw error;
    } finally { loading = null; }
  }
  async function open() {
    saveScope = 'personal';
    message('');
    render();
    const pending = [refresh()];
    if (nativeState !== 'ready') pending.push(loading ??= readNative());
    await Promise.all(pending).catch(error => message(error.message));
  }
  async function write(change, done) {
    if (busy) return;
    busy = true;
    body.inert = true;
    message('Saving…');
    try {
      const data = await api(path,{method:'PUT',signal,body:{
        ...change,version:change.personal ? personalVersion : version
      }});
      signal.throwIfAborted();
      if (data.layout && data.version >= version) {
        layout = data.layout;
        version = data.version;
      }
      if (data.personal) {
        personal = data.personal;
        personalVersion = data.personalVersion;
      }
      done?.();
      message('');
      recompute();
    } catch (error) {
      if (error.status === 409 || !error.status && !signal.aborted) await refresh();
      throw error;
    } finally {
      busy = false;
      if (!signal.aborted) body.inert = false;
    }
  }
  const save = (nodes,done) => write({layout:{...layout,nodes}},done);
  function local(node, option) {
    settings[node.id] = {...settings[node.id],...option};
    recompute();
  }
  function edit(node, option) {
    if (isNative(node.id)) return local(node,option);
    return save(layout.nodes.map(n => n.id === node.id ? {...n,...option} : n));
  }
  function toggle(node) {
    const visible = !style(node.id).visible;
    isolated = null;
    if (visible) {
      for (const ancestor of ancestors(nodes(),node.id)) settings[ancestor.id] = {...settings[ancestor.id],visible:true};
      for (const id of node.radio ?? []) if (id !== node.id) settings[id] = {...settings[id],visible:false};
    }
    local(node,{visible});
  }
  function pickLayer(node) {
    focus = node.id;
    if (!node.group && !node.ref) current = focus;
    render();
  }
  function add(group) {
    const parent = layout.nodes.find(n => n.id === focus);
    const parentId = (parent?.group ? parent.id : parent?.parent) ?? null;
    if (parentId && style(parentId).locked) throw Error('Unlock the group first');
    const name = prompt(group ? 'New group name' : 'New layer name')?.trim();
    if (!name) return;
    const id = crypto.randomUUID().replaceAll('-','');
    const created = {...baseLayer(), id, name, group, parent:parentId};
    return save([created,...layout.nodes],() => { collapsed.delete(parentId); pickLayer(created); });
  }
  function remove(node) {
    const effect = node.group ? 'Keep its children in the parent group?' : 'Move its objects to the default layer?';
    if (!confirm('Delete “'+node.name+'”? '+effect)) return;
    return save(withoutLayer(layout.nodes,node.id),() => {
      apply(null,{removed:node.id});
      delete settings[node.id];
      focus = 'base';
    });
  }
  function moveLayer(id, parent, before) {
    if (!id || style(id).locked) return;
    const next = place(layout.nodes,id,parent,before);
    if (next !== layout.nodes) return save(next,() => { collapsed.delete(parent); focus = id; });
  }
  function moveObjects(to, items) {
    if (items.some(i => i.saving || style(i.layer).locked)) throw Error('Unlock the selected objects before moving them');
    const ids = [...new Set(items.map(item => item.issue).filter(Boolean))];
    const done = () => {
      apply(null,{items,to});
      focus = current = to;
      selection.clear();
    };
    if (ids.length) return write({move:{ids,to}},done);
    done();
    recompute();
  }
  function viewsPanel() {
    const options = [['','Saved views'],['reset','Original visibility']];
    personal.forEach((v,i) => options.push(['p'+i,'Mine · '+v.name]));
    layout.views.forEach((v,i) => options.push(['s'+i,'Shared · '+v.name]));
    const select = choice('Saved views',options,'');
    select.onchange = guard(() => {
      const key = select.value;
      if (!key) return;
      isolated = null;
      settings = key === 'reset' ? {} : structuredClone((key[0] === 'p' ? personal : layout.views)[Number(key.slice(1))].settings);
      recompute();
    });
    const scope = choice('Save view for',[['personal','Only me'],...(owner ? [['shared','Everyone']] : [])],saveScope);
    scope.onchange = () => { saveScope = owner && scope.value === 'shared' ? 'shared' : 'personal'; };
    function saveView() {
      const name = prompt('Save current layer visibility as')?.trim();
      if (!name) return;
      const mine = saveScope === 'personal';
      const views = mine ? personal : layout.views;
      if (views.some(v => v.name === name) && !confirm('Replace “'+name+'”?')) return;
      const snapshot = structuredClone(settings);
      for (const node of nodes()) {
        const state = style(node.id);
        const visible = isolated ? state.visible : settings[node.id]?.visible ?? node.visible ?? true;
        if (visible !== (node.visible ?? true)) snapshot[node.id] = {...snapshot[node.id],visible};
        else if (snapshot[node.id]) delete snapshot[node.id].visible;
      }
      const next = [...views.filter(v => v.name !== name),{name,settings:snapshot}];
      return write(mine ? {personal:next} : {layout:{...layout,views:next}}, () => { saveScope = 'personal'; });
    }
    const saveButton = button('Save view',saveView,null,nativeState === 'reading');
    const box = el('div','layer-views');
    box.append(row(select),row(scope,saveButton));
    return box;
  }
  function layerRow(node, depth, items) {
    const state = style(node.id), native = isNative(node.id), active = focus === node.id;
    const line = el('div','layer-row');
    line.dataset.layer = node.id;
    line.style.setProperty('--depth',depth);
    line.classList.toggle('chosen',active);
    const canDrag = owner && !native && !state.locked;
    if (owner && !native) {
      line.draggable = canDrag;
      const grip = icon('grip');
      grip.classList.add('layer-grip');
      line.append(grip);
      line.ondragstart = e => {
        dragging = node.id;
        e.dataTransfer.setData('text/plain',node.id);
        e.dataTransfer.effectAllowed = 'move';
      };
      line.ondragend = () => { dragging = null; };
      line.ondragover = e => {
        if (!dragging || dragging === node.id) return;
        e.preventDefault();
        const rect = line.getBoundingClientRect(), ratio = (e.clientY-rect.top)/rect.height;
        line.dataset.drop = node.group && ratio > .25 && ratio < .75 ? 'inside' : ratio < .5 ? 'above' : 'below';
      };
      line.ondragleave = () => { delete line.dataset.drop; };
      line.ondrop = guard(e => {
        e.preventDefault();
        const drop = line.dataset.drop, id = dragging;
        dragging = null;
        delete line.dataset.drop;
        if (!drop || !id) return;
        const siblings = layout.nodes.filter(n => n.parent === node.parent);
        const next = siblings[siblings.indexOf(node)+1];
        if (drop === 'inside') return moveLayer(id,node.id);
        return moveLayer(id,node.parent,drop === 'above' ? node.id : next?.id);
      });
    }
    const eye = button((state.visible?'Hide ':'Show ')+node.name,() => toggle(node), state.visible?'visible':'invisible');
    eye.setAttribute('aria-pressed',String(state.visible));
    line.append(eye);
    if (node.group) line.append(button((collapsed.has(node.id)?'Expand ':'Collapse ')+node.name,() => {
      if (!collapsed.delete(node.id)) collapsed.add(node.id);
      render();
    },collapsed.has(node.id)?'right':'down'));
    const title = button(node.name,() => pickLayer(node));
    title.className = 'layer-name';
    title.setAttribute('aria-pressed',String(active));
    title.replaceChildren(el('span','',node.name));
    if (node.group) title.prepend(icon('folder'));
    else {
      const swatch = el('i','layer-swatch');
      if (state.color) swatch.style.background = state.color;
      title.prepend(swatch);
    }
    if (!native && !node.group) title.append(el('small','',String(items.filter(i => i.layer === node.id).length)));
    title.classList.toggle('muted',!state.visible);
    line.append(title);
    const locked = settings[node.id]?.locked ?? node.locked;
    const inherited = node.parent && style(node.parent).locked;
    line.append(button((isolated === node.id?'End isolation of ':'Isolate ')+node.name,() => {
      isolated = isolated === node.id ? null : node.id;
      recompute();
    },'isolate'));
    line.lastChild.setAttribute('aria-pressed',String(isolated === node.id));
    if (owner || native || state.locked) line.append(button((state.locked?'Unlock ':'Lock ')+node.name,
      () => edit(node,{locked:!locked}),state.locked?'locked':'unlocked',!!inherited || !owner && !native));
    return line;
  }
  function inspector(node,items) {
    const box = el('div','layer-properties'), native = isNative(node.id), state = style(node.id);
    const attrs = {...node,...settings[node.id]};
    const disabled = state.locked || (!owner && !native);
    const heading = row(el('strong','',node.name));
    if (owner && !native) {
      const siblings = layout.nodes.filter(n => n.parent === node.parent), at = siblings.indexOf(node);
      heading.append(
        button('Move up',() => moveLayer(node.id,node.parent,siblings[at-1].id),'up',disabled || !at),
        button('Move down',() => moveLayer(node.id,node.parent,siblings[at+2]?.id),'down',disabled || at === siblings.length-1),
        button('Rename layer',() => {
          const name = prompt('Rename layer',node.name)?.trim();
          if (name) return edit(node,{name});
        },'pen',disabled),
        button('Delete layer',() => remove(node),'trash',disabled || node.id === 'base'));
    }
    box.append(heading);
    if (owner && !native && layout.nodes.some(n => n.group)) {
      const parents = layout.nodes.filter(n => n.group && !ancestors(layout.nodes,n.id).includes(node));
      const group = choice('Parent group',[['','Top level'],...parents.map(n => [n.id,n.name])],node.parent ?? '');
      group.disabled = disabled;
      group.onchange = guard(() => moveLayer(node.id,group.value || null));
      box.append(row(el('span','','Group'),group));
    }
    const opacity = el('input'), value = el('span','layer-value',attrs.opacity+'%');
    opacity.type = 'range';
    opacity.setAttribute('aria-label','Opacity');
    opacity.value = attrs.opacity;
    opacity.disabled = disabled;
    opacity.oninput = () => { value.textContent = opacity.value+'%'; };
    opacity.onchange = guard(() => edit(node,{opacity:Number(opacity.value)}));
    const color = el('input');
    color.type = 'color';
    color.setAttribute('aria-label','Color override');
    color.value = attrs.color ?? '#006b9e';
    color.disabled = disabled;
    color.onchange = guard(() => edit(node,{color:color.value}));
    const clear = button('Reset color',() => edit(node,{color:null}),'close',disabled || !attrs.color);
    const controls = row(el('span','','Opacity'),opacity,value,color,clear);
    const flags = row();
    for (const key of ['print','export']) {
      const label = el('label'), check = el('input');
      check.type = 'checkbox';
      check.checked = attrs[key] !== false;
      check.onchange = guard(() => local(node,{[key]:check.checked}));
      label.append(check,key === 'print' ? 'Print' : 'Export');
      flags.append(label);
    }
    box.append(controls,flags);
    if (!native) {
      const ids = new Set([node.id,...rows(layout.nodes,node.id).map(r => r.node.id)]);
      const matches = items.filter(i => ids.has(i.layer));
      box.append(button('Select all objects ('+matches.length+')',() => {
        selection.clear();
        for (const i of matches) selection.add(i.id);
        repaint();
        render();
      },null,!matches.length));
    }
    return box;
  }
  function render() {
    if (panel.hidden || signal.aborted) return;
    const scroll = body.scrollTop, treeScroll = body.querySelector('.layer-tree')?.scrollTop ?? 0;
    const items = objects(), selected = items.filter(i => selection.has(i.id));
    const tree = el('div','layer-tree');
    const heading = row(el('strong','','Markup layers'));
    if (owner) heading.append(button('New layer',() => add(false),'plus'),button('New group',() => add(true),'folder'));
    tree.append(heading);
    const addRows = list => {
      for (const {node,depth} of rows(list)) {
        if (ancestors(list,node.id).slice(0,-1).some(n => collapsed.has(n.id))) continue;
        tree.append(layerRow(node,depth,items));
      }
    };
    addRows(layout.nodes);
    tree.append(row(el('strong','','PDF layers')));
    if (nativeState === 'error') tree.append(button('Retry PDF layers',() => loading ??= readNative()));
    else if (nativeState !== 'ready' || !natives.length) tree.append(el('small','layer-empty',
      nativeState === 'ready' ? 'No embedded layers in this PDF' : 'Reading PDF layers…'));
    else addRows(natives);
    const props = inspector(nodes().find(n => n.id === focus),items);
    body.replaceChildren(viewsPanel(),tree,props);
    if (selected.length) {
      const clear = button('Clear selection',() => { selection.clear(); repaint(); render(); },'close');
      const actions = row(el('span','',selected.length+' selected'));
      if (owner) {
        const targets = layout.nodes.filter(n => !n.group && !style(n.id).locked);
        const destination = choice('Move selected objects to',[['','Move to…'],...targets.map(n => [n.id,n.name])],'');
        destination.onchange = guard(async () => {
          const to = destination.value;
          destination.value = '';
          if (to) await moveObjects(to,selected);
        });
        actions.append(destination);
      }
      actions.append(clear);
      body.append(actions);
    }
    tree.scrollTop = treeScroll;
    body.scrollTop = scroll;
    const footer = $('layerOutput');
    footer.replaceChildren();
    if (exporting) footer.append(button('Cancel',() => exporting.abort()));
    else for (const mode of ['print','export']) {
      footer.append(button(mode === 'print' ? 'Print' : 'Export PDF',async () => {
        if (exporting) return;
        if (nativeState !== 'ready') await (loading ??= readNative());
        if (exporting) return;
        const cancel = exporting = new AbortController();
        render();
        try {
          await output({mode,styles,natives,nodes:layout.nodes,items:objects(),message,
            signal:AbortSignal.any([signal,cancel.signal])});
          message('');
        } finally { exporting = null; render(); }
      }, mode === 'print' ? 'print' : 'download',false,true));
    }
  }
  message('');
  body.inert = false;
  pdf.setLayers(id,[]);
  return {open,refresh,render,style,selection,
    get current(){return current;},
    pick(item,extend=false) {
      if (!extend) selection.clear();
      if (!item) { render(); return; }
      if (!extend || !selection.delete(item.id)) selection.add(item.id);
      current = focus = style(item.layer_id).id;
      render();
    }
  };
}
