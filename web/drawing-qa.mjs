const element = id => document.getElementById(id);
const ruleNames = {
  missing_sheet_id: 'Хуудасны дугаар хоосон',
  ambiguous_sheet_id: 'Хуудасны дугаар тодорхойгүй',
  duplicate_sheet_id: 'Хуудасны дугаар давхардсан',
  empty_page: 'Хоосон хуудас',
  nonpositive_dimension: 'Хэмжээс тэг эсвэл сөрөг',
  conflicting_title: 'Зургийн нэр зөрүүтэй',
  conflicting_revision: 'Хувилбарын тэмдэглэгээ зөрүүтэй',
  inconsistent_sheet_title: 'Ижил дугаартай хуудасны нэр зөрүүтэй',
  inconsistent_sheet_revision: 'Ижил дугаартай хуудасны хувилбар зөрүүтэй',
  unresolved_sheet_reference: 'Лавласан хуудас олдсонгүй',
};
const stateNames = {
  not_run: 'Энэ хувилбарыг шалгаагүй байна.',
  queued: 'Шалгалт дараалалд орлоо.',
  running: 'PDF-ийг шалгаж байна.',
  canceling: 'Шалгалтыг цуцалж байна.',
  canceled: 'Шалгалтыг цуцаллаа.',
  failed: 'Шалгалт амжилтгүй боллоо. Дахин оролдоно уу.',
  retryable: 'Нөөц эсвэл хугацааны хязгаарт хүрлээ. Дахин оролдоно уу.',
  page_limit: 'Автомат шалгалтын 200 хуудасны хязгаараас хэтэрсэн.',
  ready: 'Шалгалт дууслаа.',
};
const comparisonNames = {
  ambiguous: 'Дугаар давхардсан', added: 'Нэмэгдсэн', removed: 'Хасагдсан',
  unconfirmed: 'Тодорхойгүй', unchanged_text: 'Текст хэвээр', changed_text: 'Текст өөрчлөгдсөн',
};
const active = ['queued', 'running', 'canceling'];
let reviewer = false, revisions = [], path = '', current = null, selection = '', timer;
let documentGeneration = 0, revisionGeneration = 0;

async function api(path, method = 'GET', body) {
  const headers = {'X-MGL-Review': '1'};
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch('/api' + path, {method, headers, body: body && JSON.stringify(body)});
  const result = await response.json();
  if (!response.ok) throw new Error(response.status === 401 ? 'MGL Review Studio-д нэвтэрнэ үү.' :
    typeof result.detail === 'string' ? result.detail : 'Хүсэлтийг гүйцэтгэж чадсангүй.');
  return result;
}

function reportError(error) {
  element('message').textContent = error.message;
}

function options(control, rows) {
  control.replaceChildren(...rows.map(([value, label]) => new Option(label, value)));
}

async function selectDocument() {
  clearTimeout(timer);
  const generation = ++documentGeneration;
  ++revisionGeneration;
  path = '';
  element('report').hidden = true;
  element('run').hidden = true;
  element('cancel').hidden = true;
  const id = element('document').value;
  try {
    const rows = await api('/documents/' + encodeURIComponent(id) + '/revisions');
    if (generation !== documentGeneration) return;
    revisions = rows;
    options(element('revision'), revisions.map((row, index) =>
      [row.id, String(revisions.length - index) + ' · ' + row.created.slice(0, 10)]));
    await selectRevision();
  } catch (error) {
    if (generation === documentGeneration) reportError(error);
  }
}

async function selectRevision() {
  clearTimeout(timer);
  const generation = ++revisionGeneration;
  const id = element('revision').value;
  path = id ? '/revisions/' + encodeURIComponent(id) + '/qa' : '';
  selection = '';
  current = null;
  element('report').hidden = true;
  element('run').hidden = true;
  element('cancel').hidden = true;
  element('differences').replaceChildren();
  options(element('previous'), revisions.filter(row => row.id !== id)
    .map(row => [row.id, element('revision').options[revisions.indexOf(row)].text]));
  element('comparison').hidden = !element('previous').options.length;
  if (path) await refresh(generation);
  else element('message').textContent = 'Энэ зурагт PDF хувилбар алга.';
}

async function refresh(generation) {
  try {
    const state = await api(path);
    if (generation !== revisionGeneration) return;
    current = state;
    element('message').textContent = stateNames[state.status];
    element('run').hidden = !reviewer || ['ready', 'page_limit', ...active].includes(state.status);
    element('cancel').hidden = !reviewer || !['queued', 'running'].includes(state.status);
    element('report').hidden = state.status !== 'ready';
    if (active.includes(state.status)) timer = setTimeout(() => refresh(generation), 350);
    if (state.status !== 'ready') return;
    const unavailable = state.report.pages.filter(page => page.status === 'text_unavailable').length;
    element('coverage').textContent = state.report.findings.length + ' үр дүн. ' +
      (state.report.coverage === 'partial' ? 'Хамрах хүрээ дутуу. ' : 'Танигдсан шошгоор шалгасан. ') +
      (unavailable ? 'Унших боломжтой текстгүй ' + unavailable + ' хуудас байна. ' : '') +
      (state.report.findings_truncated ? 'Үр дүнгийн хязгаарт хүрлээ.' : '');
    element('pdf').href = '/api' + path + '/export?format=pdf';
    element('csv').href = '/api' + path + '/export?format=csv';
    findings();
  } catch (error) {
    if (generation === revisionGeneration) reportError(error);
  }
}

function findings() {
  const severity = element('severity').value;
  const items = current.report.findings.filter(item => !severity || item.severity === severity);
  if (!items.some(item => item.id === selection)) selection = items[0]?.id || '';
  element('findings').replaceChildren(...items.map(item => {
    const row = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = item.page + '-р хуудас · ' + (ruleNames[item.rule] || item.rule);
    button.setAttribute('aria-pressed', String(item.id === selection));
    button.onclick = () => { selection = item.id; findings(); };
    row.append(button);
    return row;
  }));
  const item = items.find(item => item.id === selection);
  element('detail').hidden = !item;
  if (!item) return;
  element('location').textContent = item.page + '-р хуудас · ' + (ruleNames[item.rule] || item.rule);
  element('evidence').textContent = item.evidence;
  const decision = current.decisions[item.id];
  element('decision').textContent = decision ?
    (decision.status === 'accepted' ? 'Зөвшөөрсөн' : 'Хэрэгсэхгүй болгосон') : 'Шийдвэр хүлээж байна.';
  element('review').hidden = !reviewer;
  element('comment').value = decision?.comment || '';
  const [left, top, right, bottom] = item.region;
  Object.assign(element('region').style, {
    left: left * 100 + '%', top: top * 100 + '%',
    width: (right - left) * 100 + '%', height: (bottom - top) * 100 + '%',
  });
  const preview = element('preview');
  const source = '/api/revisions/' + encodeURIComponent(element('revision').value) +
    '/preview/' + item.page + '/1200.png';
  if (preview.getAttribute('src') !== source) {
    element('drawing').hidden = true;
    preview.onload = () => { element('drawing').hidden = false; };
    preview.onerror = () => reportError(new Error('Хуудасны дүрсийг ачаалж чадсангүй.'));
    preview.src = source;
  }
}

async function mutate(method) {
  const generation = revisionGeneration;
  clearTimeout(timer);
  element('run').disabled = element('cancel').disabled = true;
  try {
    await api(path, method);
    if (generation === revisionGeneration) await refresh(generation);
  } catch (error) {
    if (generation === revisionGeneration) {
      await refresh(generation);
      reportError(error);
    }
  } finally {
    element('run').disabled = element('cancel').disabled = false;
  }
}

element('document').onchange = selectDocument;
element('revision').onchange = selectRevision;
element('severity').onchange = findings;
element('run').onclick = () => mutate('POST');
element('cancel').onclick = () => mutate('DELETE');
element('review').onsubmit = async event => {
  event.preventDefault();
  const generation = revisionGeneration;
  const button = event.submitter;
  button.disabled = true;
  try {
    await api(path + '/findings/' + selection, 'PUT', {
      status: button.value, version: current.decisions[selection]?.version || 0,
      comment: element('comment').value,
    });
    if (generation === revisionGeneration) await refresh(generation);
  } catch (error) {
    if (generation === revisionGeneration) reportError(error);
  } finally {
    button.disabled = false;
  }
};
element('compare').onclick = async () => {
  const generation = revisionGeneration;
  try {
    const result = await api(path + '/compare?previous=' + encodeURIComponent(element('previous').value));
    if (generation !== revisionGeneration) return;
    const items = ['PDF-ийн танигдсан текстийн харьцуулалт.', ...result.sheets.map(row =>
      row.sheet_id + ' · ' + comparisonNames[row.status])];
    element('differences').replaceChildren(...items.map(text => {
      const row = document.createElement('li');
      row.textContent = text;
      return row;
    }));
  } catch (error) {
    if (generation === revisionGeneration) reportError(error);
  }
};

try {
  const bootstrap = await api('/bootstrap');
  reviewer = bootstrap.me.role === 'reviewer';
  if (bootstrap.documents.length) {
    options(element('document'), bootstrap.documents.map(row => [row.id, row.title]));
    element('controls').hidden = false;
    await selectDocument();
  } else element('message').textContent = 'MGL Review Studio-д PDF зураг байршуулна уу.';
} catch (error) {
  reportError(error);
}
