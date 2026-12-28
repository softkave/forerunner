import {promises as fs} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {NoopForeLogger} from '../../utils/foreLogger/NoopForeLogger.js';
import {writeHostsFile} from '../helpers.js';

const exec = vi.hoisted(() => vi.fn());
vi.mock('child_process', () => ({execFile: exec}));

const logger = new NoopForeLogger();
const original = '127.0.0.1 original\n';
const content = '127.0.0.1 replacement\n';
const write = fs.writeFile.bind(fs);
let dir: string;
let hostsFilePath: string;
beforeEach(async () => {
  exec.mockReset();
  dir = await fs.mkdtemp(join(tmpdir(), 'hosts-write-test-'));
  hostsFilePath = join(dir, 'custom');
  await write(hostsFilePath, original);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(dir, {recursive: true, force: true});
});

test('restores only the custom target after a partial direct write', async () => {
  const error = new Error('disk full');
  const writes = vi.spyOn(fs, 'writeFile').mockImplementationOnce(async () => {
    await write(hostsFilePath, content.slice(0, 5));
    throw error;
  });
  await expect(writeHostsFile({hostsFilePath, content, logger})).rejects.toBe(
    error
  );
  expect(writes.mock.calls.map(([target]) => target)).toEqual([
    hostsFilePath,
    hostsFilePath,
  ]);
  expect(await fs.readFile(hostsFilePath, 'utf8')).toBe(original);
  expect(exec).not.toHaveBeenCalled();
});

test('failed privileged copy restores a partial file and cleans both private directories', async () => {
  const failure = new Error('copy interrupted');
  vi.spyOn(fs, 'writeFile').mockRejectedValueOnce(
    Object.assign(new Error(), {code: 'EACCES'})
  );
  exec.mockImplementation((_cmd, [, source, target], done) => {
    const first = exec.mock.calls.length === 1;
    void fs
      .readFile(source)
      .then(bytes => write(target, first ? bytes.subarray(0, 5) : bytes))
      .then(() => done(first ? failure : null), done);
  });
  await expect(writeHostsFile({hostsFilePath, content, logger})).rejects.toBe(
    failure
  );
  expect(await fs.readFile(hostsFilePath, 'utf8')).toBe(original);
  expect(exec).toHaveBeenCalledTimes(2);
  const dirs = new Set<string>();
  for (const [cmd, [action, source, target]] of exec.mock.calls) {
    expect([cmd, action, target]).toEqual(['sudo', 'cp', hostsFilePath]);
    dirs.add(dirname(source));
    await expect(fs.stat(dirname(source))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  }
  expect(dirs.size).toBe(2);
});

test('does not overwrite a concurrent edit', async () => {
  await expect(
    writeHostsFile({hostsFilePath, content, logger, expectedContent: 'older'})
  ).rejects.toThrow('changed');
  expect(await fs.readFile(hostsFilePath, 'utf8')).toBe(original);
  expect(exec).not.toHaveBeenCalled();
});
