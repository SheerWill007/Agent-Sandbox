import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import test from 'node:test';

const dist = new URL('../dist/', import.meta.url);
const html = await readFile(new URL('index.html', dist), 'utf8');
const site = 'https://agent-sandboxx.vercel.app/';

test('builds the homepage with project-specific messaging', () => {
  assert.match(html, /Agent Sandbox — Hardware-isolated execution for AI agents/);
  assert.match(html, /Give every agent/);
  assert.match(html, /TypeScript SDK/);
  assert.match(html, /REST API/);
  assert.match(html, /MCP server/);
});

test('every local asset and in-page anchor exists', async () => {
  const targets = [...html.matchAll(/(?:href|src)="([^"]+)"/g)].map(m => m[1]);
  const anchors = targets.filter(t => t.startsWith('#'));
  const assets = targets.filter(t => t.startsWith('/'));
  assert.ok(anchors.length > 0 && assets.length > 0);

  for (const anchor of anchors) {
    assert.ok(html.includes(`id="${anchor.slice(1)}"`), `missing anchor ${anchor}`);
  }
  for (const asset of assets) await access(new URL(`.${asset}`, dist));
});

test('metadata points at the live site and an image that exists', async () => {
  assert.ok(html.includes(`<link rel="canonical" href="${site}">`));
  assert.ok(html.includes(`<meta property="og:url" content="${site}">`));
  const image = html.match(/property="og:image" content="([^"]+)"/)?.[1];
  assert.ok(image?.startsWith(site));
  await access(new URL(image.slice(site.length), dist));
});

test('credits the project author', () => {
  assert.match(html, /<meta name="author" content="William Law">/);
  assert.match(html, /"author":\{"@type":"Person","name":"William Law"/);
});
