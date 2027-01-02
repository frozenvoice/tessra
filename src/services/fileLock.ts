import * as fs from 'fs';

// libuv가 Windows에서만 해석하는 open 플래그다. Node는 상수로 공개하지 않는다.
const WINDOWS_DELETE_ON_CLOSE = 0x40; // UV_FS_O_TEMPORARY
const WINDOWS_NO_SHARING = 0x10000000; // UV_FS_O_EXLOCK
const USE_OS_LOCK = process.platform === 'win32';
// 잠금은 동기 저장 한 번 동안만 쥔다. 이보다 오래된 잠금 파일은 저장 중 종료된 프로세스가 남긴 것이다.
export const STALE_LOCK_MS = 10_000;

/**
 * held는 다른 프로세스가 쥔 잠금이다. denied는 Windows에서 막 풀린 잠금 파일이 지워지는 순간일 수도,
 * 폴더에 쓸 권한이 없는 것일 수도 있어 짧게만 다시 시도할 만하다. 나머지는 기다려도 풀리지 않는다.
 */
export function classifyFileLockError(error: unknown, useOsLock = USE_OS_LOCK): 'held' | 'denied' | 'failed' {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === 'EEXIST' || (useOsLock && code === 'EBUSY')) { return 'held'; }
  return useOsLock && (code === 'EPERM' || code === 'EACCES') ? 'denied' : 'failed';
}

/**
 * 여러 VS Code 창(프로세스) 사이의 잠금을 기다리지 않고 한 번 시도한다. 해제 함수를 돌려주며, 이미 잠겨 있으면 던진다.
 * Windows는 공유를 거부한 핸들을 쓰므로 프로세스가 강제 종료돼도 운영체제가 잠금을 풀고 파일을 지운다.
 * 다른 운영체제에는 Node로 쓸 수 있는 그런 잠금이 없어 배타적으로 만든 파일과 수명 제한을 쓴다.
 */
export function tryFileLock(lockPath: string, useOsLock = USE_OS_LOCK): () => void {
  if (useOsLock) {
    const handle = fs.openSync(lockPath,
      fs.constants.O_RDWR | fs.constants.O_CREAT | WINDOWS_DELETE_ON_CLOSE | WINDOWS_NO_SHARING);
    return () => fs.closeSync(handle);
  }
  const acquiredAt = Date.now();
  try {
    createExclusive(lockPath);
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !removeStaleLock(lockPath)) { throw error; }
    createExclusive(lockPath);
  }
  // 수명을 넘겨 쥐었거나(절전 등) 그사이 시계가 크게 바뀌었다면 다른 창이 이미 새 잠금을 만들었을 수 있어 지우지 않는다.
  // 단조 시계는 절전 시간을 세지 않는 운영체제가 있어 쓰지 않는다.
  return () => { if (!isFarFrom(Date.now(), acquiredAt)) { removeIfPresent(lockPath); } };
}

/**
 * 남은 잠금은 takeover 파일을 만든 한 프로세스만 지운다. 네트워크 폴더의 시계는 이 컴퓨터와 다를 수 있으므로
 * 수명은 같은 폴더에 방금 만든 takeover 파일의 시각과 비교해 정하고, 이 컴퓨터의 시계는 후보를 거를 때만 쓴다.
 */
function removeStaleLock(lockPath: string): boolean {
  if (!isFarFrom(Date.now(), modifiedAt(lockPath))) { return false; }
  const takeoverPath = `${lockPath}.takeover`;
  try {
    createExclusive(takeoverPath);
  } catch {
    if (isFarFrom(Date.now(), modifiedAt(takeoverPath))) { removeIfPresent(takeoverPath); }
    return false;
  }
  try {
    return isFarFrom(modifiedAt(takeoverPath), modifiedAt(lockPath)) && removeIfPresent(lockPath);
  } finally {
    removeIfPresent(takeoverPath);
  }
}

function createExclusive(filePath: string): void {
  fs.closeSync(fs.openSync(filePath, 'wx'));
}

function modifiedAt(filePath: string): number | undefined {
  try { return fs.statSync(filePath).mtimeMs; } catch { return undefined; }
}

/** 시계가 뒤로 조정되면 남은 잠금이 미래 시각이 되므로 양쪽 차이를 모두 본다. */
function isFarFrom(now: number | undefined, time: number | undefined): boolean {
  return now !== undefined && time !== undefined && Math.abs(now - time) > STALE_LOCK_MS;
}

function removeIfPresent(filePath: string): boolean {
  // 지우지 못한 잠금은 수명이 지나면 정리된다. 이미 끝난 저장을 실패로 바꾸지 않는다.
  try { fs.unlinkSync(filePath); return true; } catch { return false; }
}
