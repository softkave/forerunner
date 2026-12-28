import {promises as fs} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {NoopForeLogger} from '../../utils/foreLogger/NoopForeLogger.js';
import {
  formatHostsFile,
  parseHostsFile,
  removeHost,
  setHosts,
} from '../helpers.js';

const logger = new NoopForeLogger();
const header = '# custom\r\n\r\n127.0.0.1 localhost\r\n::1 localhost\r\n';
const original = header + '10.0.0.1 app alias # team\r\n';
let dir: string;
let hostsFilePath: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'hosts-test-'));
  hostsFilePath = join(dir, 'hosts');
  await fs.writeFile(hostsFilePath, original);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(dir, {recursive: true, force: true});
});

test('listing and formatting retain both families and expose aliases', () => {
  const entries = parseHostsFile({content: original});
  expect(entries.map(e => e.hostname)).toEqual([
    'localhost',
    'localhost',
    'app',
    'alias',
  ]);
  expect(parseHostsFile({content: formatHostsFile({entries})})).toEqual(
    entries
  );
});

test('moves one alias without changing other addresses or comments', async () => {
  const params = {hostsFilePath, logger, hostname: 'alias', ip: '10.0.0.2'};
  await setHosts(params);
  await setHosts(params);
  expect(await fs.readFile(hostsFilePath, 'utf8')).toBe(
    header + '10.0.0.1\tapp\t# team\r\n10.0.0.2\talias\r\n'
  );
});

test('remove only the named alias', async () => {
  await removeHost({hostsFilePath, logger, hostname: 'app'});
  expect(await fs.readFile(hostsFilePath, 'utf8')).toBe(
    header + '10.0.0.1\talias\t# team\r\n'
  );
});

test('set updates only the matching address family', async () => {
  await setHosts({hostsFilePath, logger, hostname: 'localhost', ip: '::2'});
  expect(await fs.readFile(hostsFilePath, 'utf8')).toBe(
    original.replace('::1', '::2')
  );
});

test('batch insert works on an empty file', async () => {
  await fs.writeFile(hostsFilePath, '');
  await setHosts({
    hostsFilePath,
    logger,
    hosts: [{hostname: 'one'}, {hostname: 'two'}],
  });
  expect(await fs.readFile(hostsFilePath, 'utf8')).toBe(
    '127.0.0.1\tone\n127.0.0.1\ttwo\n'
  );
});
