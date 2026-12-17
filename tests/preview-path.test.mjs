import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { previewRoot, resolvePreviewPath } from '../scripts/preview-path.mjs';

async function fixture(t) {
  const dir = await fs.mkdtemp(join(tmpdir(), 'elsewhere-preview-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const output = join(dir, 'dist');
  await fs.mkdir(output);
  await fs.writeFile(join(output, 'index.html'), 'Home');
  return { dir, output };
}

test('preview serves the root, directory indexes and nested files with spaces and Unicode', async t => {
  const { output } = await fixture(t);
  const root = await previewRoot(output);
  await fs.mkdir(join(root, 'my work'));
  await fs.writeFile(join(root, 'my work', 'index.html'), 'Work');
  const name = '松 notes.txt';
  await fs.writeFile(join(root, 'my work', name), 'Notes');
  assert.deepEqual(await resolvePreviewPath(root, '/'), { status: 200, file: join(root, 'index.html'), size: 4 });
  assert.deepEqual(await resolvePreviewPath(root, '/my%20work?view=1'), {
    status: 301, location: '/my%20work/?view=1',
  });
  assert.deepEqual(await resolvePreviewPath(root, '/my%20work/'), {
    status: 200, file: join(root, 'my work', 'index.html'), size: 4,
  });
  assert.deepEqual(await resolvePreviewPath(root, `/my%20work/${encodeURIComponent(name)}?view=1`), {
    status: 200, file: join(root, 'my work', name), size: 5,
  });
});

for (const type of ['dir', 'file']) {
  test(`preview startup rejects a symbolic link for ${type === 'dir' ? 'dist' : 'index.html'}`, async t => {
    const { dir, output } = await fixture(t);
    const entry = type === 'dir' ? output : join(output, 'index.html');
    const original = type === 'dir' ? join(dir, 'copy') : join(output, 'home.html');
    await fs.rename(entry, original);
    try {
      await fs.symlink(original, entry, type);
    } catch (error) {
      if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) return t.skip(error.code);
      throw error;
    }
    await assert.rejects(previewRoot(output), /Invalid preview output/);
  });
}

test('invalid and hidden names are rejected before filesystem resolution', async t => {
  const { output } = await fixture(t);
  const root = await previewRoot(output);
  t.mock.method(fs, 'lstat', () => assert.fail('unexpected root lookup'));
  t.mock.method(fs, 'readdir', () => assert.fail('unexpected directory lookup'));
  const resolve = t.mock.method(fs, 'realpath', () => assert.fail('unexpected lookup'));
  for (const target of ['notes', '/unfinished%']) {
    assert.deepEqual(await resolvePreviewPath(root, target), { status: 400 });
  }
  for (const target of ['/notes/.draft', '/notes/%2Edraft']) {
    assert.deepEqual(await resolvePreviewPath(root, target), { status: 404 });
  }
  assert.equal(resolve.mock.callCount(), 0);
});

test('missing entries skip realpath and a rebuild refreshes the available files', async t => {
  const { dir, output } = await fixture(t);
  const root = await previewRoot(output);
  const lookup = t.mock.method(fs, 'realpath');
  await assert.rejects(resolvePreviewPath(root, '/notes.txt'), { code: 'ENOENT' });
  assert.equal(lookup.mock.callCount(), 0);

  await fs.rename(output, join(dir, 'previous'));
  await fs.mkdir(output);
  await fs.writeFile(join(output, 'index.html'), 'Home');
  await fs.writeFile(join(output, 'notes.txt'), 'New');
  assert.deepEqual(await resolvePreviewPath(root, '/notes.txt'), {
    status: 200, file: join(root, 'notes.txt'), size: 3,
  });
});

test('the filesystem decides whether equivalent spellings or trailing slashes resolve', async t => {
  const { output } = await fixture(t);
  const root = await previewRoot(output);
  await fs.writeFile(join(root, 'File.TXT'), 'Text');
  await fs.writeFile(join(root, 'café.txt'), 'Text');
  for (const name of ['file.txt', 'File.txt', 'café.txt'.normalize('NFD'), 'File.TXT/']) {
    const expected = await fs.realpath(join(root, name)).catch(error => error);
    const lookup = resolvePreviewPath(root, '/' + name);
    if (expected instanceof Error) await assert.rejects(lookup, { code: expected.code });
    else assert.deepEqual(await lookup, { status: 200, file: expected, size: 4 });
  }
});

test('a replaced preview root must still be a directory before listing entries', async t => {
  const { output } = await fixture(t);
  const root = await previewRoot(output);
  t.mock.method(fs, 'lstat', async () => ({ isDirectory: () => false }));
  t.mock.method(fs, 'readdir', () => assert.fail('unexpected directory lookup'));
  assert.deepEqual(await resolvePreviewPath(root, '/'), { status: 404 });
});

test('a link reported in a file, directory or index slot is rejected before resolution', async t => {
  const { output } = await fixture(t);
  const root = await previewRoot(output);
  // Synthetic directory entries only. No link or target is created.
  t.mock.method(fs, 'readdir', async () => ['notes.txt', 'work', 'index.html']);
  const lstat = fs.lstat;
  const link = { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false };
  const checks = t.mock.method(fs, 'lstat', async file => file === root ? lstat(file) : link);
  t.mock.method(fs, 'realpath', () => assert.fail('unexpected link resolution'));
  for (const target of ['/notes.txt', '/work/post.html', '/', '/Work/']) {
    assert.deepEqual(await resolvePreviewPath(root, target), { status: 404 });
  }
  assert.equal(checks.mock.calls.at(-1).arguments[0], join(root, 'Work'));
});

test('both file and index lookups check the resolved location before stat', async t => {
  const { dir, output } = await fixture(t);
  const root = await previewRoot(output);
  const folder = join(root, 'work');
  await fs.mkdir(folder);
  await fs.writeFile(join(root, 'notes.txt'), 'Notes');
  await fs.writeFile(join(folder, 'index.html'), 'Work');
  // Simulate a different canonical location without following a link or reading any other files.
  const sibling = join(await fs.realpath(dir), 'dist-copy', 'index.html');
  const realpath = fs.realpath;
  const files = [join(root, 'notes.txt'), join(folder, 'index.html')];
  t.mock.method(fs, 'realpath', async file => files.includes(file) ? sibling : realpath(file));
  const stat = t.mock.method(fs, 'stat');
  assert.deepEqual(await resolvePreviewPath(root, '/notes.txt'), { status: 404 });
  assert.deepEqual(await resolvePreviewPath(root, '/work/'), { status: 404 });
  assert.deepEqual(stat.mock.calls.map(call => call.arguments[0]), [folder]);
});
