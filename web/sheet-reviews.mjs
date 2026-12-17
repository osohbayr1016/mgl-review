const labels = { reviewing:'In review', clear:'No issues', issues:'Issues found' };
const $ = id => document.getElementById(id);
const time = new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'});
const byline = row => row.name+' · '+time.format(new Date(row.changed));
const summary = row => row ? labels[row.status]+' · '+byline(row) : 'Not reviewed';
function tag(node,status) {
  if (status) node.dataset.review = status;
  else delete node.dataset.review;
}

export function catalogReview(link,label,counts) {
  if (!counts?.total) return;
  const {total,clear,issues,reviewing} = counts;
  const status = issues ? 'issues' : clear===total ? 'clear' : reviewing||clear ? 'reviewing' : null;
  tag(link,status);
  const text = [`${clear+issues}/${total} reviewed`];
  if (clear===total) text.push('No issues');
  if (issues) text.push(issues+' with issues');
  if (reviewing) text.push(reviewing+' in review');
  const line = document.createElement('small');
  line.className='catalog-review';
  line.textContent=text.join(' · ');
  label.append(line);
}

export function createSheetReviews({api,el,user,jump,pin,hasDraft,ready,showBar,returnToPan}) {
  const toggle=$('sheetReview'), bar=$('sheetReviewBar'), note=$('reviewNote');
  const log=$('reviewLog'), more=$('moreReviewEvents'), scope=$('reviewScope');
  let session, current, leaderboardRequest=0, historyRequest=0;

  function reset() {
    session?.controller.abort();
    expand(false);
    session=current=null;
    toggle.disabled=true;
    log.close();
    $('reviewersDialog').close();
  }

  function open(revision,sheets) {
    reset();
    session={revision,sheets,controller:new AbortController(),path:'/revisions/'+revision+'/reviews',
      rows:new Map(),notes:new Map(),pending:new Set(),loaded:false};
    toggle.disabled=false;
    const target=session;
    sync().catch(error=>{
      if (session!==target || target.loaded) return;
      target.loadError=error.message;
      render();
    });
  }

  function activate(sheet) {
    current=sheet;
    $('reviewError').textContent='';
    note.value=session?.notes.get(sheet.number)??'';
    render();
  }

  function displayReview(sheet,row) {
    tag(sheet.stage,row?.status);
    tag(sheet.button,row?.status);
    if (row) {
      sheet.button.dataset.reviewLabel=labels[row.status];
      sheet.button.title='Sheet '+row.page+' · '+summary(row);
      sheet.button.setAttribute('aria-description',summary(row));
    } else {
      delete sheet.button.dataset.reviewLabel;
      sheet.button.removeAttribute('title');
      sheet.button.removeAttribute('aria-description');
    }
  }

  function update(rows) {
    for (const row of rows) {
      const sheet=session.sheets[row.page-1];
      if (row.revision!==session.revision || !sheet || (session.rows.get(row.page)?.version??0)>=row.version) continue;
      session.rows.set(row.page,row);
      // Live updates and late saves still update the cache while browsing.
      if (!bar.hidden) displayReview(sheet,row);
    }
    render();
  }

  async function sync() {
    const target=session;
    if (!target) return;
    const rows=await api(target.path,{signal:target.controller.signal});
    if (session!==target) return;
    if (!Array.isArray(rows)) throw Error('Could not load sheet reviews.');
    target.loaded=true;
    update(rows);
  }

  function nextUnreviewed() {
    const {sheets,rows}=session;
    for (let n=1;n<sheets.length;n++) {
      const sheet=sheets[(current.index+n)%sheets.length];
      if (!rows.has(sheet.number)) return sheet.number;
    }
  }

  function render() {
    if (bar.hidden || !session || !current) return;
    const page=current.number, row=session.rows.get(page), status=row?.status;
    tag(toggle,status);
    toggle.title='Exit review mode · Sheet '+page+' · '+summary(row);
    const mine=status==='reviewing' && row.actor===user(), busy=session.pending.has(page);
    const done=Array.from(session.rows.values()).filter(item=>item.status!=='reviewing').length;
    $('reviewSheetNumber').textContent='Sheet '+page;
    tag($('reviewState'),status);
    $('reviewState').textContent=busy?'Saving…':!session.loaded?(session.loadError?'Unavailable':'Loading…'):labels[status]??'Not reviewed';
    $('reviewTotal').textContent=done+'/'+session.sheets.length+' reviewed';
    $('reviewNext').disabled=busy||!session.loaded||!nextUnreviewed();
    $('reviewHistory').disabled=!row;
    $('reviewDecision').hidden=!mine;
    $('reviewReceipt').hidden=mine;
    $('reviewBy').textContent=!session.loaded ? session.loadError??'' : row ? [byline(row),row.note].filter(Boolean).join(' · ') : 'Start a review to mark up this sheet and record your findings.';
    $('reviewStart').hidden=!session.loaded&&!session.loadError;
    $('reviewStart').textContent=!session.loaded?'Reload':!row?'Start review':status==='reviewing'?'Take over':'Review again';
    for (const id of ['reviewStart','reviewClear','reviewIssues','reviewPin','reviewNote']) $(id).disabled=busy;
  }

  function expand(visible) {
    toggle.setAttribute('aria-expanded',String(visible));
    bar.hidden=!visible;
    if (session) {
      for (const row of session.rows.values()) {
        displayReview(session.sheets[row.page-1],visible ? row : null);
      }
    }
    if (visible) {
      showBar();
      render();
    } else {
      tag(toggle,null);
      toggle.title='Review';
      $('reviewError').textContent='';
    }
  }

  function exitReview() {
    expand(false);
    returnToPan();
    toggle.focus({preventScroll:true});
  }

  async function save(status) {
    const target=session, sheet=current, page=sheet.number;
    const error=$('reviewError');
    if (target.pending.has(page)) return;
    error.textContent='';
    if (!target.loaded) {
      try { await sync(); }
      catch (e) { if (session===target) error.textContent=e.message; }
      return;
    }
    if (!ready()) {
      error.textContent='Wait for this sheet to finish loading.';
      return;
    }
    if (status!=='reviewing' && hasDraft()) {
      error.textContent='Save or discard your draft markup before finishing this sheet.';
      return;
    }
    const row=target.rows.get(page);
    const body={page,version:row?.version??0,status,note:status==='reviewing'?'':note.value.trim()};
    target.pending.add(page);
    render();
    try {
      const saved=await api(target.path,{method:'PUT',body});
      if (session!==target) return;
      if (status!=='reviewing') {
        target.notes.delete(page);
        if (current===sheet) note.value='';
      }
      update([saved]);
    } catch (e) {
      if (session!==target) return;
      if (current===sheet) error.textContent=e.message;
      // A lost response may still have committed. Re-read before another attempt.
      await sync().catch(()=>{});
    } finally {
      target.pending.delete(page);
      if (session===target) render();
    }
  }

  // Entering or leaving review mode never claims a sheet or changes its verdict.
  toggle.onclick=()=>bar.hidden ? expand(true) : exitReview();
  $('closeSheetReview').onclick=exitReview;
  $('reviewStart').onclick=()=>save('reviewing');
  $('reviewClear').onclick=()=>save('clear');
  $('reviewIssues').onclick=()=>save('issues');
  note.oninput=()=>session.notes.set(current.number,note.value);
  $('reviewPin').onclick=()=>{
    if (ready()) {
      pin();
      $('reviewError').textContent='';
    } else $('reviewError').textContent='Wait for this sheet to finish loading.';
  };
  $('reviewNext').onclick=async ()=>{
    const page=nextUnreviewed();
    if (!page) return;
    try { await jump(page); }
    catch(e) { $('reviewError').textContent=e.message; }
  };

  $('reviewHistory').onclick=()=>{
    const target=session, page=current.number, list=$('reviewEvents'), ticket=++historyRequest;
    $('reviewLogTitle').textContent='Sheet '+page+' · Review history';
    list.replaceChildren();
    log.showModal();
    async function load(before) {
      more.hidden=true;
      const message=el('li','Loading…','meta');
      list.append(message);
      try {
        const rows=await api(target.path+'?page='+page+(before?'&before='+before:''),{signal:target.controller.signal});
        if (ticket!==historyRequest || target!==session) return;
        message.remove();
        for (const row of rows) {
          const entry=el('li'), badge=el('span',labels[row.status],'review-state');
          tag(badge,row.status);
          entry.append(badge,el('strong',row.name),el('small',time.format(new Date(row.changed))));
          if (row.note) entry.append(el('p',row.note));
          list.append(entry);
        }
        if (!rows.length) list.append(el('li','No earlier reviews.','meta'));
        more.hidden=rows.length<50;
        more.onclick=()=>load(rows.at(-1).version);
      } catch(e) { message.textContent=e.message; }
    }
    void load();
  };

  let rankings=[];
  function showRanking() {
    const sorted=rankings.slice();
    if ($('reviewSort').value==='clear') sorted.sort((a,b)=>b.clear-a.clear);
    $('reviewersList').replaceChildren(...sorted.map((row,index)=>{
      const tr=el('tr'), name=el('th',row.name);
      name.scope='row';
      name.prepend(el('span',String(index+1)));
      tr.append(name,el('td',row.completed),el('td',row.clear),el('td',row.issues));
      return tr;
    }));
  }
  $('reviewSort').onchange=showRanking;
  async function rank() {
    const message=$('reviewersMessage'), table=$('reviewerTable'), ticket=++leaderboardRequest;
    table.hidden=true;
    message.textContent='Loading reviews…';
    try {
      const rows=await api('/reviewers'+(scope.value==='revision'?'?revision='+session.revision:''));
      if (ticket!==leaderboardRequest) return;
      message.textContent=rows.length?'':'No completed reviews yet.';
      rankings=rows;
      showRanking();
      table.hidden=!rows.length;
    } catch(e) { if (ticket===leaderboardRequest) message.textContent=e.message; }
  }
  scope.onchange=rank;
  $('catalogReviewers').onclick=$('openReviewers').onclick=()=>{
    scope.value=session?'revision':'all';
    scope.options[1].disabled=!session;
    $('reviewersDialog').showModal();
    void rank();
  };
  return {reset,open,activate,sync};
}
