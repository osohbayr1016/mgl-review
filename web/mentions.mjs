// Ranges use the textarea's UTF-16 offsets. The server checks every name and ID again.
const before = /[\p{L}\p{N}\p{M}_@]$/u;
const after = /^[\p{L}\p{N}\p{M}_-]/u;
const starts = (text, at) => text[at] === '@' && !before.test(text.slice(0, at));
const ends = (text, at) => !after.test(text.slice(at));

export function queryAt(text, caret) {
  const start = text.lastIndexOf('@', caret - 1);
  if (start < 0 || start >= caret || !starts(text, start)) return null;
  const query = text.slice(start + 1, caret);
  if (!/^[\p{L}\p{N}\p{M}_.’'-]*$/u.test(query)) return null;
  const suffix = text.slice(caret).match(/^[\p{L}\p{N}\p{M}_-]*/u)[0];
  return {start, end: caret + suffix.length, query: query.toLowerCase()};
}

export function adjustedRefs(previous, text, refs) {
  let left = 0, right = 0;
  while (left < previous.length && previous[left] === text[left]) left++;
  while (right < Math.min(previous.length, text.length) - left &&
    previous.at(-right - 1) === text.at(-right - 1)) right++;
  return refs.flatMap(ref => {
    const shift = ref.end <= left ? 0 : ref.start >= previous.length - right ? text.length - previous.length : null;
    if (shift === null) return [];
    const start = ref.start + shift, end = ref.end + shift;
    return starts(text, start) && ends(text, end) ? [{id:ref.id, start, end}] : [];
  });
}

// A typed full name works without a click. A duplicate needs an explicit choice.
export function resolveMentions(text, refs, people) {
  const result = [], offset = text.length - text.trimStart().length;
  for (let at = text.indexOf('@'); at >= 0; at = text.indexOf('@', at + 1)) {
    if (!starts(text, at)) continue;
    const picked = refs.find(ref => ref.start === at);
    const matches = picked ? [picked] : people.filter(p => {
      const end = at + 1 + p.name.length;
      return text.slice(at + 1, end).toLowerCase() === p.name.toLowerCase() && ends(text, end);
    }).sort((a,b) => b.name.length - a.name.length);
    if (!matches.length) continue;
    if (matches.length > 1 && matches[0].name.length === matches[1].name.length)
      throw Error('Ижил нэртэй хүмүүс байна. @ жагсаалтаас хүнээ сонгоно уу.');
    result.push({id:matches[0].id, start:at - offset});
    at = (picked?.end ?? at + 1 + matches[0].name.length) - 1;
  }
  if (result.length > 20) throw Error('Нэг зурваст 20 хүртэл удаа дурдаж болно.');
  return result;
}

let counter = 0;
export function mentionEditor({input, feedback, el, load, draft, save}) {
  const field = el('div', null, 'mention-field'), menu = el('div', null, 'mention-menu');
  menu.id = 'mentions-' + ++counter;
  menu.hidden = true;
  menu.setAttribute('role','listbox');
  menu.setAttribute('aria-label','Зургийн оролцогчид');
  input.setAttribute('aria-autocomplete','list');
  input.setAttribute('aria-controls',menu.id);
  input.placeholder += ' @ нэр';
  field.append(input, menu);
  let refs = draft?.refs ?? [], previous = input.value = draft?.text ?? '';
  let directory, active = -1, generation = 0;
  function people() {
    return directory ??= load().then(list => list.map(p => ({...p,name:p.name.trim()}))
      .filter(p => p.name).sort((a,b) => a.name.localeCompare(b.name,'mn')))
      .catch(error => {directory = null; throw error;});
  }
  function close() {
    generation++;
    menu.hidden = true;
    input.removeAttribute('aria-activedescendant');
    active = -1;
  }
  function highlight(index) {
    active = index;
    [...menu.children].forEach((option,i) => option.setAttribute('aria-selected', String(i === index)));
    const option = menu.children[index];
    if (option) {
      input.setAttribute('aria-activedescendant',option.id);
      option.scrollIntoView({block:'nearest'});
    }
  }
  function pick(person, token) {
    const label = '@' + person.name;
    const insert = label + (token.end === input.value.length ? ' ' : '');
    if (input.value.length + insert.length - (token.end - token.start) > input.maxLength) {
      feedback.textContent = 'Зурвас хэт урт байна.';
      return;
    }
    close();
    input.focus({preventScroll:true});
    input.setRangeText(insert, token.start, token.end, 'end');
    refs = adjustedRefs(previous, input.value, refs).filter(r => r.start !== token.start);
    refs.push({id:person.id,start:token.start,end:token.start + label.length});
    save({text:previous = input.value, refs});
    feedback.textContent = '';
  }
  async function suggest() {
    close();
    if (input.readOnly || input.selectionStart !== input.selectionEnd) return;
    const token = queryAt(input.value, input.selectionStart);
    if (!token) return;
    const ticket = generation;
    let list;
    try { list = await people(); }
    catch { if (ticket === generation) feedback.textContent = 'Нэрсийг ачаалж чадсангүй. Дахин оролдоно уу.'; return; }
    if (ticket !== generation || !input.isConnected || document.activeElement !== input) return;
    const matches = list.filter(p => p.name.toLowerCase().includes(token.query))
      .sort((a,b) => a.name.toLowerCase().indexOf(token.query) - b.name.toLowerCase().indexOf(token.query));
    menu.replaceChildren();
    menu.hidden = false;
    if (!matches.length) {
      menu.textContent = 'Тохирох оролцогч олдсонгүй';
      return;
    }
    for (const [index,person] of matches.entries()) {
      const option = el('div',person.name);
      option.setAttribute('role','option');
      option.id = menu.id + '-' + index;
      if ([matches[index-1],matches[index+1]].some(p => p?.name.toLowerCase() === person.name.toLowerCase()))
        option.append(el('small',' · ' + person.id));
      option.onmousedown = e => e.preventDefault();
      option.onclick = () => pick(person, token);
      menu.append(option);
    }
    highlight(matches[0].name.toLowerCase() === matches[1]?.name.toLowerCase() ? -1 : 0);
  }
  input.addEventListener('input', e => {
    refs = adjustedRefs(previous, input.value, refs);
    save({text:previous = input.value, refs});
    feedback.textContent = '';
    if (!e.isComposing) void suggest();
  });
  input.addEventListener('click', suggest);
  input.addEventListener('blur',close);
  input.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229 || menu.hidden) return;
    const count = menu.children.length;
    if (e.key === 'Escape') close();
    else if (count && ['ArrowDown','ArrowUp'].includes(e.key))
      highlight((active + (e.key === 'ArrowDown' ? 1 : -1) + count) % count);
    else if (count && ['Enter','Tab'].includes(e.key) && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (active >= 0) menu.children[active].click();
      else feedback.textContent = 'Жагсаалтаас хүнээ сонгоно уу.';
    } else {
      if (['ArrowLeft','ArrowRight','Home','End','Enter'].includes(e.key)) close();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
  });
  return {field, async collect() {
    close();
    if (!input.value.includes('@')) return [];
    const list = await people();
    return resolveMentions(input.value, refs, list);
  }};
}

export function markMentions(node, comment, el) {
  node.dataset.comment = comment.id;
  if (!comment.mentions?.length) return node;
  const p = node.querySelector('p');
  p.replaceChildren();
  let cursor = 0;
  for (const {start,end} of comment.mentions) {
    p.append(comment.text.slice(cursor,start),el('mark',comment.text.slice(start,end),'mention-tag'));
    cursor = end;
  }
  p.append(comment.text.slice(cursor));
  return node;
}
