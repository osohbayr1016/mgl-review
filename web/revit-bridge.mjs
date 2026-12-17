// The browser can detect a responding add-in, but cannot inspect Windows installations.
export const revitPorts=[47821,47824,47827];
export const year=port=>port-47800+2000;
export const revitErrors={
  'select-one':'Revit дээр нэг элемент сонгоод дахин оролдоно уу.',
  'no-model':'Live Bridge холбогдлоо. Хадгалсан төсөл идэвхгүй байна. File → Open → Project цэсээр энэ зургийн .rvt файлыг нээх эсвэл нээлттэй төслийнхөө цонхыг сонгоно уу.',
  'wrong-model':'Өөр төсөл идэвхтэй байна. Холбосон төслийнхөө цонхыг сонгох эсвэл File → Open → Project цэсээр .rvt файлаа нээгээд дахин оролдоно уу.',
  'no-sheets':'Идэвхтэй төсөлд хуудас олдсонгүй. Зөв төслөө нээж, Project Browser → Sheets хэсгийг шалгаад дахин оролдоно уу.',
  hidden:'Элемент энэ харагдацад харагдахгүй байна. Revit дээр элементийн харагдацыг шалгана уу.',
  missing:'Холбосон хуудас эсвэл элемент олдсонгүй. Зөв төсөл нээлттэй эсэхийг шалгана уу.',
  'missing-element':'Холбосон элемент олдсонгүй. Устсан бол шинэ элементийг сонгоод Relink дарна уу.',
  'missing-view':'Холбосон харагдац олдсонгүй. Зөв төслөө шалгаад шаардлагатай бол өөр харагдацаас дахин холбоно уу.',
  busy:'Revit завгүй байна. Тушаалаа дуусгаж, нээлттэй харилцах цонхоо хаагаад дахин оролдоно уу.',
  unavailable:'Revit энэ харагдац эсвэл элементийг нээж чадсангүй. Төслөө шалгаад дахин оролдоно уу.',
  blocked:'Хөтөч холболтыг хориглосон байна. Хаягийн мөрний зүүн талын дүрсийг дарж Site settings → Local network access → Allow сонгоод дахин оролдоно уу.',
  offline:'Live Bridge-тэй холбогдсонгүй. Revit хаалттай эсвэл нэмэлт суугаагүй байж болно.',
  upgrade:'Live Bridge-ийн хуучин хувилбар хуудас нээх боломжгүй байна. Нэмэлтээ шинэчилнэ үү.'
};

export function bridgeError(code) {
  if (!Object.hasOwn(revitErrors,code)) code='unavailable';
  return Object.assign(Error(revitErrors[code]),{bridgeCode:code});
}

export async function sendToRevit(port,command,signal) {
  const timeout=AbortSignal.timeout(8500);
  try {
    const response=await fetch('http://127.0.0.1:'+port+'/mgl-review/',{
      method:'POST',headers:{'X-MGL-Revit':'1'},body:command,
      credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',
      signal:signal?AbortSignal.any([signal,timeout]):timeout
    });
    if (response.status===400 && command==='sheets') throw bridgeError('upgrade');
    if (!response.ok) throw bridgeError('unavailable');
    return await response.text();
  } catch (error) {
    signal?.throwIfAborted();
    if (error.bridgeCode) throw error;
    throw bridgeError(timeout.aborted?'busy':'offline');
  }
}

export async function probeRevit(ports,command,signal) {
  const replies=await Promise.all(ports.map(async port=>{
    try { return {port,value:await sendToRevit(port,command,signal)}; }
    catch (error) {
      signal?.throwIfAborted();
      return {port,value:error.bridgeCode};
    }
  }));
  return replies.filter(r=>r.value!=='offline');
}

export async function offlineReason() {
  for (const name of ['loopback-network','local-network-access']) {
    try { if ((await navigator.permissions.query({name})).state==='denied') return 'blocked'; }
    catch { /* This browser may not expose the permission. */ }
  }
  return 'offline';
}

async function downloadBridge(button,status,signal) {
  const filename='MglReviewBridge.zip';
  button.disabled=true;
  status.textContent='Татаж байна…';
  try {
    const response=await fetch('/api/revit/'+filename,{
      credentials:'same-origin',cache:'no-store',redirect:'error',
      signal:AbortSignal.any([signal,AbortSignal.timeout(30000)])
    });
    if (response.status===401 || response.status===403) {
      status.textContent='Review-д дахин нэвтэрч, зургийг бүтэн цонхонд нээгээд татна уу.';
      return;
    }
    if (!response.ok || !response.headers.get('Content-Type')?.includes('zip')) throw Error();
    const blob=await response.blob();
    if (!blob.size || signal.aborted) throw Error();
    const link=document.createElement('a');
    link.href=URL.createObjectURL(blob);
    link.download=filename;
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),60000);
    status.textContent='Файлаа Downloads (Ctrl + J) хэсгээс олоорой.';
    return true;
  } catch {
    if (!signal.aborted) status.textContent='Файлыг татаж чадсангүй. Холболтоо шалгаад дахин татна уу. Алдаа давтагдвал IT багт хандана уу.';
  } finally { button.disabled=false; }
}

export function showBridgeGuide({el,hosted,reason='offline',retry,launch,signal}) {
  if (signal?.aborted || document.querySelector('.bridge-guide[open]')) return;
  const dialog=el('dialog',null,'bridge-guide'), controller=new AbortController();
  const update=reason==='upgrade';
  const title=el('h2',update?'Live Bridge шинэчлэх':'Revit-тэй холбох');
  title.id='bridgeGuideTitle';
  dialog.setAttribute('aria-labelledby',title.id);
  const close=el('button','×','icon-button');
  close.type='button';
  close.setAttribute('aria-label','Хаах');
  close.onclick=()=>dialog.close();
  const header=el('div',null,'bridge-heading');
  header.append(title,close);
  dialog.append(header);
  const setup=el('section',null,'bridge-setup');
  const guide=el('details',null,'bridge-instructions');
  guide.append(el('summary',update?'Шинэчлэх заавар':'Суулгах заавар'));
  if (hosted) {
    const download=el('button','Live Bridge татах','primary'), status=el('small');
    const ns='http://www.w3.org/2000/svg';
    const icon=document.createElementNS(ns,'svg'), path=document.createElementNS(ns,'path');
    icon.setAttribute('class','icon');
    icon.setAttribute('viewBox','0 0 24 24');
    icon.setAttribute('aria-hidden','true');
    path.setAttribute('d','M12 3v12m-5-5 5 5 5-5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3');
    icon.append(path);
    download.prepend(icon);
    download.type='button';
    download.autofocus=true;
    download.onclick=async()=>{
      if (await downloadBridge(download,status,controller.signal)) guide.open=true;
    };
    status.setAttribute('role','status');
    setup.append(download,status);
  } else {
    setup.append(el('p','Нэмэлтийг татахын тулд компанийн Review сайтад нэвтэрч Open in Revit дарна уу.'));
  }
  const steps=el('ol');
  steps.append(
    el('li','Ажлаа хадгалаад Revit-ээ хаана уу.'),
    el('li','ZIP файл дээр баруун товч → Extract All… → Extract.'),
    el('li',update?
      'Задалсан хавтсанд PowerShell нээгээд .\\Install.ps1 -Update ажиллуулна уу.':
      'Задалсан хавтас дахь Install.ps1 дээр баруун товч → Run with PowerShell.'),
    el('li','Revit-ээ нээгээд Live Bridge-ийг зөвшөөрч, төслөө (.rvt) нээнэ үү.'),
    el('li','Review рүү буцаж «Дахин холбогдох» дарна уу.')
  );
  const help=el('details');
  help.append(el('summary','Холбогдохгүй байвал'),
    el('p','Run with PowerShell харагдахгүй бол Show more options сонгоно уу. Суулгах эрх хүрэхгүй бол IT багт хандана уу.'),
    el('p','Revit дээр Add-Ins → MGL Review байгаа эсэхийг шалгана уу. Хөтөч дээр Local network access → Allow сонгоно уу.'));
  if (!update) help.append(el('p','Шинэчлэх бол Revit-ээ хааж, задалсан хавтсанд PowerShell нээгээд .\\Install.ps1 -Update ажиллуулна уу.'));
  guide.append(steps,help);
  setup.append(guide);
  dialog.append(setup);
  if (!update) {
    const links=el('div',null,'revit-launch');
    for (const port of revitPorts) {
      const link=el('a','Revit '+year(port));
      link.href='mglreview-revit-'+year(port)+'://launch';
      // Leave the link attached while the browser handles the registered protocol.
      link.onclick=()=>setTimeout(()=>{
        if (!dialog.open) return;
        dialog.close();
        launch(port);
      },0);
      links.append(link);
    }
    dialog.append(el('h3','Суулгасан бол Revit-ээ нээнэ үү'),links);
  }
  const again=el('button','Дахин холбогдох','bridge-retry');
  again.type='button';
  again.onclick=()=>{dialog.close();retry();};
  dialog.append(again);
  document.body.append(dialog);
  const dismiss=()=>dialog.close();
  signal?.addEventListener('abort',dismiss,{once:true});
  dialog.onclose=()=>{
    signal?.removeEventListener('abort',dismiss);
    controller.abort();
    dialog.remove();
  };
  dialog.showModal();
}
