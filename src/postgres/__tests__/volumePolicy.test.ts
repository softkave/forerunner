import {beforeEach, expect, test, vi} from 'vitest';
import {postgresRunConfigSchema} from '../postgresRunConfig.js';
import {startPostgresInstance} from '../startPostgresInstance.js';
import {stopPostgresInstance} from '../stopPostgresInstance.js';
import {isContainerRunning} from '../utils.js';

const docker = vi.hoisted(() => vi.fn());
vi.mock('child_process', async importOriginal => ({
  ...(await importOriginal<typeof import('child_process')>()),
  execFile: (
    cmd: string,
    args: string[],
    opts: unknown,
    done: (error: null) => void
  ) => {
    docker(cmd, args);
    done(null);
  },
}));
vi.mock('../../utils/spawnInherit.js', () => ({spawnInherit: docker}));
vi.mock('../../utils/docker.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../../utils/docker.js')>()),
  ensureDockerAvailable: vi.fn(),
  isContainerRunning: vi.fn().mockResolvedValue(false),
  containerExists: vi.fn().mockResolvedValue(true),
  volumeExists: vi.fn().mockResolvedValue(true),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

for (const volumeName of [undefined, 'custom-data']) {
  const containerName = 'pg-test';
  const target = volumeName ?? containerName;
  const removal = ['volume', 'rm', target];
  test.each([undefined, true, false])(
    'volume ' + target + ' with keep=%s',
    async keep => {
      const postgresRunConfig = postgresRunConfigSchema.parse({
        port: 5432,
        containerName,
        volumeName,
        keep,
      });
      await startPostgresInstance({postgresRunConfig});
      expect(
        docker.mock.calls.filter(([, args]) => args[0] === 'volume')
      ).toEqual(keep === false ? [['docker', removal]] : []);
      docker.mockClear();
      await stopPostgresInstance({containerName, postgresRunConfig});
      expect(
        docker.mock.calls.filter(([, args]) => args[0] === 'volume')
      ).toEqual(keep === false ? [['docker', removal]] : []);
      docker.mockClear();
      await stopPostgresInstance({
        containerName,
        postgresRunConfig,
        removeVolume: true,
      });
      expect(docker).toHaveBeenCalledWith('docker', removal);
    }
  );
}

test('starting a running disposable instance leaves its volume alone', async () => {
  vi.mocked(isContainerRunning).mockResolvedValueOnce(true);
  await startPostgresInstance({
    postgresRunConfig: postgresRunConfigSchema.parse({
      port: 5432,
      containerName: 'running',
      keep: false,
    }),
  });
  expect(docker).not.toHaveBeenCalled();
});
