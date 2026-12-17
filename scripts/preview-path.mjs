import fs from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';

export async function previewRoot(output) {
  // Match the build's requirement for a real output directory and a regular index.
  if (!(await fs.lstat(output)).isDirectory() || !(await fs.lstat(join(output, 'index.html'))).isFile()) {
    throw new Error('Invalid preview output');
  }
  return fs.realpath(output);
}

function insideRoot(root, file) {
  const part = relative(root, file);
  return !isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`)
    && !part.split(sep).some((segment) => segment.startsWith('.'));
}

function listedName(entries, name) {
  const exact = entries.find(item => item === name);
  if (exact) return exact;
  // Allow only Unicode composition and one-to-one case variants of a listed
  // entry. The filesystem must also accept that spelling on this volume.
  const requested = Array.from(name);
  for (const entry of entries) {
    for (const form of ['NFC', 'NFD']) {
      const letters = Array.from(entry.normalize(form));
      if (letters.length !== requested.length) continue;
      const spelling = letters.map((letter, i) =>
        [letter, letter.toLowerCase(), letter.toUpperCase()].find(value => value === requested[i]));
      if (spelling.every(Boolean)) return spelling.join('');
    }
  }
  throw Object.assign(new Error('Missing preview entry'), { code: 'ENOENT' });
}

async function resolveEntry(root, directory, name, trailingSlash = false) {
  const selected = listedName(await fs.readdir(directory), name);
  const candidate = join(directory, selected);
  if (!insideRoot(root, candidate)) return null;
  // Check the actual entry without following links, including for alternate spellings.
  const entry = await fs.lstat(candidate);
  if (!entry.isFile() && !entry.isDirectory()) return null;
  const file = await fs.realpath(trailingSlash ? join(candidate, sep) : candidate);
  return insideRoot(root, file) ? file : null;
}

export async function resolvePreviewPath(root, target) {
  if (!target.startsWith('/') || target.startsWith('//')) return { status: 400 };
  const raw = target.split('?')[0];
  let path;
  try {
    path = decodeURIComponent(raw);
  } catch {
    return { status: 400 };
  }
  // Inspect the original path before normalization can remove traversal segments.
  const parts = path.split('/').filter(Boolean);
  if (path.includes('\0') || path.includes('\\') || parts.some(part => part.startsWith('.'))) {
    return { status: 404 };
  }

  // A rebuild can replace dist/ while the preview is running.
  if (!(await fs.lstat(root)).isDirectory()) return { status: 404 };
  let file = root;
  for (const [i, part] of parts.entries()) {
    file = await resolveEntry(root, file, part, i === parts.length - 1 && path.endsWith('/'));
    if (!file) return { status: 404 };
  }
  let info = await fs.stat(file);
  if (info.isDirectory()) {
    if (!path.endsWith('/')) return { status: 301, location: `${raw}/${target.slice(raw.length)}` };
    file = await resolveEntry(root, file, 'index.html');
    if (!file) return { status: 404 };
    info = await fs.stat(file);
  }
  if (!info.isFile()) return { status: 404 };
  return { status: 200, file, size: info.size };
}
