import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';
import { whoByHash } from './auth.mjs';
import { idPattern } from './http.mjs';
import { retryNotices } from './erp-notices.mjs';
import { checkedSketch } from '../web/sketch.mjs';
import { erpTasks, member } from './review.mjs';

export class ReviewTasks extends WorkerEntrypoint {
  async list(id, role, projects) {
    return erpTasks(this.env.DB.withSession('first-primary'), id, role, projects);
  }
}

const leaseMs = 18000;
const maxConnections = 48;
const isUnit = n => Number.isFinite(n) && n >= 0 && n <= 1;

export class ReviewRoom extends DurableObject {
  send(socket, message) {
    try { socket.send(JSON.stringify(message)); }
    catch { socket.close(1011, 'Connection closed'); }
  }

  active(exclude) {
    return this.ctx.getWebSockets().filter(socket => socket !== exclude && socket.deserializeAttachment()?.until > Date.now());
  }

  presence(exclude) {
    const sockets = this.active(exclude);
    // Keep per-tab cursors. The picker uses the first active view of each member.
    const people = sockets.map(socket => socket.deserializeAttachment())
      .sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0))
      .map(({ connection, actor, name, viewport }) => ({ connection, actor, name, ...viewport }));
    for (const socket of sockets) this.send(socket, { type: 'presence', people });
  }

  async authorize(state) {
    const db = this.env.DB.withSession('first-primary');
    const request = new Request('https://review-room/', { headers: { 'CF-Connecting-IP': state.ip } });
    const actor = await whoByHash(db, request, this.env, state.hash, false);
    await member(db, state.doc, actor);
    return actor;
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/change' && request.method === 'POST') {
      if (request.headers.get('X-Review-Deleted') === '1') {
        for (const socket of this.ctx.getWebSockets()) socket.close(1008, 'Drawing deleted');
        return new Response(null, { status: 204 });
      }
      for (const socket of this.active()) this.send(socket, { type: 'changed' });
      return new Response(null, { status: 204 });
    }
    if (path !== '/connect' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response(null, { status: 404 });
    const doc = request.headers.get('X-Review-Document');
    const hash = request.headers.get('X-Review-Session');
    if (!idPattern.test(doc ?? '') || !/^[a-f0-9]{64}$/.test(hash ?? '')) return new Response(null, { status: 403 });
    const state = { doc, hash, ip: request.headers.get('CF-Connecting-IP') ?? 'unknown' };
    try {
      const actor = await this.authorize(state);
      const sockets = this.ctx.getWebSockets();
      if (sockets.length >= maxConnections || sockets.filter(socket => socket.deserializeAttachment()?.actor === actor.id).length >= 4) {
        return new Response(null, { status: 429 });
      }
      const { 0: client, 1: server } = new WebSocketPair();
      this.ctx.acceptWebSocket(server);
      const connection = crypto.randomUUID();
      server.serializeAttachment({ ...state, actor: actor.id, name: actor.name, connection, until: Date.now() + leaseMs });
      this.send(server, { type: 'hello', connection });
      this.presence();
      return new Response(null, { status: 101, webSocket: client });
    } catch (error) {
      return new Response(null, { status: [401, 403, 404].includes(error.status) ? error.status : 503 });
    }
  }

  async webSocketMessage(socket, data) {
    if (typeof data !== 'string' || data.length > 1024) return socket.close(1008, 'Invalid message');
    const message = parse(data);
    if (!message || !['presence', 'ping'].includes(message.type)) return;
    const state = socket.deserializeAttachment();
    if (!state) return socket.close(1008, 'Sign in required');
    const now = Date.now();
    if (message.type === 'ping' || state.until <= now) {
      if (state.renewed && now - state.renewed < 8000) return;
      state.renewed = now;
      socket.serializeAttachment(state);
      try {
        const actor = await this.authorize(state);
        if (actor.id !== state.actor) return socket.close(1008, 'Access expired');
        const latest = socket.deserializeAttachment();
        Object.assign(latest, { until: Date.now() + leaseMs, name: actor.name });
        socket.serializeAttachment(latest);
        this.send(socket, { type: 'changed' });
        this.presence();
      } catch (error) {
        socket.close([401, 403, 404].includes(error.status) ? 1008 : 1011, 'Review access unavailable');
      }
      return;
    }
    if (state.updated && now - state.updated < 80) return;
    const { revision, page, x, y, cx, cy, zoom, rotation } = message;
    if (!idPattern.test(revision ?? '') || !Number.isInteger(page) || page < 1 || page > 200 ||
      ![x, y, cx, cy].every(isUnit) || ![0, 90, 180, 270].includes(rotation) || !Number.isFinite(zoom) || zoom < 0.05 || zoom > 8) return;
    state.updated = now;
    socket.serializeAttachment(state);
    let pages = state.pages;
    if (state.viewport?.revision !== revision) {
      pages = await this.env.DB.prepare('SELECT pages FROM revisions WHERE id=? AND doc=?').bind(revision, state.doc).first('pages');
    }
    const latest = socket.deserializeAttachment();
    if (!pages || page > pages || latest.updated !== now || latest.until <= Date.now()) return;
    const sketch = checkedSketch(message.sketch);
    socket.serializeAttachment({ ...latest, pages, viewport: { revision, page, x, y, cx, cy, zoom, rotation, sketch } });
    this.presence();
  }

  webSocketClose(socket) { this.presence(socket); }
  webSocketError(socket) { this.presence(socket); }
}

function parse(data) {
  try { return JSON.parse(data); } catch { return null; }
}

export default {
  fetch() { return new Response(null, { status: 404 }); },
  scheduled(controller, env, ctx) {
    ctx.waitUntil(retryNotices(env.DB.withSession('first-primary'), env.ERP_AUTH));
  }
};
