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

async function resolveInside(root, candidate) {
  if (!insideRoot(root, candidate)) return null;
  const file = await fs.realpath(candidate);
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
  if (path.includes('\0') || path.includes('\\') || path.split('/').some((part) => part.startsWith('.'))) {
    return { status: 404 };
  }

  let file = await resolveInside(root, join(root, path));
  if (!file) return { status: 404 };
  let info = await fs.stat(file);
  if (info.isDirectory()) {
    if (!path.endsWith('/')) return { status: 301, location: `${raw}/${target.slice(raw.length)}` };
    file = await resolveInside(root, join(file, 'index.html'));
    if (!file) return { status: 404 };
    info = await fs.stat(file);
  }
  if (!info.isFile()) return { status: 404 };
  return { status: 200, file, size: info.size };
}
