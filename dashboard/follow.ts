// Speaker notes for a second machine that follow the slides.
// /stage reports its slide to the main dashboard (localhost only); this separate listener serves read-only
// notes plus that one value, so a laptop on the same network (or a tunnel) can follow without reaching
// anything that changes state. Off unless FOLLOW_PORT is set.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import * as stage from './stage.ts';

const followPage = new URL('./follow.html', import.meta.url);
const chaptersPath = new URL('./stage-chapters.js', import.meta.url);
const planPath = new URL('./talk-plan.json', import.meta.url);

export interface StageNow {
  chapter: number;
  ref: string | null;
  at: number;
}

let now: StageNow = { chapter: 0, ref: null, at: 0 };

/** Called by the main dashboard when /stage reports its slide. */
export function setNow(chapter: unknown, ref: unknown): StageNow {
  if (typeof chapter !== 'number' || !Number.isInteger(chapter) || chapter < 0) throw new Error('chapter: a slide index');
  now = { chapter, ref: typeof ref === 'string' ? ref : null, at: Date.now() };
  return now;
}

function send(res: ServerResponse, status: number, type: string, body: string | Buffer): void {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(body);
}

export function startFollow(port: number, host: string): void {
  createServer((req, res) => {
    if (req.method !== 'GET') return send(res, 405, 'text/plain', 'read-only');
    const url = new URL(req.url ?? '/', 'http://follow');
    if (url.pathname === '/') return send(res, 200, 'text/html; charset=utf-8', readFileSync(followPage));
    // `page` lets an open notes page reload itself when follow.html changes on disk.
    if (url.pathname === '/now') return send(res, 200, 'application/json', JSON.stringify({ ...now, page: statSync(followPage).mtimeMs }));
    if (url.pathname === '/stage-chapters.js') return send(res, 200, 'text/javascript; charset=utf-8', readFileSync(chaptersPath));
    if (url.pathname === '/talk-plan.json') {
      return existsSync(planPath) ? send(res, 200, 'application/json', readFileSync(planPath)) : send(res, 200, 'application/json', '{}');
    }
    if (url.pathname === '/prompt') {
      const step = Number(url.searchParams.get('step'));
      const text = stage.isStep(step) ? stage.prompt(step) : undefined;
      return send(res, text === undefined ? 404 : 200, 'application/json', JSON.stringify({ text: text ?? null }));
    }
    send(res, 404, 'text/plain', 'not found');
  }).listen(port, host, () => console.log(`speaker notes that follow /stage on http://${host === '0.0.0.0' ? '<this machine>' : host}:${port}  (read-only)`));
}
