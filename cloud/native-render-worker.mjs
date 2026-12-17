import { DurableObject } from 'cloudflare:workers';
import { idPattern } from './http.mjs';
import { pdfLimit, pdfPartSize } from './files.mjs';
import { readRenderJob, renderJob } from './native-render.mjs';
import { prepareDueRevision } from './prepared-pages.mjs';

const backoff = () => new Response(null, { status: 503, headers: { 'Retry-After': '2', 'X-Review-Queue': 'busy' } });

export class NativeRaster extends DurableObject {
  queued = 0;
  queue = Promise.resolve();

  async fetch(request) {
    const prepare = new URL(request.url).pathname === '/prepare-page';
    if (this.queued >= (prepare ? 1 : 4)) return backoff();
    this.queued++;
    const work = this.queue.then(() => this.process(request));
    this.queue = work.catch(() => {});
    try { return await work; }
    catch (error) {
      if (request.method === 'HEAD') {
        const detail = String(error?.message ?? error).replace(/[^ -~]/g, ' ').slice(0, 240);
        return new Response(null, { status: 503, headers: { 'X-Renderer-Readiness': detail } });
      }
      return backoff();
    }
    finally { this.queued--; }
  }

  async port() {
    const container = this.ctx.container;
    if (!container.running) {
      container.start({ enableInternet: false });
      await container.setInactivityTimeout(120000);
    }
    const port = container.getTcpPort(8080);
    const deadline = Date.now() + 30000;
    let failure;
    do {
      try {
        const probe = await port.fetch('http://renderer/health', { method: 'HEAD', signal: AbortSignal.timeout(1500) });
        if (probe.ok) return { port, prepared: probe.headers.get('X-Review-Prepared') === '1',
          names: probe.headers.get('X-Review-Sheet-Names') === '1' };
        failure = `HTTP ${probe.status}`;
      } catch (error) { failure = error?.message; }
      await new Promise(resolve => setTimeout(resolve, 300));
    } while (Date.now() < deadline);
    throw Error(`Native renderer did not start: ${failure ?? 'port unavailable'}`);
  }

  async process(request) {
    const pathname = new URL(request.url).pathname;
    if (request.method === 'HEAD' && pathname === '/ready') {
      const { prepared, names } = await this.port();
      return new Response(null, { status: 204, headers: { 'X-Review-Prepared': prepared ? '1' : '0',
        'X-Review-Sheet-Names': names ? '1' : '0' } });
    }
    const { revision, bytes, pages, ...input } = await readRenderJob(request);
    if (!idPattern.test(revision ?? '') || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > pdfLimit ||
        !Number.isInteger(pages) || pages < 1 || pages > 200) return new Response(null, { status: 400 });
    const prepare = pathname === '/prepare-page';
    const namesOnly = prepare && input.namesOnly === true;
    const job = prepare
      ? { pages, page: input.page, pageBudget: input.pageBudget, reduced: input.reduced }
      : renderJob(input, pages);
    if (prepare && (!Number.isInteger(job.page) || job.page < 1 || job.page > pages)) return new Response(null, { status: 400 });
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(prepare ? 79000 : 50000)]);
    signal.throwIfAborted();
    let port, prepared, names;
    try { ({ port, prepared, names } = await this.port()); }
    catch (error) {
      if (prepare) console.warn('Review renderer startup will retry');
      throw error;
    }
    if (prepare && (!prepared || (namesOnly && !names))) {
      // The minute tick can otherwise keep an old 120-second warm instance
      // alive indefinitely after an image rollout. Only retire it while idle.
      await this.ctx.container.setInactivityTimeout(5000);
      return new Response(null, { status: 425 });
    }
    const source = `http://renderer/source/${revision}`;
    try {
      const staged = await port.fetch(source, { method: 'HEAD', signal });
      if (!staged.ok) {
        const offsetHint = Number(staged.headers.get('X-Source-Offset'));
        const resume = Number.isSafeInteger(offsetHint) && offsetHint >= 0 && offsetHint < bytes && offsetHint % pdfPartSize === 0;
        for (let offset = resume ? offsetHint : 0; offset < bytes; offset += pdfPartSize) {
          signal.throwIfAborted();
          const length = Math.min(bytes - offset, pdfPartSize);
          const file = await this.env.FILES.get(`revisions/${revision}/original.pdf`, { range: { offset, length } });
          if (!file || file.size !== bytes) throw Error('Original unavailable');
          const fixed = new FixedLengthStream(length);
          const writing = file.body.pipeTo(fixed.writable, { signal });
          const [part] = await Promise.all([port.fetch(`${source}?offset=${offset}&total=${bytes}`, {
            method: 'PUT', body: fixed.readable, signal
          }), writing]);
          if (!part.ok) throw Error('Could not stage original');
        }
      }
    } catch (error) {
      if (prepare) console.warn('Review source staging will retry', { timeout: signal.aborted });
      throw error;
    }
    try {
      return await port.fetch(`http://renderer/${namesOnly ? 'sheet-name' : prepare ? 'prepare' : 'render'}/${revision}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(job), signal
      });
    } catch (error) {
      if (!prepare) throw error;
      console.warn('Review sheet connection will retry', { timeout: signal.aborted });
      return new Response(null, { status: 503 });
    }
  }
}

function raster(env, revision) {
  const partition = Number.parseInt(revision[0], 16) % 2;
  return env.RASTER.getByName(`raster-${partition}`);
}

function prepare(env, preferred, budget) {
  return prepareDueRevision(env, (input, signal) => raster(env, input.revision).fetch('https://native-render/prepare-page', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal
  }), preferred, budget).catch(() => console.warn('Review preview preparation is pending'));
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === '/ready' && request.method === 'HEAD') {
      return env.RASTER.getByName('raster-0').fetch('https://native-render/ready', { method: 'HEAD' });
    }
    const revision = pathname.startsWith('/prepare/') ? pathname.slice(9) : '';
    if (request.method === 'POST' && idPattern.test(revision)) {
      ctx.waitUntil(prepare(env, revision, 23000));
      return new Response(null, { status: 202 });
    }
    if (pathname !== '/render' || request.method !== 'POST') {
      return new Response(null, { status: 404 });
    }
    const input = await readRenderJob(request);
    if (!idPattern.test(input?.revision ?? '')) return new Response(null, { status: 400 });
    return raster(env, input.revision).fetch('https://native-render/render', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal: request.signal
    });
  },
  scheduled(controller, env, ctx) {
    ctx.waitUntil(prepare(env));
  }
};
