// Run with Node and the client's installed TypeScript: node scripts/check_spotify_api.mjs
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from '../client/node_modules/typescript/lib/typescript.js';

const owner = 'a'.repeat(64);
const events = new EventTarget();
const storage = () => {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key),
  };
};
Object.assign(globalThis, {
  location: {origin: 'https://dqueue.salguerosantiago.dev'},
  localStorage: storage(),
  sessionStorage: storage(),
  window: events,
  document: Object.assign(new EventTarget(), {hidden: false}),
  DQueueVault: {read: () => '', save: () => true, wifi: () => true},
});
Object.defineProperty(globalThis, 'navigator', {value: {onLine: true, userAgent: 'test'}, configurable: true});
sessionStorage.setItem('dqueue-web-auth-streaming', JSON.stringify({owner, name: 'Test', refresh: 'refresh'}));

const calls = [];
const selections = [];
let releaseFirst;
const firstPage = new Promise(resolve => { releaseFirst = resolve; });
let firstRequested;
const requested = new Promise(resolve => { firstRequested = resolve; });
globalThis.fetch = async (input, options = {}) => {
  const url = new URL(input);
  if (url.pathname === '/api/mobile/session') {
    assert.equal(options.credentials,'same-origin');
    assert.equal(options.headers.get('X-DQueue-Web'),'1');
    assert.deepEqual(JSON.parse(options.body),{platform:'web'});
    return Response.json({
      owner, name: 'Test', access_token: 'access', sync_token: 'sync', expires_in: 3600,
    });
  }
  assert.equal(url.hostname, 'api.spotify.com');
  calls.push([options.method, url.pathname, url.searchParams.get('offset')]);
  if (url.pathname === '/v1/me/playlists') {
    assert.equal(url.searchParams.get('limit'), '50');
    const offset = Number(url.searchParams.get('offset'));
    if (offset === 0) {
      firstRequested();
      await firstPage;
      assert.equal(options.signal.aborted, false, 'one canceled observer aborted the shared request');
    }
    return Response.json({
      offset, total: 2,
      items: [{id: (offset ? 'B' : 'A').repeat(22), name: `List ${offset}`}],
      next: offset === 0 ? 'https://api.spotify.com/v1/me/playlists?offset=1' : null,
    });
  }
  if (url.pathname === '/v1/me/tracks') return Response.json(
    {error: {reason: 'QUOTA_EXCEEDED'}}, {status: 429, headers: {'Retry-After': '60'}}
  );
  if (url.pathname === '/v1/me/player/queue') {
    assert.equal(options.method,'POST');
    assert.equal(url.searchParams.get('device_id'),'device/2');
    assert.equal(url.searchParams.get('uri'),'spotify:track:'+'D'.repeat(22));
    return new Response(null, {status:204});
  }
  if (url.pathname === '/v1/me/player/play') {
    selections.push({device:url.searchParams.get('device_id'), body:JSON.parse(options.body)});
    return new Response(null, {status: 204});
  }
  assert.fail(`Unexpected request: ${url}`);
};

const source = await readFile(new URL('../client/androidSpotify.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.ESNext}}).outputText;
const spotify = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));
assert.equal(sessionStorage.getItem('dqueue-web-auth-streaming'),null);
assert.equal((await spotify.startWeb()).owner,owner);
const canceled = new AbortController();
const survivor = new AbortController();
const first = spotify.readPlaylists(canceled.signal);
const firstResult = assert.rejects(first, {name: 'AbortError'});
const second = spotify.playlists(survivor.signal);
await requested;
canceled.abort();
releaseFirst();
await firstResult;
const lists = await second;
assert.deepEqual(lists.map(item => item.id), ['A'.repeat(22), 'B'.repeat(22)]);
assert.deepEqual(calls, [
  ['GET', '/v1/me/playlists', '0'],
  ['GET', '/v1/me/playlists', '1'],
]);

const scan = () => spotify.readSpotifyPages('saved', new AbortController().signal, () => {}, () => {});
await assert.rejects(scan(), error => error instanceof spotify.SpotifyError && error.status === 429 && error.quota);
await assert.rejects(scan(), error => error instanceof spotify.SpotifyError && error.status === 429 && error.quota);
assert.equal(calls.filter(([, path]) => path === '/v1/me/tracks').length, 1,
  'quota must neither retry automatically nor send a second request during Retry-After');
await spotify.playInBrowser('spotify:track:' + 'C'.repeat(22), 'device');
assert.equal(calls.filter(([, path]) => path === '/v1/me/player/play').length, 1,
  'an endpoint quota must not block player commands');
assert.deepEqual(selections,[{device:'device',body:{uris:['spotify:track:'+'C'.repeat(22)]}}]);
await spotify.enqueueInBrowser('spotify:track:'+'D'.repeat(22),'device/2');
assert.equal(calls.filter(([, path])=>path==='/v1/me/player/queue').length,1);
globalThis.fetch = async () => new Response(null, {status:503});
await assert.rejects(spotify.disconnect(), /No se pudo cerrar/);
assert.equal(spotify.identity().owner,owner);
globalThis.fetch = async (url,opts) => {
  assert.equal(new URL(url).pathname,'/api/mobile/logout');
  assert.equal(opts.credentials,'same-origin');
  assert.equal(opts.headers.get('X-DQueue-Web'),'1');
  return new Response(null,{status:204});
};
await spotify.disconnect();
assert.equal(spotify.identity(),undefined);
console.log('Shared Spotify API: coalescing, cancellation, endpoint quota, playback and logout retry OK');
