// Columns, the right-click menu and the Move, Share and Details dialogs of the PDF list.
const local = options => new Intl.DateTimeFormat('sv-SE', options);
const day = local({ dateStyle:'short' }), minute = local({ dateStyle:'short', timeStyle:'short' });
const collator = new Intl.Collator(undefined, { numeric:true, sensitivity:'base' });

function format(formatter, value) {
  const date = new Date(value ?? NaN);
  return Number.isNaN(date.getTime()) ? '—' : formatter.format(date);
}
export const dayText = value => format(day, value);
export const minuteText = value => format(minute, value);

export function sizeText(bytes) {
  if (!(bytes > 0)) return '—';
  if (bytes < 1024 ** 2) return Math.max(1, Math.round(bytes / 1024)) + ' KB';
  const size = bytes / 1024 ** 2;
  return size < 1024 ? size.toFixed(size < 100 ? 1 : 0) + ' MB' : (size / 1024).toFixed(1) + ' GB';
}

// A folder shows its newest change, including the PDFs inside it.
export function withFolderDates(folders, documents) {
  const newest = new Map();
  for (const { folder_id: folder, modified } of documents) {
    if (folder && modified > (newest.get(folder) ?? '')) newest.set(folder, modified);
  }
  return folders.map(folder => {
    const inside = newest.get(folder.id);
    return inside > (folder.modified ?? '') ? { ...folder, modified:inside } : folder;
  });
}

const person = record => record.uploader ?? record.owner_name;
const sortValue = { name:record => record.title, person, modified:record => record.modified, bytes:record => record.bytes };

// Rows without a value stay last in both directions. Without a chosen column the server order stays.
export function sortRecords(records, { key, descending }) {
  if (!key) return records;
  const read = sortValue[key], turn = descending ? -1 : 1;
  return [...records].sort((a, b) => {
    const left = read(a), right = read(b);
    if (left == null || right == null) return (left == null) - (right == null);
    const order = typeof left === 'number' ? left - right : collator.compare(left, right);
    return order * turn || collator.compare(a.title, b.title);
  });
}

// Browsers can refuse the Clipboard API inside the ERP frame. The selected field is the fallback.
export async function copyField(field) {
  try { await navigator.clipboard.writeText(field.value); return true; }
  catch {
    field.focus();
    field.select();
    return document.execCommand('copy');
  }
}

export function createCatalogMenu({ el, icon }) {
  const menu = el('div', null, 'catalog-menu');
  menu.setAttribute('role', 'menu');
  menu.popover = 'manual';
  document.body.append(menu);
  let opener;

  function close(restore = false) {
    if (!opener) return;
    const target = opener;
    opener = null;
    menu.hidePopover();
    target.closest('li')?.removeAttribute('data-menu');
    if (target.matches('button')) target.setAttribute('aria-expanded', 'false');
    if (restore) target.focus();
  }
  const outside = event => { if (!menu.contains(event.target) && !opener?.contains(event.target)) close(); };
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('scroll', outside, true);
  window.addEventListener('resize', () => close());
  window.addEventListener('blur', () => close());
  menu.addEventListener('contextmenu', event => event.preventDefault());
  menu.addEventListener('keydown', event => {
    if (event.key === 'Tab') { close(true); return; }
    const entries = [...menu.querySelectorAll('[role=menuitem]')], index = entries.indexOf(document.activeElement);
    const next = { ArrowDown:index + 1, ArrowUp:index < 0 ? -1 : index - 1, Home:0, End:-1 }[event.key];
    if (event.key !== 'Escape' && next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') close(true);
    else entries.at(next % entries.length).focus();
  });

  function entry({ label, glyph, run, href, newTab, download, reason, danger }) {
    const node = el(href && !reason ? 'a' : 'button', null, danger ? 'danger' : undefined);
    if (node.matches('a')) {
      node.href = href;
      if (newTab) { node.target = '_blank'; node.rel = 'noopener noreferrer'; }
      if (download) node.download = download;
    } else node.type = 'button';
    const text = el('span', label);
    if (reason) {
      node.setAttribute('aria-disabled', 'true');
      text.append(el('small', reason));
    }
    node.setAttribute('role', 'menuitem');
    node.tabIndex = -1;
    node.append(icon(glyph), text);
    node.onclick = () => {
      if (reason) return;
      close(!href);
      run?.();
    };
    return node;
  }

  // Groups are separated by a line. A position comes from the pointer, else the menu hangs from its button.
  function open(target, groups, label, position) {
    const same = opener === target && !position;
    close();
    if (same) return;
    menu.setAttribute('aria-label', label);
    menu.replaceChildren(...groups.filter(group => group.length).flatMap((group, index) =>
      [...(index ? [el('hr')] : []), ...group.map(entry)]));
    opener = target;
    target.closest('li')?.setAttribute('data-menu', '');
    if (target.matches('button')) target.setAttribute('aria-expanded', 'true');
    menu.showPopover();
    const anchor = target.getBoundingClientRect(), { width, height } = menu.getBoundingClientRect();
    const left = position ? position.x : anchor.right - width;
    let top = position ? position.y : anchor.bottom + 4;
    if (top + height > innerHeight - 8) top = (position ? position.y : anchor.top - 4) - height;
    menu.style.left = Math.max(8, Math.min(left, innerWidth - width - 8)) + 'px';
    menu.style.top = Math.max(8, Math.min(top, innerHeight - height - 8)) + 'px';
    menu.querySelector('[role=menuitem]').focus({ preventScroll:true });
  }
  return { open, close };
}

// `state` reads the current list, `targets` returns the folders that can take these PDFs.
export function createCatalogDialogs({ $, el, icon, state, targets, move }) {
  let moving = [];
  const link = $('shareLink'), copied = $('shareStatus');
  const count = number => number + (number === 1 ? ' PDF' : ' PDFs');
  const place = id => id ? state().folders.find(folder => folder.id === id)?.title ?? '—' : 'Main list';

  function choice(value, title, glyph) {
    const label = el('label'), input = el('input');
    input.type = 'radio';
    input.name = 'destination';
    input.value = value;
    label.append(input, icon(glyph), el('span', title));
    return label;
  }
  function askMove(records) {
    moving = records;
    const choices = targets(records).map(folder => choice(folder.id, folder.title, 'folder'));
    if (records.every(record => record.folder_id)) choices.unshift(choice('root', 'Main list', 'file'));
    $('moveTitle').textContent = 'Move ' + (records.length === 1 ? '“' + records[0].title + '”' : count(records.length));
    $('moveFrom').textContent = 'Current location: ' + place(records[0].folder_id);
    $('moveChoices').replaceChildren(...choices);
    $('moveSubmit').disabled = true;
    $('moveDialog').showModal();
  }
  $('moveChoices').onchange = () => { $('moveSubmit').disabled = false; };
  $('moveForm').onsubmit = event => {
    event.preventDefault();
    const value = new FormData($('moveForm')).get('destination');
    const folder = value === 'root' ? null : state().folders.find(item => item.id === value);
    if (!value || folder === undefined) return;
    $('moveDialog').close();
    move(moving, folder);
  };

  function share(record, type, path) {
    $('shareTitle').textContent = 'Share “' + record.title + '”';
    $('shareNote').textContent = 'Only people who can already open this ' + (type === 'file' ? 'PDF' : 'folder') + ' can use the link.';
    link.value = new URL(path, location.origin).href;
    copied.textContent = '';
    $('shareDialog').showModal();
    link.select();
  }
  $('shareForm').onsubmit = async event => {
    event.preventDefault();
    copied.textContent = await copyField(link) ? 'Link copied' : 'Press Ctrl+C to copy the link.';
  };

  function details(record, type) {
    const { documents, projects } = state(), file = type === 'file';
    const inside = documents.filter(item => item.folder_id === record.id).length;
    const rows = file ? [
      ['Uploaded by', person(record)], ['Date', minuteText(record.modified)], ['Size', sizeText(record.bytes)],
      ['Sheets', record.pages], ['Version', record.pdf_version > 0 ? 'V' + record.pdf_version : null],
      ['First added by', record.owner_name === person(record) ? null : record.owner_name],
      ['Location', place(record.folder_id)], ['Project', projects?.[record.erp_project]]
    ] : [
      ['Created by', record.owner_name], ['Created', minuteText(record.created)], ['Last change', minuteText(record.modified)],
      ['Contents', count(inside)], ['Project', projects?.[record.erp_project]]
    ];
    $('detailsTitle').textContent = record.title;
    $('detailsList').replaceChildren(...rows.filter(([, value]) => value != null)
      .flatMap(([name, value]) => [el('dt', name), el('dd', value)]));
    $('detailsDialog').showModal();
  }
  return { askMove, share, details };
}

// Wide lists show these as columns. Narrow lists show them on one line under the name.
export function catalogCells(el, record) {
  const cells = el('span', null, 'catalog-meta');
  const who = el('span', person(record) ?? '—', 'catalog-person'), when = el('span', dayText(record.modified), 'catalog-date');
  who.title = person(record) ?? '';
  when.title = minuteText(record.modified);
  cells.append(who, when, el('span', sizeText(record.bytes), 'catalog-size'));
  return cells;
}
