#!/usr/bin/env node
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { matchesPreviewHost, previewHost } from './preview-host.mjs';
import { previewRoot, resolvePreviewPath } from './preview-path.mjs';

const output = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const port = Number(process.env.PORT ?? 4173);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error('PORT must be an integer between 0 and 65535.');
  process.exit(1);
}

let root;
try {
  root = await previewRoot(output);
} catch {
  console.error('No built site found in dist/. Run npm run build, then npm start.');
  process.exit(1);
}

const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.pdf': 'application/pdf',
};

const server = createServer(async (request, response) => {
  const send = (status, message, headers = {}) => {
    response.writeHead(status, {
      'Content-Type': 'text/plain; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      ...headers,
    });
    response.end(request.method === 'HEAD' ? undefined : message);
  };

  if (!matchesPreviewHost(request.headersDistinct.host, request.socket.localPort)) {
    send(400, 'Invalid preview host.\n');
    return;
  }

  if (!['GET', 'HEAD'].includes(request.method)) {
    send(405, 'Method not allowed.\n', { Allow: 'GET, HEAD' });
    return;
  }

  try {
    const result = await resolvePreviewPath(root, request.url ?? '/');
    if (result.status === 400) return send(400, 'Invalid request path.\n');
    if (result.status === 301) return send(301, 'Moved.\n', { Location: result.location });
    if (result.status !== 200) return send(404, 'Not found.\n');
    const { file, size } = result;
    response.writeHead(200, {
      'Content-Type': types[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': size,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });
    if (request.method === 'HEAD') response.end();
    else createReadStream(file).on('error', () => response.destroy()).pipe(response);
  } catch (error) {
    send(['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code) ? 404 : 500, 'Could not serve this file.\n');
  }
});

server.on('error', (error) => {
  console.error(error.code === 'EADDRINUSE'
    ? `Port ${port} is already in use. Try PORT=4174 npm start.`
    : `Preview could not start: ${error.message}`);
  process.exitCode = 1;
});
server.listen(port, previewHost, () => {
  console.log(`Elsewhere preview: http://${previewHost}:${server.address().port}`);
  console.log('Serving dist/ only. Press Ctrl+C to stop.');
});
