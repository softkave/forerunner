import {runDockerOneOffAsRoot} from '../utils/docker.js';

const DEFAULT_CERT_MOUNT_PATH = '/certs';

/**
 * Runtime TLS private key material bind-mounted into the official `mongo`
 * image. Excludes `ca.key.pem` so the CA signing key stays host-owned for
 * regeneration.
 */
function buildMongoSslKeyFileLoop(
  mountPath: string,
  body: string
): string {
  // `*.key.pem` matches `ca.key.pem`; skip that file explicitly.
  return `
for f in "${mountPath}"/*.crt.key.pem "${mountPath}"/*.key.pem; do
  [ -f "$f" ] || continue
  case "$f" in
    */ca.key.pem) continue ;;
  esac
  ${body}
done
`.trim();
}

function buildSetMongoSslCertOwnershipShell(mountPath: string): string {
  return buildMongoSslKeyFileLoop(
    mountPath,
    'chown mongodb:mongodb "$f"; chmod 600 "$f"'
  );
}

function buildRestoreMongoSslCertOwnershipShell(
  mountPath: string,
  uid: number,
  gid: number
): string {
  return buildMongoSslKeyFileLoop(
    mountPath,
    `chown "${uid}:${gid}" "$f"`
  );
}

function requireHostUidGid(): {uid: number; gid: number} {
  if (
    typeof process.getuid !== 'function' ||
    typeof process.getgid !== 'function'
  ) {
    throw new Error(
      'Restoring Mongo SSL cert ownership requires process.getuid()/getgid() (Unix hosts)'
    );
  }
  return {uid: process.getuid(), gid: process.getgid()};
}

/**
 * Sets ownership on host cert key files bind-mounted into the official `mongo`
 * image. Mongod runs as `mongodb` and refuses group/world-readable PEMs, so
 * keys must be `mongodb:mongodb` mode `600`. Does not touch `ca.key.pem`.
 */
export async function setBindMountOwnershipForMongoSslCerts(params: {
  hostCertDir: string;
  mongoVersion: string;
  containerMountPath?: string;
}): Promise<void> {
  const mountPath = params.containerMountPath ?? DEFAULT_CERT_MOUNT_PATH;
  const image = `mongo:${params.mongoVersion}`;
  await runDockerOneOffAsRoot({
    image,
    hostBindPath: params.hostCertDir,
    containerMountPath: mountPath,
    shellCommand: buildSetMongoSslCertOwnershipShell(mountPath),
  });
}

/**
 * Returns runtime TLS key files to the invoking host user so forerunner (and
 * the operator) can delete/replace them after `mongo stop` or before
 * `mongo generate-certs`.
 */
export async function restoreBindMountOwnershipForMongoSslCerts(params: {
  hostCertDir: string;
  mongoVersion: string;
  containerMountPath?: string;
  uid?: number;
  gid?: number;
}): Promise<void> {
  const mountPath = params.containerMountPath ?? DEFAULT_CERT_MOUNT_PATH;
  const image = `mongo:${params.mongoVersion}`;
  const {uid, gid} =
    params.uid !== undefined && params.gid !== undefined
      ? {uid: params.uid, gid: params.gid}
      : requireHostUidGid();
  await runDockerOneOffAsRoot({
    image,
    hostBindPath: params.hostCertDir,
    containerMountPath: mountPath,
    shellCommand: buildRestoreMongoSslCertOwnershipShell(mountPath, uid, gid),
  });
}
