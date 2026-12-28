import {spawnSync} from 'node:child_process';
import {expect, test} from 'vitest';

function quickStart(args: string[]) {
  // Make Docker unreachable even if CLI validation regresses.
  return spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      'src/bin.ts',
      'postgres',
      'start',
      '--container-name',
      'cli-test',
      '--port',
      '5432',
      ...args,
    ],
    {encoding: 'utf8', env: {...process.env, PATH: '/nonexistent'}}
  );
}

test.each([
  [['--user', 'admin'], '--password'],
  [['--password', 'demo-secret'], '--user'],
  [['--user', '', '--password', 'demo-secret'], '--user'],
  [['--user', 'admin', '--password', ' '], '--password'],
] as const)(
  'rejects incomplete credentials %j before Docker',
  (args, missing) => {
    const {status, stdout, stderr} = quickStart([...args]);
    expect(status).toBe(1);
    expect(stderr).toContain('non-empty ' + missing);
    expect(stdout + stderr).not.toContain('demo-secret');
    expect(stderr).not.toContain('Docker');
  }
);

test.each([
  {args: []},
  {args: ['--user', 'admin', '--password', 'demo-secret']},
])('valid credentials or trust mode reach Docker for $args', ({args}) => {
  expect(quickStart(args).stderr).toContain('Docker is not available');
});
