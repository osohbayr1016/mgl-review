const latinLetters = {
  а:'a', б:'b', в:'v', г:'g', д:'d', е:'e', ё:'yo', ж:'j', з:'z', и:'i', й:'i', к:'k', л:'l',
  м:'m', н:'n', о:'o', ө:'o', п:'p', р:'r', с:'s', т:'t', у:'u', ү:'u', ф:'f', х:'h', ц:'c',
  ч:'ch', ш:'sh', щ:'shch', ъ:'', ы:'y', ь:'', э:'e', ю:'yu', я:'ya'
};
const nameCollator = new Intl.Collator('mn', {sensitivity:'accent'});
const managementNames = new Set(['management', 'management team', 'mgmt', 'менежмент', 'менежментийн баг']);

function compareNames(a, b) {
  const left = [...a.normalize()], right = [...b.normalize()];
  // Compare letters individually so later letters cannot put Ёндон before Есүгэн.
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const order = nameCollator.compare(left[i], right[i]);
    if (order) return order;
  }
  return left.length - right.length;
}

export function compareAssigneeNames(a, b) {
  return compareNames(a.givenName, b.givenName) || compareNames(a.name, b.name);
}

// Automatic selection can share the drawing. Keep the picker's fuzzy search,
// transliterations and result limit out of this decision.
function printedName(value) {
  return value.normalize('NFKC').toLowerCase().replace(/[\u00ad\u200b-\u200f\ufeff]/g, '')
    .replace(/[‐‑‒–—−]/gu, '-').replace(/\s*-\s*/gu, '-')
    .replace(/\s*\.\s*/gu, '.').replace(/\s+/gu, ' ').trim();
}

export function matchPerformer(value, people) {
  const printed = printedName(value || '').replaceAll('-', ' ');
  if (printed.length > 100 || !/\p{L}.*\p{L}/u.test(printed)) return;
  let found;
  for (const person of people) {
    if (!person.name) continue;
    const name = printedName(person.name);
    const parts = /^([\p{L}-]+)[. ](.+)$/u.exec(name);
    const forms = [name];
    if (parts) {
      const initial = [...parts[1]][0], given = parts[2];
      forms.push(given, initial+'.'+given, initial+' '+given, given+' '+initial+'.', given+' '+initial);
    }
    if (!forms.some(form => form.replaceAll('-', ' ') === printed)) continue;
    if (found && found.id !== person.id) return;
    found = person;
  }
  return found;
}

function searchForms(value) {
  const original = value.normalize('NFKC').toLowerCase().replace(/[’']/gu, '')
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim();
  const latin = original.replace(/[а-яёөү]/gu, letter => latinLetters[letter])
    .normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/kh|x/g, 'h').replace(/zh/g, 'j').replace(/ts/g, 'c')
    .replace(/oe/g, 'o').replace(/ue/g, 'u');
  // Informal spellings can use o or u for ө, and i or y for й.
  const loose = latin.replace(/o/g, 'u').replace(/y(?=[^aeiou]|$)/g, 'i');
  return [original, latin, loose];
}

export function indexPeople(people) {
  return people.map(person => ({person, forms: [searchForms(person.name), searchForms(person.label)]}));
}

function match(text, query) {
  if (text === query) return 0;
  if (text.startsWith(query)) return 1;
  const words = text.split(' '), parts = query.split(' ');
  if (parts.every(part => words.some(word => word.startsWith(part)))) return 2;
  if (parts.every(part => words.some(word => word.includes(part))) ||
      words.join('').includes(parts.join(''))) return 3;
  return Infinity;
}

export function suggestPeople(index, value, limit = 12) {
  const queries = searchForms(value);
  if (!queries[0]) return [];
  const managementQuery = managementNames.has(queries[0]);
  return index.map(({person, forms}) => {
    let rank = managementQuery && person.management ? 0 : Infinity;
    for (const spellings of forms) {
      for (const [kind, query] of queries.entries()) {
        if (!query || (kind === 2 && query.replaceAll(' ', '').length < 3)) continue;
        rank = Math.min(rank, 3 * match(spellings[kind], query) + kind);
      }
    }
    return {person, rank};
  }).filter(({rank}) => Number.isFinite(rank)).sort((a, b) => a.rank - b.rank)
    .slice(0, limit).map(({person}) => person);
}

export function createAssigneeSearch({picker, trigger, value, menu, input, list, status, el, onSelect,
  placeholder = 'Select a person (optional)'}) {
  let people = [], index, matches = [], active = -1, selected;
  const labelCounts = new Map();

  function showValue() {
    value.textContent = selected?.id ? selected.label
      : people.length ? placeholder : 'No eligible people on this drawing';
  }

  function closeOutside(event) {
    if (!picker.contains(event.target)) close();
  }

  function close() {
    document.removeEventListener('pointerdown', closeOutside);
    menu.hidden = true;
    input.value = '';
    trigger.setAttribute('aria-expanded', 'false');
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }

  function open() {
    if (!index) {
      index = indexPeople([...people].sort(compareAssigneeNames));
      for (const {label} of people) {
        const key = label.toLowerCase();
        labelCounts.set(key, (labelCounts.get(key) ?? 0) + 1);
      }
    }
    menu.hidden = false;
    document.addEventListener('pointerdown', closeOutside);
    trigger.setAttribute('aria-expanded', 'true');
    render();
    input.focus();
  }

  function selectPerson(person) {
    selected = person;
    showValue();
    close();
    onSelect(person.id);
    trigger.focus({preventScroll:true});
  }

  function render() {
    if (menu.hidden) return;
    active = -1;
    input.removeAttribute('aria-activedescendant');
    const query = input.value.trim();
    matches = query ? suggestPeople(index, query).sort(compareAssigneeNames) : index.map(({person}) => person);
    if (!query && selected?.id) matches.unshift({id:'', label:'No assignee'});
    list.replaceChildren(...matches.map((person, position) => {
      const duplicate = labelCounts.get(person.label.toLowerCase()) > 1;
      const option = el('div', duplicate ? `${person.label} · ${person.id}` : person.label);
      option.id = `${list.id}-${position}`;
      option.dataset.assigneeId = person.id;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(person.id === selected?.id));
      option.onmousedown = event => event.preventDefault();
      option.onclick = () => selectPerson(person);
      return option;
    }));
    list.scrollTop = 0;
    list.hidden = !matches.length;
    status.textContent = matches.length ? '' : 'No matching people';
    input.setAttribute('aria-expanded', String(matches.length > 0));
  }

  function highlight(position) {
    list.querySelector('[aria-selected="true"]')?.setAttribute('aria-selected', 'false');
    active = position;
    const option = list.children[active];
    option.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', option.id);
    option.scrollIntoView({block:'nearest'});
  }

  trigger.onclick = () => { if (menu.hidden) open(); else close(); };
  picker.addEventListener('focusout', event => {
    if (!menu.hidden && !picker.contains(event.relatedTarget)) close();
  });
  picker.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || event.key !== 'Escape' || menu.hidden) return;
    close();
    trigger.focus({preventScroll:true});
    event.preventDefault();
    event.stopPropagation();
  });
  input.addEventListener('input', event => { if (!event.isComposing) render(); });
  input.addEventListener('compositionend', render);
  input.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    const {key} = event;
    if (key === 'Enter') {
      if (active >= 0 || matches.length === 1) selectPerson(matches[Math.max(0, active)]);
      else if (matches.length) highlight(0);
    } else if (['ArrowDown', 'ArrowUp'].includes(key) && matches.length) {
      const step = key === 'ArrowDown' ? 1 : -1;
      highlight(active < 0 && step < 0 ? matches.length - 1 : (active + step + matches.length) % matches.length);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  });

  return {
    setChoices(choices, assigned) {
      people = choices;
      index = undefined;
      selected = assigned;
      labelCounts.clear();
      showValue();
      close();
    },
    setEnabled(enabled) {
      trigger.disabled = !enabled || !people.length;
      if (trigger.disabled) close();
    }
  };
}
