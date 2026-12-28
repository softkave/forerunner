/* eslint-disable n/no-process-exit */

import assert from 'assert';
import {isIP} from 'node:net';
import {execFile} from 'child_process';
import fs, {promises as fsp} from 'fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {promisify} from 'util';
import {ConsoleForeLogger} from '../utils/foreLogger/ConsoleForeLogger.js';
import {IForeLogger} from '../utils/foreLogger/types.js';

const HOSTS_FILE = '/etc/hosts';
const BACKUP_FILE = '/etc/hosts.backup';

const execFileAsync = promisify(execFile);

export interface HostEntry {
  ip: string;
  hostname: string;
  comment?: string;
}

function parseHostsLine(line: string) {
  const hash = line.indexOf('#');
  const mapping = hash < 0 ? line : line.slice(0, hash);
  const comment = hash < 0 ? '' : line.slice(hash);
  const [ip, ...names] = mapping.trim().split(/\s+/);
  return {ip, names, comment};
}

export function parseHostsFile(params: {content: string}): HostEntry[] {
  return params.content.split(/\r?\n/).flatMap(line => {
    const {ip, names, comment} = parseHostsLine(line);
    return names.map(hostname => ({ip, hostname, comment}));
  });
}

export function formatHostsFile(params: {entries: HostEntry[]}): string {
  return params.entries
    .map(
      ({ip, hostname, comment}) =>
        [ip, hostname, comment].filter(Boolean).join('\t') + '\n'
    )
    .join('');
}

/** Edit only matching lines. Setting one address family leaves the other intact. */
function editHostname(
  content: string,
  hostname: string,
  targetIp?: string
): string {
  assert.ok(/^[^\s#]+$/.test(hostname), 'Invalid hostname');
  if (targetIp !== undefined) {
    assert.ok(isIP(targetIp), 'Invalid IP address');
  }
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  let mapped = false;
  const edited = content.replace(
    /([^\r\n]+)(\r?\n|$)/g,
    (original, line: string, ending: string) => {
      const {ip, names, comment} = parseHostsLine(line);
      if (
        !names.includes(hostname) ||
        (targetIp && isIP(ip) !== isIP(targetIp))
      ) {
        return original;
      }
      const siblings = names.filter(name => name !== hostname);
      const remaining = siblings.length
        ? [ip, siblings.join(' '), comment].filter(Boolean).join('\t')
        : comment;
      if (!targetIp) return remaining ? remaining + ending : '';
      if (mapped) return original;
      mapped = true;
      if (ip === targetIp) return original;
      if (!siblings.length) return line.replace(ip, targetIp) + ending;
      // Move just the requested alias, keeping its siblings on the original IP.
      return remaining + eol + targetIp + '\t' + hostname + ending;
    }
  );
  if (!targetIp || mapped) return edited;
  const separator = edited && !edited.endsWith('\n') ? eol : '';
  return edited + separator + targetIp + '\t' + hostname + eol;
}

export async function backupHostsFile(params: {
  hostsFilePath?: string;
  backupFilePath?: string;
  logger: IForeLogger;
  dontExitOnError?: boolean;
}): Promise<void> {
  const {
    hostsFilePath = HOSTS_FILE,
    backupFilePath = BACKUP_FILE,
    logger = new ConsoleForeLogger({silent: true}),
    dontExitOnError = false,
  } = params;
  try {
    await execFileAsync('cp', [hostsFilePath, backupFilePath]);
    logger.log(`Backup created at ${BACKUP_FILE}`);
  } catch (error) {
    logger.error('Failed to create backup:', error);
    logger.onSilentFail(error);
    if (!dontExitOnError) {
      process.exit(1);
    }
  }
}

export async function restoreHostsFile(params: {
  hostsFilePath?: string;
  backupFilePath?: string;
  logger: IForeLogger;
  dontExitOnError?: boolean;
}): Promise<void> {
  const {
    hostsFilePath = HOSTS_FILE,
    backupFilePath = BACKUP_FILE,
    logger = new ConsoleForeLogger({silent: true}),
    dontExitOnError = false,
  } = params;
  try {
    await execFileAsync('cp', [backupFilePath, hostsFilePath]);
    logger.log('Hosts file restored from backup');
  } catch (error) {
    logger.error('Failed to restore from backup:', error);
    logger.onSilentFail(error);
    if (!dontExitOnError) {
      process.exit(1);
    }
  }
}

export async function readHostsFile<TDontExitOnError extends boolean>(params: {
  hostsFilePath?: string;
  logger: IForeLogger;
  dontExitOnError?: TDontExitOnError;
}): Promise<TDontExitOnError extends true ? string | undefined : string> {
  const {
    hostsFilePath = HOSTS_FILE,
    logger = new ConsoleForeLogger({silent: true}),
    dontExitOnError = false,
  } = params;
  try {
    return (await fsp.readFile(
      hostsFilePath,
      'utf8'
    )) as TDontExitOnError extends true ? string | undefined : string;
  } catch (error) {
    logger.error('Failed to read hosts file:', error);
    logger.onSilentFail(error);
    if (!dontExitOnError) {
      process.exit(1);
    }

    return undefined as TDontExitOnError extends true
      ? string | undefined
      : string;
  }
}

async function copyWithSudo(
  target: string,
  content: Buffer,
  logger: IForeLogger
) {
  const dir = await fsp.mkdtemp(join(tmpdir(), 'forerunner-hosts-'));
  try {
    const source = join(dir, 'hosts');
    await fsp.writeFile(source, content, {mode: 0o600, flag: 'wx'});
    await execFileAsync('sudo', ['cp', source, target]);
  } finally {
    await fsp.rm(dir, {recursive: true, force: true}).catch(error => {
      logger.error('Failed to clean up hosts temporary directory:', error);
    });
  }
}

/** Keep the target inode and permissions. Never use the global backup for automatic recovery. */
export async function writeHostsFile(params: {
  content: string;
  hostsFilePath?: string;
  logger: IForeLogger;
  dontExitOnError?: boolean;
  expectedContent?: string;
}): Promise<void> {
  const {content, logger, expectedContent} = params;
  const target = resolve(params.hostsFilePath ?? HOSTS_FILE);
  const snapshot = await fsp.readFile(target);
  if (
    expectedContent !== undefined &&
    snapshot.toString() !== expectedContent
  ) {
    throw new Error('Hosts file changed during editing. Retry the operation.');
  }
  const next = Buffer.from(content);
  if (snapshot.equals(next)) return;

  let privileged = false;
  try {
    try {
      await fsp.writeFile(target, next);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EACCES' && code !== 'EPERM') throw error;
      privileged = true;
      logger.log('Write permission required, attempting with sudo...');
      await copyWithSudo(target, next, logger);
    }
  } catch (error) {
    // Avoid overwriting another editor's changes or prompting again on a denied copy.
    try {
      const current = await fsp.readFile(target);
      if (
        !current.equals(snapshot) &&
        next.subarray(0, current.length).equals(current)
      ) {
        if (privileged) await copyWithSudo(target, snapshot, logger);
        else await fsp.writeFile(target, snapshot);
      }
    } catch (restoreError) {
      logger.error('Failed to restore hosts file:', restoreError);
    }
    throw error;
  }
  logger.log('Hosts file updated successfully');
}

export async function canWriteHostsFileDirectly(
  hostsFilePath: string = HOSTS_FILE
): Promise<boolean> {
  try {
    await fsp.access(hostsFilePath, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export type SetHostsEntry = {hostname: string; ip?: string};

export type SetHostsParams = {
  hostsFilePath?: string;
  dontExitOnError?: boolean;
  logger: IForeLogger;
} & ({hosts: SetHostsEntry[]} | {hostname: string; ip?: string});

export async function setHosts(params: SetHostsParams): Promise<void> {
  const {
    hostsFilePath = HOSTS_FILE,
    dontExitOnError = false,
    logger = new ConsoleForeLogger({silent: true}),
  } = params;

  const hosts: SetHostsEntry[] =
    'hosts' in params
      ? params.hosts
      : [{hostname: params.hostname, ip: params.ip}];

  if (hosts.length === 0) {
    return;
  }

  const content = await fsp.readFile(hostsFilePath, 'utf8');
  let newContent = content;
  for (const {hostname, ip = '127.0.0.1'} of hosts) {
    newContent = editHostname(newContent, hostname, ip);
  }
  if (newContent === content) return;

  await writeHostsFile({
    content: newContent,
    expectedContent: content,
    hostsFilePath,
    logger,
    dontExitOnError,
  });
}

/** @deprecated Use `setHosts` with `hostname` (and optional `ip`) instead. */
export async function setHost(params: {
  hostsFilePath?: string;
  dontExitOnError?: boolean;
  logger: IForeLogger;
  hostname: string;
  ip?: string;
}): Promise<void> {
  await setHosts(params);
}

export async function removeHost(params: {
  hostsFilePath?: string;
  dontExitOnError?: boolean;
  logger: IForeLogger;
  hostname: string;
}): Promise<void> {
  const {
    hostsFilePath = HOSTS_FILE,
    dontExitOnError = false,
    logger = new ConsoleForeLogger({silent: true}),
    hostname,
  } = params;

  logger.log(`Removing ${hostname}`);

  const content = await fsp.readFile(hostsFilePath, 'utf8');
  const newContent = editHostname(content, hostname);
  if (newContent === content) {
    logger.log(`Hostname ${hostname} not found in hosts file`);
    return;
  }

  await writeHostsFile({
    content: newContent,
    expectedContent: content,
    hostsFilePath,
    logger,
    dontExitOnError,
  });
}

export async function listHosts(params: {
  hostsFilePath?: string;
  dontExitOnError?: boolean;
  logger: IForeLogger;
}): Promise<HostEntry[]> {
  const {
    hostsFilePath = HOSTS_FILE,
    dontExitOnError = false,
    logger = new ConsoleForeLogger({silent: true}),
  } = params;

  const content = await readHostsFile({hostsFilePath, dontExitOnError, logger});
  assert.ok(content !== undefined, 'Hosts file not found');
  const entries = parseHostsFile({content});

  if (entries.length === 0) {
    return [];
  }

  return entries;
}

export async function listHostsAndPrint(params: {
  hostsFilePath?: string;
  dontExitOnError?: boolean;
  logger: IForeLogger;
}): Promise<void> {
  const {
    hostsFilePath = HOSTS_FILE,
    dontExitOnError = false,
    logger = new ConsoleForeLogger({silent: true}),
  } = params;

  const entries = await listHosts({hostsFilePath, dontExitOnError, logger});

  if (entries.length === 0) {
    logger.log('No host entries found');
    return;
  }

  logger.log('Current host entries:');
  entries.forEach(entry => {
    logger.log(`  - IP: ${entry.ip}`);
    logger.log(`    Hostname: ${entry.hostname}`);
    if (entry.comment) {
      logger.log(`    Comment: ${entry.comment}`);
    }
  });
}
