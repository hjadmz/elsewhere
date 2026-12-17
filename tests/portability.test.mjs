import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, promises as fs } from 'node:fs';
import { createServer, get } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSite } from '../scripts/build.mjs';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const origin = 'https://static.example';
const mime = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif',
  '.gif': 'image/gif', '.ico': 'image/x-icon', '.pdf': 'application/pdf',
};
const variants = [];
const exampleFiles = files => files.filter(file => file.startsWith('examples/')).sort();
let temporary;

async function filesWithin(directory, base = directory) {
  const files = [];
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await filesWithin(filename, base));
    else files.push(path.relative(base, filename).split(path.sep).join('/'));
  }
  return files;
}

before(async () => {
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'elsewhere-portability-'));
  const read = async file => JSON.parse(await fs.readFile(path.join(project, file), 'utf8'));
  const starter = await read('starter.json');
  const profiles = {
    configured: await read('profile.json'),
    demo: await read('examples/minimal.json'),
    starter,
    personal: {
      ...starter, name: 'Portable example', bio: 'My projects and contact information.',
      site: { favicon: 'assets/personal.ico' },
      portrait: { src: 'assets/portrait-example.svg', alt: '' },
      groups: [{ links: [
        { label: 'My work', url: 'work.html' },
        { label: 'Case study', url: 'examples/case-study.html' },
        { label: 'A document', url: 'assets/document.pdf' },
        { label: 'Say hello', url: 'mailto:hello@example.com' },
      ] }],
    },
  };
  for (const [name, profile] of Object.entries(profiles)) {
    const root = path.join(temporary, name);
    await fs.mkdir(root);
    await fs.cp(path.join(project, 'public'), path.join(root, 'public'), { recursive: true });
    await fs.cp(path.join(project, 'examples'), path.join(root, 'examples'), { recursive: true });
    await fs.writeFile(path.join(root, 'profile.json'), JSON.stringify(profile));
    // Supply the stock fixtures' icon if the owner replaced it. Never repair the configured build.
    const stockIcon = path.join(root, 'public/assets/favicon.svg');
    if ((name === 'demo' || name === 'starter') && !existsSync(stockIcon)) {
      await fs.writeFile(stockIcon, '<svg xmlns="http://www.w3.org/2000/svg"/>');
    }
    if (name === 'personal') {
      // One linked page and one unlinked owner file with a demo filename.
      await fs.mkdir(path.join(root, 'public/examples'), { recursive: true });
      await fs.writeFile(path.join(root, 'public/examples/case-study.html'), '<a href="../index.html">Back to profile</a>');
      await fs.writeFile(path.join(root, 'public/examples/minimal.html'), '<h1>Owner portfolio</h1>');
      await fs.writeFile(path.join(root, 'public/assets/personal.ico'), 'fixture');
      await fs.writeFile(path.join(root, 'public/work.html'), '<!doctype html><html lang="en"><head><title>Work</title><link rel="stylesheet" href="assets/site.css"></head><body><a href="index.html">Back to profile</a><img src="assets/portrait-example.svg" alt=""></body></html>');
      await fs.writeFile(path.join(root, 'public/assets/document.pdf'), '%PDF-1.4\n% portable static test fixture\n');
    }
    const ownerExamples = new Map();
    if (!profile.demo) {
      const publicRoot = path.join(root, 'public');
      for (const file of exampleFiles(await filesWithin(publicRoot))) {
        ownerExamples.set(file, await fs.readFile(path.join(publicRoot, file)));
      }
    }
    const built = await buildSite(root);
    for (const mount of ['/', '/people/alex/']) {
      const host = path.join(temporary, `${name}-${mount === '/' ? 'root' : 'nested'}`);
      const target = path.join(host, mount.slice(1));
      await fs.mkdir(target, { recursive: true });
      await fs.cp(built.directory, target, { recursive: true });
      variants.push({ name, profile, host, mount, ownerExamples, pages: built.pages, files: await filesWithin(target) });
    }
  }
});

after(async () => { if (temporary) await fs.rm(temporary, { recursive: true, force: true }); });

const unescapeAttribute = value => value.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
function attribute(tag, name) {
  const found = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'));
  return found ? unescapeAttribute(found[1] ?? found[2]) : undefined;
}

// Check the actual emitted asset graph using browser URL resolution. This runs
// without sockets in the ordinary test suite; optional HTTP tests below serve
// these same unmodified copies with a plain file server and no application code.
async function inspectDeployment(variant) {
  const pending = variant.files.filter(file => file.endsWith('.html')).map(file => new URL(variant.mount + file, origin));
  const visited = new Map();
  const reference = (raw, from, resource) => {
    if (!raw || raw.startsWith('#')) return;
    const target = new URL(raw, from);
    if (target.origin !== origin) {
      assert.equal(resource, false, `${from.pathname} must not need an external runtime asset: ${raw}`);
      return;
    }
    assert.ok(target.pathname.startsWith(variant.mount), `${raw} in ${from.pathname} escaped the deployed directory ${variant.mount}`);
    target.search = '';
    target.hash = '';
    if (target.pathname.endsWith('/')) target.pathname += 'index.html';
    pending.push(target);
  };
  while (pending.length) {
    const url = pending.shift();
    if (visited.has(url.pathname)) continue;
    const filename = path.join(variant.host, decodeURIComponent(url.pathname.slice(1)));
    const info = await fs.stat(filename).catch(error => {
      throw new Error(`Broken deployed reference ${url.pathname} (${variant.name} at ${variant.mount})`, { cause: error });
    });
    assert.ok(info.isFile(), `${url.pathname} must resolve to a file`);
    const extension = path.extname(filename).toLowerCase();
    assert.ok(mime[extension], `Add an explicit MIME expectation for ${url.pathname}`);
    visited.set(url.pathname, { filename, type: mime[extension] });
    if (extension === '.html') {
      const html = await fs.readFile(filename, 'utf8');
      assert.doesNotMatch(html, /<base\b/i, 'A fixed document base would prevent arbitrary subdirectory hosting');
      for (const found of html.matchAll(/<(a|link|script|img|source)\b[^>]*>/gi)) {
        const tag = found[0];
        const name = found[1].toLowerCase();
        if (name === 'link' && !['stylesheet', 'icon', 'preload', 'modulepreload'].includes(attribute(tag, 'rel'))) continue;
        reference(attribute(tag, ['a', 'link'].includes(name) ? 'href' : 'src'), url, name !== 'a');
      }
    } else if (extension === '.css') {
      const stylesheet = await fs.readFile(filename, 'utf8');
      for (const found of stylesheet.matchAll(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^\s)]+))\s*\)/g)) {
        reference(found[1] ?? found[2] ?? found[3], url, true);
      }
    }
  }
  return visited;
}

test('non-demo builds preserve owner examples byte for byte without generating demo pages', async () => {
  for (const { name, profile, host, mount, files, pages, ownerExamples } of variants) {
    if (profile.demo) continue;
    assert.deepEqual(pages, ['index.html'], `Unexpected generated pages for ${name}`);
    assert.ok(!files.includes('guide.html'));
    assert.deepEqual(exampleFiles(files), [...ownerExamples.keys()], `Unexpected examples for ${name} at ${mount}`);
    for (const [file, original] of ownerExamples) {
      const deployed = await fs.readFile(path.join(host, mount.slice(1), file));
      assert.ok(deployed.equals(original), `Changed owner file ${file} for ${name} at ${mount}`);
    }
  }
});

test('configured, demo, starter and personalized builds work at domain root and a nested path', async () => {
  for (const variant of variants) {
    const graph = await inspectDeployment(variant);
    const prefix = variant.mount;
    const favicon = variant.profile.site?.favicon?.trim() || 'assets/favicon.svg';
    for (const resource of ['index.html', 'assets/site.css', 'assets/enhance.js', favicon]) {
      assert.ok(graph.has(prefix + resource), `Missing ${resource} for ${variant.name} at ${prefix}`);
    }
    assert.ok([...graph.keys()].some(filename => filename.endsWith('.woff2')), 'Self-hosted fonts must resolve from CSS');
    const html = await fs.readFile(path.join(variant.host, prefix.slice(1), 'index.html'), 'utf8');
    // The graph includes every HTML file, even pages the homepage never links to.
    const homeLinks = new Set(Array.from(html.matchAll(/<a\b[^>]*>/gi), ([tag]) => attribute(tag, 'href')));
    assert.match(html, /<h1>[^<]+<\/h1>/);
    assert.equal(attribute(html.match(/<link rel="icon"[^>]*>/)?.[0] ?? '', 'href'), favicon);
    assert.match(html, /<a class="(?:link-row|featured-link)" href="/);
    if (variant.name === 'demo' || (variant.name === 'configured' && variant.profile.demo)) {
      assert.match(html, /class="demo-bar"/);
      assert.match(html, /name="robots" content="noindex, nofollow"/);
      for (const file of ['guide.html', 'examples/minimal.html', 'examples/portrait.html', 'examples/directory.html']) {
        if (variant.name === 'demo') assert.ok(homeLinks.has(file), `Demo homepage must link to ${file}`);
        assert.ok(graph.has(prefix + file), `Default demo must keep ${file} reachable`);
      }
    } else {
      assert.doesNotMatch(html, /class="demo-bar"|name="robots"/);
      if (!variant.profile.site?.url) assert.doesNotMatch(html, /rel="canonical"/);
    }
    if (variant.name === 'personal') {
      assert.match(html, /<h1>Portable example<\/h1>/);
      for (const { url } of variant.profile.groups[0].links) {
        assert.ok(homeLinks.has(url), `Personal fixture homepage must link to ${url}`);
      }
      assert.match(html, /<img\b[^>]*\ssrc="assets\/portrait-example\.svg"/i);
      assert.ok(graph.has(prefix + 'work.html'));
      assert.ok(graph.has(prefix + 'assets/document.pdf'));
      assert.ok(graph.has(prefix + 'assets/portrait-example.svg'));
    }
  }
});

function fetchLocal(url) {
  return new Promise((resolve, reject) => {
    get(url, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
      response.on('error', reject);
    }).on('error', reject);
  });
}

test('plain HTTP hosting serves every emitted page and asset at root and nested paths', {
  skip: process.env.ELSEWHERE_TEST_HTTP !== '1' ? 'Run npm run test:hosting for loopback HTTP integration.' : false,
}, async () => {
  for (const variant of variants) {
    const graph = await inspectDeployment(variant);
    // Only the copied dist folder is visible to this fixture. It has no renderer,
    // login middleware, API routes, package dependencies, or SPA fallback.
    const server = createServer(async (request, response) => {
      const url = new URL(request.url, origin);
      if (url.pathname.endsWith('/')) url.pathname += 'index.html';
      const entry = graph.get(url.pathname);
      if (!entry) { response.writeHead(404); response.end('Not found'); return; }
      response.writeHead(200, { 'Content-Type': entry.type });
      response.end(await fs.readFile(entry.filename));
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      for (const [pathname, entry] of graph) {
        const response = await fetchLocal(base + pathname);
        assert.equal(response.status, 200, pathname);
        assert.equal(response.headers.location, undefined, `${pathname} must not redirect to domain-root assets or authentication`);
        assert.equal(response.headers['content-type'], entry.type, pathname);
        assert.deepEqual(response.body, await fs.readFile(entry.filename), pathname);
      }
      assert.equal((await fetchLocal(base + variant.mount)).status, 200);
      assert.equal((await fetchLocal(base + '/not-a-route')).status, 404);
      if (variant.mount !== '/') assert.equal((await fetchLocal(base + '/assets/site.css')).status, 404, 'Nested hosting cannot rely on assets at the domain root');
    } finally {
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  }
});
