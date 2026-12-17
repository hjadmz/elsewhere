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
  const resolve = t.mock.method(fs, 'realpath', () => assert.fail('unexpected lookup'));
  for (const target of ['notes', '/unfinished%']) {
    assert.deepEqual(await resolvePreviewPath(root, target), { status: 400 });
  }
  for (const target of ['/notes/.draft', '/notes/%2Edraft']) {
    assert.deepEqual(await resolvePreviewPath(root, target), { status: 404 });
  }
  assert.equal(resolve.mock.callCount(), 0);
});

test('both file and index lookups check the resolved location before stat', async t => {
  const { dir, output } = await fixture(t);
  const root = await previewRoot(output);
  const folder = join(root, 'work');
  await fs.mkdir(folder);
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
