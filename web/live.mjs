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
