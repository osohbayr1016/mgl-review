// Both rooms send one cursor per connection. Older rooms may lack account IDs.
export function onlinePeople(peers, ownConnection) {
  const people = new Map();
  for (const peer of peers) {
    const id = peer.actor ?? peer.connection;
    const existing = people.get(id);
    if (!existing || peer.connection === ownConnection ||
        (existing.connection !== ownConnection && !existing.revision && peer.revision)) {
      people.set(id, peer);
    }
  }
  return people;
}

export function sameViewport(a, b) {
  return !!a && !!b && a.revision === b.revision && a.page === b.page && a.rotation === b.rotation &&
    a.zoom === b.zoom && a.cx === b.cx && a.cy === b.cy;
}

// Reconnect and replay; advance the cursor only after successful reconciliation.
export class LiveClient {
 constructor({onChange,onPresence,onState}){Object.assign(this,{onChange,onPresence,onState});this.generation=0;this.delay=250;this.seq=null;this.doc=null;this.socket=null;this.timer=null;this.lastPresence=null;}
 open(doc,seq=null){this.close();this.doc=doc;this.seq=seq;this.delay=250;this.connect();}
 close(){this.generation++;clearTimeout(this.timer);this.socket?.close();this.socket=null;this.doc=null;this.onPresence([],null);}
 connect(){if(!this.doc)return;const g=++this.generation, url=new URL('/api/documents/'+encodeURIComponent(this.doc)+'/live',location.href);url.protocol=url.protocol==='https:'?'wss:':'ws:';if(this.seq!==null)url.searchParams.set('after',this.seq);const ws=new WebSocket(url);this.socket=ws;this.lastPresence=null;let queue=Promise.resolve(),id=null;this.onState('Connecting');
 ws.onopen=()=>{if(g!==this.generation)return;this.delay=250;this.onState('Live');};
 ws.onmessage=e=>{queue=queue.then(async()=>{if(g!==this.generation)return;const m=JSON.parse(e.data);if(m.type==='hello')id=m.connection;else if(m.type==='presence')this.onPresence(m.people,id);else if(m.type==='snapshot'||m.type==='changes'){await this.onChange(m,this.doc);if(g===this.generation)this.seq=m.seq;}}).catch(()=>{if(g===this.generation)ws.close();});};
 ws.onclose=e=>{if(g!==this.generation)return;this.generation++;this.onPresence([],null);if(e.code===1008){this.onState('Access expired');return;}this.onState('Reconnecting');this.timer=setTimeout(()=>this.connect(),this.delay);this.delay=Math.min(10000,this.delay*2);};
 }
 publish(p){if(this.socket?.readyState!==WebSocket.OPEN||this.socket.bufferedAmount>=16384)return;const message=JSON.stringify({type:'presence',...p});if(message===this.lastPresence)return;this.socket.send(message);this.lastPresence=message;}
}

export class PollingClient {
  constructor({ onChange, onPresence, onState }) {
    Object.assign(this, { onChange, onPresence, onState });
  }

  open(doc, seq) {
    this.close();
    const state = { doc, seq, active: new AbortController(), delay: 2000, reconnectAt: 0 };
    this.session = state;
    this.onState('Connecting');
    this.connect(state);
    void this.poll(state);
  }

  connect(state) {
    if (!this.enabled || state.socket || Date.now() < state.reconnectAt || document.hidden) return;
    const url = new URL(`/api/documents/${encodeURIComponent(state.doc)}/live`, location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(url);
    state.socket = socket;
    state.last = null;
    socket.onopen = () => {
      if (state.active.signal.aborted) return;
      this.onState('Live');
      this.wake(state);
    };
    socket.onmessage = event => {
      if (state.active.signal.aborted) return;
      const message = JSON.parse(event.data);
      if (message.type === 'hello') state.connection = message.connection;
      else if (message.type === 'presence') this.onPresence(message.people, state.connection);
      else if (message.type === 'changed') this.wake(state);
    };
    socket.onclose = () => {
      if (state.active.signal.aborted) return;
      state.socket = null;
      state.reconnectAt = Date.now() + 5000;
      this.onPresence([], null);
      this.onState('Reconnecting');
      this.wake(state);
    };
  }

  wake(state) {
    clearTimeout(state.timer);
    if (state.polling) state.queued = true;
    else void this.poll(state);
  }

  async poll(state) {
    if (state.active.signal.aborted) return;
    state.polling = true;
    const connected = state.socket?.readyState === WebSocket.OPEN;
    try {
      if (!document.hidden) {
        this.connect(state);
        const params = new URLSearchParams({ after: state.seq, layers: '1', markups: '1', reactions: '1', reviews: '1' });
        const response = await fetch(`/api/documents/${encodeURIComponent(state.doc)}/changes?${params}`, { signal: state.active.signal });
        if ([401, 403, 404].includes(response.status)) {
          if (!state.active.signal.aborted) {
            this.close();
            this.onState('Access expired');
          }
          return;
        }
        if (!response.ok) throw Error('Sync failed');
        const message = await response.json();
        if (state.active.signal.aborted) return;
        if (message.type === 'snapshot' || message.events.length) await this.onChange(message, state.doc);
        if (state.active.signal.aborted) return;
        state.seq = message.seq;
        state.delay = 2000;
        this.onState(state.socket?.readyState === WebSocket.OPEN ? 'Live' : 'Synced');
      }
    } catch {
      if (state.active.signal.aborted) return;
      state.delay = Math.min(state.delay * 2, 15000);
      this.onState('Reconnecting');
    } finally {
      state.polling = false;
      if (!state.active.signal.aborted) {
        const delay = state.queued ? 0 : connected ? 12000 : state.delay;
        state.queued = false;
        state.timer = setTimeout(() => void this.poll(state), delay);
      }
    }
  }

  publish(viewport) {
    const state = this.session;
    if (state?.socket?.readyState !== WebSocket.OPEN || state.socket.bufferedAmount > 16384) return;
    const now = Date.now();
    if (!state.lastPing || now - state.lastPing >= 12000) {
      state.socket.send('{"type":"ping"}');
      state.lastPing = now;
    }
    if (!viewport) return;
    const message = JSON.stringify({ type: 'presence', ...viewport });
    if (state.last !== message) {
      state.socket.send(message);
      state.last = message;
    }
  }

  close() {
    const state = this.session;
    if (!state) return;
    this.session = null;
    state.active.abort();
    clearTimeout(state.timer);
    state.socket?.close();
    this.onPresence([], null);
  }
}
