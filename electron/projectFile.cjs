'use strict';

/**
 * 主进程的工程文件绑定 / 自动保存 / 外部变更监听。
 *
 * 安全与一致性：
 * - 只允许写入当前通过「打开工程 / 导出 JSON」一次性绑定令牌绑定的路径，或经用户确认
 *   恢复的上次绑定路径；授权列表只用于恢复，不允许任意历史路径静默重绑。
 * - 所有保存 / 绑定读取都获取与 CLI 文件模式相同的 `<file>.graphcraft.lock` 旁路锁，
 *   并在写入前做内容 hash CAS：磁盘内容不是上次观察到的内容时拒绝覆盖并通知外部变更。
 * - 写入使用同目录临时文件 + fsync + rename 原子替换。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_PROJECT_BYTES = 8 * 1024 * 1024;
const WATCH_DEBOUNCE_MS = 120;
const LOCK_TIMEOUT_MS = 3000;
const LOCK_STALE_MS = 30000;
const BIND_TOKEN_TTL_MS = 2 * 60 * 1000;
/** 退出收尾等待已入队操作排空的上限；超时后强制释放本进程持有的锁并继续退出。 */
const SHUTDOWN_WAIT_TIMEOUT_MS = 15000;

function forwardSlashes(value) {
  const normalized = String(value).replace(/\\/g, '/');
  return /^[a-z]:\//i.test(normalized) ? normalized[0].toUpperCase() + normalized.slice(1) : normalized;
}

function pathKey(value) {
  const resolved = path.resolve(String(value));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

const ACCESS_DENIED_CODES = new Set(['EACCES', 'EPERM', 'EROFS']);

/**
 * 目标文件或其所在目录当前是否确实不可写。
 *
 * 必须查询运行时的实际可写性（fs.accessSync(..., W_OK)），不能只看 stat.mode 权限位：
 * - Windows：chmod 只读属性会让目录的 stat.mode 去掉写位（chmod 0555 读回 0444），但目录的只读属性
 *   并不阻止创建 / 重命名子文件；只看 mode 会把这种本来能正常加锁、保存的目录永久误判为只读；
 * - POSIX：root / ACL 等身份同样可能写入没有写位的目录或文件，mode 位不等于实际可写性。
 * 仅当 access 明确以 EACCES/EPERM/EROFS 拒绝时视为只读；目标文件不存在（ENOENT/ENOTDIR，如新导出）
 * 时只看所在目录；目录不存在或其它错误不在此判定，交由后续读取 / 加锁 / 写入流程按原逻辑处理。
 * access 与实际写入之间仍有竞争窗口，acquireFileLock / atomicWrite 的 EACCES/EPERM/EROFS
 * catch 回退分支继续保留。
 */
function isReadOnlyTarget(target) {
  try {
    fs.accessSync(path.dirname(target), fs.constants.W_OK);
  } catch (error) {
    if (error && ACCESS_DENIED_CODES.has(error.code)) return true;
    // 目录不存在（ENOENT/ENOTDIR）或其它错误：不在此判定，交回后续原流程处理。
    return false;
  }
  try {
    fs.accessSync(target, fs.constants.W_OK);
  } catch (error) {
    if (error && ACCESS_DENIED_CODES.has(error.code)) return true;
    // 目标尚不存在（ENOENT/ENOTDIR，例如新导出）或其它错误：不判定只读，继续原流程。
  }
  return false;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 同步短暂退避（仅用于释放旁路锁时对 EPERM/EACCES/EBUSY 的有限重试）。 */
function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    // 环境不支持 Atomics.wait 时立即重试。
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error && error.code === 'EPERM';
  }
}

async function acquireFileLock(target) {
  const lockPath = `${target}.graphcraft.lock`;
  const nonce = crypto.randomBytes(12).toString('hex');
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let heartbeat = null;
  const payload = () => JSON.stringify({ pid: process.pid, createdAt: Date.now(), nonce });
  for (;;) {
    try {
      const handle = await fs.promises.open(lockPath, 'wx', 0o600);
      try {
        await handle.writeFile(payload(), 'utf8');
      } finally {
        await handle.close();
      }
      heartbeat = setInterval(() => {
        try {
          fs.writeFileSync(lockPath, payload(), { mode: 0o600 });
        } catch {
          // 锁已不存在或被清理，续租失败由持有者后续释放 / 过期清理处理。
        }
      }, Math.max(1000, Math.floor(LOCK_STALE_MS / 3)));
      if (typeof heartbeat.unref === 'function') heartbeat.unref();

      // 释放状态机：release() 与 releaseSync() 共用同一同步临界段（校验 nonce + unlink 全程同步）。
      // releaseSync 一旦被调用即置 forced，任何迟到的异步 release 都不再触碰锁文件，避免删掉新持有者的锁。
      let releaseState = 'held'; // 'held' | 'released'
      let forced = false;
      let releasePromise = null;

      const stopHeartbeat = () => {
        if (heartbeat) clearInterval(heartbeat);
        heartbeat = null;
      };

      /**
       * 仅当锁仍归本 nonce 所有时才删除；返回 true 表示本锁已不再占用
       * （已删除 / 文件不存在 / nonce 已属于别人），false 表示锁文件不可解析或删除失败。
       */
      const unlinkOwnedLockSync = () => {
        let raw;
        try {
          raw = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
        } catch (error) {
          if (error && error.code === 'ENOENT') return true;
          console.warn('[graphcraft] 无法校验工程文件旁路锁归属:', error);
          return false;
        }
        if (!raw || raw.nonce !== nonce) return true;
        for (let attempt = 0; attempt < 4; attempt += 1) {
          try {
            fs.unlinkSync(lockPath);
            return true;
          } catch (error) {
            const code = error && error.code;
            if (code === 'ENOENT') return true;
            if (!['EPERM', 'EACCES', 'EBUSY'].includes(code) || attempt === 3) {
              console.warn('[graphcraft] 释放工程文件旁路锁失败:', error);
              return false;
            }
            sleepSync(10 * (attempt + 1));
          }
        }
        return false;
      };

      return {
        lockPath,
        nonce,
        // 异步接口（返回 Promise<boolean>）：内部校验+删除保持同步，幂等且与 releaseSync 互斥。
        release: () => {
          if (releasePromise) return releasePromise;
          if (releaseState === 'released') {
            releasePromise = Promise.resolve(true);
            return releasePromise;
          }
          stopHeartbeat();
          if (forced) {
            releasePromise = Promise.resolve(false);
            return releasePromise;
          }
          const ok = unlinkOwnedLockSync();
          if (ok) releaseState = 'released';
          releasePromise = Promise.resolve(ok);
          return releasePromise;
        },
        // 退出兜底：同步置位 forced、停止心跳，校验 nonce 后删除；返回是否已成功释放。
        releaseSync: () => {
          forced = true;
          stopHeartbeat();
          if (releaseState === 'released') return true;
          const ok = unlinkOwnedLockSync();
          if (ok) releaseState = 'released';
          return ok;
        },
      };
    } catch (error) {
      if (!error || error.code !== 'EEXIST') throw error;
    }
    // 识别并清理过期锁（dead pid / 超过 stale / 损坏超 2s）。
    try {
      const stat = await fs.promises.stat(lockPath);
      let stale = false;
      try {
        const raw = JSON.parse(await fs.promises.readFile(lockPath, 'utf8'));
        if (!raw || typeof raw !== 'object') stale = Date.now() - stat.mtimeMs > 2000;
        else if (!isPidAlive(raw.pid)) stale = true;
        else if (Date.now() - raw.createdAt > LOCK_STALE_MS) stale = true;
        else if (Date.now() - stat.mtimeMs > LOCK_STALE_MS) stale = true;
      } catch {
        stale = Date.now() - stat.mtimeMs > 2000;
      }
      if (stale) {
        await fs.promises.unlink(lockPath).catch(() => undefined);
        continue;
      }
    } catch (error) {
      if (error && error.code === 'ENOENT') continue;
    }
    if (Date.now() >= deadline) {
      const locked = new Error('工程文件正被其他进程编辑，请稍后重试');
      locked.code = 'LOCKED';
      throw locked;
    }
    await sleep(20 + Math.floor(Math.random() * 25));
  }
}

async function renameWithRetry(from, to) {
  let lastError;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      await fs.promises.rename(from, to);
      return;
    } catch (error) {
      lastError = error;
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error && error.code)) throw error;
      await sleep(20 + attempt * 25);
    }
  }
  throw lastError;
}

async function atomicWrite(target, data, options = {}) {
  const dir = path.dirname(target);
  const base = path.basename(target);
  let mode = 0o666;
  try {
    mode = fs.statSync(target).mode & 0o777;
  } catch {
    // 新文件使用默认权限。
  }
  let tmp = '';
  let handle = null;
  try {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      tmp = path.join(dir, `.${base}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
      try {
        handle = await fs.promises.open(tmp, 'wx', mode);
        break;
      } catch (error) {
        if ((error && error.code) !== 'EEXIST' || attempt === 7) throw error;
      }
    }
    if (!handle) throw new Error('无法创建临时文件');
    await handle.writeFile(data);
    await handle.sync();
    await handle.close();
    handle = null;
    if (typeof options.beforeRename === 'function') await options.beforeRename();
    if (options.expectedHash !== undefined) {
      let currentHash = null;
      try {
        currentHash = sha256(await fs.promises.readFile(target));
      } catch (error) {
        if (!error || error.code !== 'ENOENT') throw error;
        currentHash = null;
      }
      if (currentHash !== options.expectedHash) {
        const conflict = new Error('工程文件在写入前被外部修改');
        conflict.code = 'EXTERNAL_CONFLICT';
        throw conflict;
      }
    }
    await renameWithRetry(tmp, target);
    tmp = '';
    try {
      const dirHandle = await fs.promises.open(dir, 'r');
      try { await dirHandle.sync(); } catch { /* Windows 不支持目录 fsync */ } finally { await dirHandle.close(); }
    } catch {
      // 忽略
    }
  } catch (error) {
    if (handle) {
      try { await handle.close(); } catch { /* 忽略 */ }
    }
    if (tmp) {
      try { fs.unlinkSync(tmp); } catch { /* 忽略 */ }
    }
    throw error;
  }
}

function createProjectFileManager(options) {
  const userDataDir = options.userDataDir;
  const emitExternalChange = options.onExternalChange;
  /** 退出收尾等待上限；测试可注入更短的值，生产默认 SHUTDOWN_WAIT_TIMEOUT_MS。 */
  const shutdownWaitMs =
    Number.isFinite(options.shutdownWaitMs) && options.shutdownWaitMs > 0
      ? options.shutdownWaitMs
      : SHUTDOWN_WAIT_TIMEOUT_MS;
  const runtimeDir = path.join(userDataDir, 'runtime');
  const authorizedFile = path.join(runtimeDir, 'authorized-files.json');
  const authorized = new Set();
  const authorizedOrder = [];
  /** @type {string | null} */
  let lastBoundPath = null;

  /** @type {string | null} */
  let boundPath = null;
  /** 最近一次 watcher / 自身写入观察到的磁盘 hash（仅用于外部事件去重）。 */
  let observedHash = null;
  /** 渲染层当前状态所基于的磁盘内容 hash（保存 CAS 的唯一基线，外部未确认前不更新）。 */
  let acceptedHash = null;
  let bindingEpoch = 0;
  const stagedBinds = new Map();
  let stageSeq = 0;
  let watcher = null;
  let watchTimer = null;
  let watchTarget = null;
  let disposed = false;
  let shuttingDown = false;
  /** @type {Promise<any> | null} */
  let shutdownPromise = null;
  let opChain = Promise.resolve();
  /** 已入队但尚未完成的操作数（退出时等待队列排空）。 */
  let queuedOps = 0;
  /** 正在取锁或持锁中的操作令牌（含不在 opChain 内的 stageBind / readPathLocked）；退出时同样等待其结束。 */
  const pendingOps = new Set();
  /** 本进程当前仍持有的旁路锁条目；shutdown 时兜底同步释放。 */
  const activeLocks = new Set();
  /** @type {Set<(value: boolean) => void>} */
  const drainWaiters = new Set();
  const bindTokens = new Map();
  /** launch 启动文件的进程内临时授权：key → { path, count }。不持久化、不占持久授权上限。 */
  const tempAuthorized = new Map();

  function enqueue(operation) {
    queuedOps += 1;
    const next = opChain.then(operation, operation).finally(() => {
      queuedOps -= 1;
      notifyDrainIfIdle();
    });
    opChain = next.catch(() => undefined);
    return next;
  }

  /** 队列与进行中的取锁 / 持锁操作全部结束时唤醒 shutdown 的等待者。 */
  function notifyDrainIfIdle() {
    if (queuedOps > 0 || pendingOps.size > 0) return;
    for (const settle of [...drainWaiters]) settle(true);
  }

  /** 有界等待队列排空且进行中的锁操作结束；超时返回 false。无在途操作时立即完成。 */
  function waitForDrain(timeoutMs) {
    if (queuedOps === 0 && pendingOps.size === 0) return Promise.resolve(true);
    return new Promise((resolve) => {
      let timer = null;
      const settle = (value) => {
        if (!drainWaiters.has(settle)) return;
        drainWaiters.delete(settle);
        if (timer) clearTimeout(timer);
        resolve(value);
      };
      drainWaiters.add(settle);
      timer = setTimeout(() => settle(false), timeoutMs);
    });
  }

  /** 退出中或已退出：不再接受新的写盘 / 绑定 / 取锁操作（已入队的操作仍会执行完）。 */
  function isClosed() {
    return disposed || shuttingDown;
  }

  /**
   * 获取旁路锁并纳入本管理器的生命周期跟踪：
   * - pendingOps：从开始取锁到锁释放结束（含等待锁期间的 shutdown 竞态），退出收尾会等待其结束；
   * - activeLocks：当前仍持有的锁条目，退出收尾最后同步兜底释放。
   * 取得锁时若退出已开始：已入队的操作（allowDuringShutdown，例如排队中的保存）继续完成；
   * 其余（stageBind / readPathLocked 等未入队操作）立即同步释放锁并以 SHUTDOWN 拒绝；
   * shutdown 超时并已 disposed 后，任何操作都不再取得锁。
   */
  async function acquireTrackedLock(target, options = {}) {
    const allowDuringShutdown = options.allowDuringShutdown === true;
    const token = {};
    pendingOps.add(token);
    let lock;
    try {
      lock = await acquireFileLock(target);
    } catch (error) {
      pendingOps.delete(token);
      notifyDrainIfIdle();
      throw error;
    }
    if (disposed || (shuttingDown && !allowDuringShutdown)) {
      const released = lock.releaseSync();
      if (!released) activeLocks.add({ lock }); // 释放失败：交给 shutdown 末尾的兜底扫描重试
      pendingOps.delete(token);
      notifyDrainIfIdle();
      const error = new Error('应用正在退出，已停止锁定工程文件');
      error.code = 'SHUTDOWN';
      throw error;
    }
    const entry = { lock };
    activeLocks.add(entry);
    let releasePromise = null;
    const release = () => {
      if (!releasePromise) {
        releasePromise = (async () => {
          let ok = false;
          try {
            ok = await lock.release();
          } finally {
            // 操作已结束（无论锁是否成功删除）；删除失败时保留 entry 供 shutdown 用 releaseSync 兜底。
            if (ok) activeLocks.delete(entry);
            pendingOps.delete(token);
            notifyDrainIfIdle();
          }
          return ok;
        })();
      }
      return releasePromise;
    };
    return { ...lock, release };
  }

  function ensureRuntimeDir() {
    fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(runtimeDir, 0o700); } catch { /* 忽略 */ }
  }

  function loadAuthorized() {
    try {
      const raw = JSON.parse(fs.readFileSync(authorizedFile, 'utf8'));
      if (raw && Array.isArray(raw.paths)) {
        for (const item of raw.paths) {
          if (typeof item !== 'string' || !path.isAbsolute(item)) continue;
          const resolved = path.resolve(item);
          const key = pathKey(resolved);
          if (!authorized.has(key)) {
            authorized.add(key);
            authorizedOrder.push(resolved);
          }
        }
      }
      if (raw && typeof raw.lastBoundPath === 'string' && path.isAbsolute(raw.lastBoundPath)) {
        lastBoundPath = path.resolve(raw.lastBoundPath);
      }
    } catch {
      // 没有授权列表时从空开始。
    }
  }

  function persistAuthorized() {
    try {
      ensureRuntimeDir();
      const tmp = `${authorizedFile}.${process.pid}.tmp`;
      fs.writeFileSync(
        tmp,
        JSON.stringify({ version: 1, paths: authorizedOrder.slice(-64), lastBoundPath }),
        { mode: 0o600 },
      );
      fs.renameSync(tmp, authorizedFile);
      try { fs.chmodSync(authorizedFile, 0o600); } catch { /* 忽略 */ }
    } catch (error) {
      console.warn('[graphcraft] 无法持久化工程路径授权列表:', error);
    }
  }

  function releaseTempAuthorization(rawPath) {
    if (typeof rawPath !== 'string' || !path.isAbsolute(rawPath)) return false;
    const key = pathKey(rawPath);
    const entry = tempAuthorized.get(key);
    if (!entry) return false;
    entry.count -= 1;
    if (entry.count <= 0) tempAuthorized.delete(key);
    return true;
  }

  /**
   * 授权路径。默认持久写入 authorized-files.json（打开对话框 / 导出 / 用户确认恢复）。
   * `{ persist: false }` 仅作进程内临时授权（启动参数 / 第二实例待打开工程）：
   * 不写授权文件、不占用 64 条持久授权上限；仅 stageBind 可消费，取消或失败时清理，
   * 只有 commitStagedBind 成功后才转成持久授权。
   */
  function authorizePath(rawPath, options = {}) {
    if (typeof rawPath !== 'string' || !rawPath || rawPath.includes('\u0000')) return false;
    if (!path.isAbsolute(rawPath)) return false;
    const resolved = path.resolve(rawPath);
    const key = pathKey(resolved);
    const persist = !options || options.persist !== false;
    if (authorized.has(key)) return true;
    if (!persist) {
      const temp = tempAuthorized.get(key);
      if (temp) temp.count += 1;
      else tempAuthorized.set(key, { path: resolved, count: 1 });
      return true;
    }
    authorized.add(key);
    authorizedOrder.push(resolved);
    tempAuthorized.delete(key);
    if (authorizedOrder.length > 64) {
      const removed = authorizedOrder.splice(0, authorizedOrder.length - 64);
      for (const item of removed) authorized.delete(pathKey(item));
    }
    persistAuthorized();
    return true;
  }

  function issueBindToken(rawPath) {
    if (typeof rawPath !== 'string' || !path.isAbsolute(rawPath)) return null;
    const token = crypto.randomBytes(24).toString('hex');
    bindTokens.set(token, { key: pathKey(rawPath), expiresAt: Date.now() + BIND_TOKEN_TTL_MS });
    for (const [key, entry] of bindTokens) {
      if (entry.expiresAt <= Date.now() || bindTokens.size > 32) bindTokens.delete(key);
    }
    return token;
  }

  function consumeBindToken(token, rawPath) {
    if (typeof token !== 'string' || !token) return false;
    const entry = bindTokens.get(token);
    if (!entry) return false;
    bindTokens.delete(token);
    if (entry.expiresAt <= Date.now()) return false;
    return entry.key === pathKey(rawPath);
  }

  function stopWatcher() {
    if (watchTimer) clearTimeout(watchTimer);
    watchTimer = null;
    if (watcher) {
      try { watcher.close(); } catch { /* 忽略 */ }
    }
    watcher = null;
    watchTarget = null;
  }

  function scheduleCheck(target) {
    if (isClosed() || boundPath !== target) return;
    if (watchTimer) clearTimeout(watchTimer);
    watchTimer = setTimeout(() => {
      watchTimer = null;
      checkExternalChange(target).catch((error) => {
        console.warn('[graphcraft] 检查外部工程文件变化失败:', error);
      });
    }, WATCH_DEBOUNCE_MS);
    if (typeof watchTimer.unref === 'function') watchTimer.unref();
  }

  function startWatcher(target) {
    stopWatcher();
    watchTarget = target;
    const dir = path.dirname(target);
    const base = path.basename(target);
    try {
      watcher = fs.watch(dir, { persistent: false }, (_eventType, filename) => {
        if (isClosed() || boundPath !== target || watchTarget !== target) return;
        if (filename && filename.toString() !== base) return;
        scheduleCheck(target);
      });
      watcher.on('error', (error) => {
        console.warn('[graphcraft] 工程文件监听出错:', error);
      });
    } catch (error) {
      console.warn('[graphcraft] 无法监听工程文件目录:', error);
      watcher = null;
    }
  }

  async function readDiskState(target) {
    try {
      const stat = await fs.promises.stat(target);
      if (!stat.isFile()) return { exists: true, isFile: false, size: stat.size };
      if (stat.size > MAX_PROJECT_BYTES) return { exists: true, isFile: true, tooLarge: true, size: stat.size };
      const buffer = await fs.promises.readFile(target);
      return { exists: true, isFile: true, buffer, text: buffer.toString('utf8'), hash: sha256(buffer), mtimeMs: stat.mtimeMs };
    } catch (error) {
      if (error && error.code === 'ENOENT') return { exists: false, hash: null };
      throw error;
    }
  }

  async function checkExternalChange(target) {
    if (isClosed() || boundPath !== target) return;
    let state;
    try {
      state = await readDiskState(target);
    } catch (error) {
      console.warn('[graphcraft] 读取外部工程文件失败:', error);
      return;
    }
    if (isClosed() || boundPath !== target) return;
    if (!state.exists) return;
    if (!state.isFile) return;
    if (state.tooLarge) {
      if (observedHash !== `oversize:${state.size}`) {
        observedHash = `oversize:${state.size}`;
        emitExternalChange({ path: forwardSlashes(target), error: 'TOO_LARGE', message: '外部工程文件超过 8 MB，已忽略' });
      }
      return;
    }
    // 注意：只更新 observedHash（外部事件去重），不更新 acceptedHash；
    // 渲染层确认（acknowledgeChange）前旧基线的保存必须被 CAS 拒绝，避免覆盖外部新内容。
    if (state.hash === observedHash) return;
    observedHash = state.hash;
    emitExternalChange({
      path: forwardSlashes(target),
      text: state.text,
      hash: state.hash,
      mtimeMs: state.mtimeMs,
    });
  }

  /** 只读操作（打开 / 绑定 / 恢复）尽量走旁路锁；目录 / 目标实际不可写导致无法或不应创建锁文件时允许无锁只读回退。 */
  async function acquireReadLock(target, options = {}) {
    // 实际可写性检查表明只读时不尝试创建锁文件，直接走无锁只读回退（正常可写目录不会被 mode 位误判）。
    if (isReadOnlyTarget(target)) {
      return { release: async () => {}, lockSkipped: true };
    }
    try {
      const lock = await acquireTrackedLock(target, options);
      return { release: () => lock.release(), lockSkipped: false };
    } catch (error) {
      if (error && ['EACCES', 'EPERM', 'EROFS', 'ENOENT'].includes(error.code)) {
        return { release: async () => {}, lockSkipped: true };
      }
      throw error;
    }
  }

  /** 在旁路锁内读取任意路径（打开工程用）；不改变绑定。 */
  async function readPathLocked(rawPath) {
    if (isClosed()) return { ok: false, error: '应用正在退出', code: 'SHUTDOWN' };
    const resolved = path.resolve(rawPath);
    let lock;
    try {
      lock = await acquireReadLock(resolved);
    } catch (error) {
      if (error && error.code === 'SHUTDOWN') return { ok: false, error: error.message, code: 'SHUTDOWN' };
      throw error;
    }
    try {
      const state = await readDiskState(resolved);
      if (!state.exists) return { ok: false, error: '文件不存在' };
      if (!state.isFile) return { ok: false, error: '所选位置不是文件' };
      if (state.tooLarge) return { ok: false, error: '文件超过 8 MB，无法打开' };
      return {
        ok: true,
        path: resolved,
        text: state.text,
        hash: state.hash,
        mtimeMs: state.mtimeMs,
        lockSkipped: lock.lockSkipped,
      };
    } finally {
      await lock.release();
    }
  }

  /** 两阶段绑定第一步：校验令牌 / 授权并在锁内读取候选内容，不改变当前绑定（供打开工程时先解析校验）。 */
  async function stageBind(rawPath, token) {
    if (isClosed()) return { ok: false, error: '应用正在退出，已停止打开工程文件', code: 'SHUTDOWN' };
    if (typeof rawPath !== 'string' || !path.isAbsolute(rawPath)) {
      return { ok: false, error: '工程路径无效', code: 'INVALID_PATH' };
    }
    const resolved = path.resolve(rawPath);
    const key = pathKey(resolved);
    if (!consumeBindToken(token, resolved)) {
      return { ok: false, error: '绑定令牌无效或已过期，请重新打开 / 导出工程', code: 'BIND_TOKEN' };
    }
    if (!authorized.has(key) && !tempAuthorized.has(key)) {
      return { ok: false, error: '该路径未通过打开 / 导出授权，禁止绑定', code: 'UNAUTHORIZED_PATH' };
    }
    // 仅由 launch 临时授权（尚未持久授权）：本 stage 失败时归还此次临时授权；
    // 暂存成功后由 stage 持有，留待 commit 转持久或 cancel 清理。
    const tempOnly = !authorized.has(key) && tempAuthorized.has(key);
    const dropTempOnFailure = () => {
      if (tempOnly) releaseTempAuthorization(resolved);
    };
    try {
      const parentStat = fs.statSync(path.dirname(resolved));
      if (!parentStat.isDirectory()) {
        dropTempOnFailure();
        return { ok: false, error: '工程所在目录不存在' };
      }
    } catch {
      dropTempOnFailure();
      return { ok: false, error: '工程所在目录不存在' };
    }
    try {
      const lock = await acquireReadLock(resolved);
      try {
        const state = await readDiskState(resolved);
        if (!state.exists) {
          dropTempOnFailure();
          return { ok: false, error: '工程文件不存在', code: 'NOT_FOUND' };
        }
        if (!state.isFile) {
          dropTempOnFailure();
          return { ok: false, error: '工程路径不是文件', code: 'NOT_FOUND' };
        }
        if (state.tooLarge) {
          dropTempOnFailure();
          return { ok: false, error: '工程文件超过 8 MB', code: 'TOO_LARGE' };
        }
        stageSeq += 1;
        const stageId = `stage_${stageSeq}_${crypto.randomBytes(6).toString('hex')}`;
        stagedBinds.set(stageId, {
          path: resolved,
          hash: state.hash,
          text: state.text,
          createdAt: Date.now(),
          tempAuth: tempOnly,
        });
        if (stagedBinds.size > 16) {
          const oldest = stagedBinds.keys().next().value;
          if (oldest) {
            const evicted = stagedBinds.get(oldest);
            stagedBinds.delete(oldest);
            if (evicted?.tempAuth) releaseTempAuthorization(evicted.path);
          }
        }
        return {
          ok: true,
          stageId,
          path: forwardSlashes(resolved),
          hash: state.hash,
          text: state.text,
          lockSkipped: lock.lockSkipped,
        };
      } finally {
        await lock.release();
      }
    } catch (error) {
      dropTempOnFailure();
      return { ok: false, error: error instanceof Error ? error.message : String(error), code: error && error.code };
    }
  }

  /** 两阶段绑定第二步：确认磁盘内容仍是暂存内容后提交绑定（外部修改导致 STAGE_STALE，旧绑定保持不变）。 */
  async function commitStagedBind(stageId) {
    if (isClosed()) return { ok: false, error: '应用正在退出，已停止绑定工程文件', code: 'SHUTDOWN' };
    const staged = stagedBinds.get(stageId);
    if (!staged) return { ok: false, error: '绑定会话不存在或已失效', code: 'STAGE_INVALID' };
    return enqueue(async () => {
      const current = stagedBinds.get(stageId);
      if (!current) return { ok: false, error: '绑定会话不存在或已失效', code: 'STAGE_INVALID' };
      let released = false;
      let lock;
      const dropStaged = () => {
        stagedBinds.delete(stageId);
        if (current.tempAuth) releaseTempAuthorization(current.path);
      };
      try {
        lock = await acquireReadLock(current.path, { allowDuringShutdown: true });
        const state = await readDiskState(current.path);
        if (!state.exists || !state.isFile) {
          dropStaged();
          return { ok: false, error: '工程文件不可读', code: 'NOT_FOUND' };
        }
        if (state.tooLarge) {
          dropStaged();
          return { ok: false, error: '工程文件超过 8 MB', code: 'TOO_LARGE' };
        }
        if (state.hash !== current.hash) {
          dropStaged();
          return { ok: false, error: '工程文件在打开过程中被修改，请重新打开', code: 'STAGE_STALE' };
        }
        stagedBinds.delete(stageId);
        stopWatcher();
        boundPath = current.path;
        acceptedHash = current.hash;
        observedHash = current.hash;
        bindingEpoch += 1;
        lastBoundPath = current.path;
        if (current.tempAuth) {
          // launch 临时授权只有真正提交绑定成功后才转为持久授权。
          authorizePath(current.path);
        }
        persistAuthorized();
        startWatcher(current.path);
        return {
          ok: true,
          path: forwardSlashes(current.path),
          epoch: bindingEpoch,
          hash: current.hash,
          text: state.text,
        };
      } catch (error) {
        if (error && error.code === 'SHUTDOWN') return { ok: false, error: error.message, code: 'SHUTDOWN' };
        throw error;
      } finally {
        if (lock) await lock.release();
        void released;
      }
    });
  }

  function cancelStagedBind(stageId) {
    const staged = stagedBinds.get(stageId);
    stagedBinds.delete(stageId);
    // 仅清理从未成功绑定、且仍是 launch 临时授权的路径；持久授权 / 当前与上次绑定路径不受影响。
    if (staged && staged.tempAuth) releaseTempAuthorization(staged.path);
    return { ok: true };
  }

  /** 渲染层确认已处理（应用或明确忽略）某个外部 hash；确认前旧基线的保存会被 CAS 拒绝。 */
  async function acknowledgeChange(rawHash) {
    if (typeof rawHash !== 'string' || !/^[0-9a-f]{64}$/.test(rawHash)) {
      return { ok: false, error: 'INVALID_HASH' };
    }
    const target = boundPath;
    if (!target) return { ok: false, error: 'NOT_BOUND' };
    try {
      const state = await readDiskState(target);
      if (!state.exists || !state.isFile) return { ok: false, error: 'NOT_FOUND' };
      if (state.hash !== rawHash) {
        // 磁盘又变了：不确认旧 hash，等待下一次外部通知。
        return { ok: false, error: 'STALE_HASH', currentHash: state.hash };
      }
      acceptedHash = rawHash;
      observedHash = rawHash;
      return { ok: true, hash: rawHash };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /** 绑定必须携带打开 / 导出操作签发的一次性令牌；在锁内读取最新内容作为基线。 */
  async function bind(rawPath, token) {
    if (isClosed()) return { ok: false, error: '应用正在退出，已停止绑定工程文件', code: 'SHUTDOWN' };
    if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\u0000') || rawPath.length > 4096) {
      return { ok: false, error: '工程路径无效', code: 'INVALID_PATH' };
    }
    if (!path.isAbsolute(rawPath)) return { ok: false, error: '工程路径必须是绝对路径', code: 'INVALID_PATH' };
    const resolved = path.resolve(rawPath);
    if (!consumeBindToken(token, resolved)) {
      return { ok: false, error: '绑定令牌无效或已过期，请重新打开 / 导出工程', code: 'BIND_TOKEN' };
    }
    return enqueue(async () => {
      if (!authorized.has(pathKey(resolved))) {
        return { ok: false, error: '该路径未通过打开 / 导出授权，禁止绑定', code: 'UNAUTHORIZED_PATH' };
      }
      try {
        const parentStat = fs.statSync(path.dirname(resolved));
        if (!parentStat.isDirectory()) return { ok: false, error: '工程所在目录不存在' };
      } catch {
        return { ok: false, error: '工程所在目录不存在' };
      }
      let lock;
      try {
        lock = await acquireReadLock(resolved, { allowDuringShutdown: true });
      } catch (error) {
        if (error && error.code === 'SHUTDOWN') return { ok: false, error: error.message, code: 'SHUTDOWN' };
        throw error;
      }
      try {
        const state = await readDiskState(resolved);
        if (state.exists && !state.isFile) return { ok: false, error: '工程路径不是文件' };
        if (state.tooLarge) return { ok: false, error: '工程文件超过 8 MB' };
        stopWatcher();
        boundPath = resolved;
        acceptedHash = state.hash;
        observedHash = state.hash;
        bindingEpoch += 1;
        lastBoundPath = resolved;
        persistAuthorized();
        startWatcher(resolved);
        return {
          ok: true,
          path: forwardSlashes(resolved),
          epoch: bindingEpoch,
          hash: state.hash,
          text: state.exists ? state.text : null,
          mtimeMs: state.mtimeMs ?? null,
          lockSkipped: lock.lockSkipped,
        };
      } finally {
        await lock.release();
      }
    });
  }

  /** 用户明确确认后，允许把该路径作为本次启动恢复目标（升级迁移用）。 */
  function allowRestore(rawPath) {
    if (typeof rawPath !== 'string' || !path.isAbsolute(rawPath)) return false;
    const resolved = path.resolve(rawPath);
    authorizePath(resolved);
    lastBoundPath = resolved;
    persistAuthorized();
    return true;
  }

  /** 启动恢复：只允许上次绑定且仍在授权列表的路径（或用户确认后 allowRestore 的路径）。 */
  async function restore(rawPath) {
    if (isClosed()) return { ok: false, error: '应用正在退出，已停止恢复工程文件', code: 'SHUTDOWN' };
    if (typeof rawPath !== 'string' || !path.isAbsolute(rawPath)) return { ok: false, error: '工程路径无效', code: 'INVALID_PATH' };
    const resolved = path.resolve(rawPath);
    return enqueue(async () => {
      if (!authorized.has(pathKey(resolved))) {
        return { ok: false, error: '该路径尚未授权恢复', code: 'UNAUTHORIZED_PATH' };
      }
      if (!lastBoundPath || pathKey(lastBoundPath) !== pathKey(resolved)) {
        return { ok: false, error: '只能恢复上次绑定的工程文件', code: 'NOT_LAST_BOUND' };
      }
      try {
        const parentStat = fs.statSync(path.dirname(resolved));
        if (!parentStat.isDirectory()) return { ok: false, error: '工程所在目录不存在' };
      } catch {
        return { ok: false, error: '工程所在目录不存在' };
      }
      let lock;
      try {
        lock = await acquireReadLock(resolved, { allowDuringShutdown: true });
      } catch (error) {
        if (error && error.code === 'SHUTDOWN') return { ok: false, error: error.message, code: 'SHUTDOWN' };
        throw error;
      }
      try {
        const state = await readDiskState(resolved);
        if (!state.exists) return { ok: false, error: '工程文件不可读', code: 'NOT_FOUND' };
        if (!state.isFile) return { ok: false, error: '工程路径不是文件' };
        if (state.tooLarge) return { ok: false, error: '工程文件超过 8 MB' };
        stopWatcher();
        boundPath = resolved;
        acceptedHash = state.hash;
        observedHash = state.hash;
        bindingEpoch += 1;
        startWatcher(resolved);
        return { ok: true, path: forwardSlashes(resolved), epoch: bindingEpoch, hash: state.hash, text: state.text, mtimeMs: state.mtimeMs, lockSkipped: lock.lockSkipped };
      } finally {
        await lock.release();
      }
    });
  }

  function unbind(keepLastBound = false) {
    if (isClosed()) return Promise.resolve({ ok: false, error: '应用正在退出', code: 'SHUTDOWN' });
    return enqueue(async () => {
      stopWatcher();
      boundPath = null;
      acceptedHash = null;
      observedHash = null;
      bindingEpoch += 1;
      if (!keepLastBound) {
        lastBoundPath = null;
        persistAuthorized();
      }
      return { ok: true, epoch: bindingEpoch };
    });
  }

  async function save(rawData, expectedProjectPath) {
    if (isClosed()) return { ok: false, error: 'SHUTDOWN', message: '应用正在退出，已停止写入工程文件' };
    if (!(rawData instanceof Uint8Array)) return { ok: false, error: 'INVALID_DATA' };
    if (rawData.byteLength === 0) return { ok: false, error: 'EMPTY' };
    if (rawData.byteLength > MAX_PROJECT_BYTES) return { ok: false, error: 'TOO_LARGE' };
    if (typeof expectedProjectPath === 'string' && expectedProjectPath) {
      if (!boundPath || pathKey(expectedProjectPath) !== pathKey(boundPath)) {
        return { ok: false, error: 'PROJECT_MISMATCH' };
      }
    }
    const buffer = Buffer.from(rawData.buffer, rawData.byteOffset, rawData.byteLength);
    return enqueue(async () => {
      const target = boundPath;
      if (!target) return { ok: false, error: 'NOT_BOUND' };
      // 实际不可写的目录 / 目标文件：不创建锁或临时文件，直接返回 READ_ONLY（不改动工程文件）。
      if (isReadOnlyTarget(target)) {
        return { ok: false, error: 'READ_ONLY', message: '工程所在目录只读或不可写，无法保存' };
      }
      const expectedHash = acceptedHash;
      let lock;
      try {
        lock = await acquireTrackedLock(target, { allowDuringShutdown: true });
      } catch (error) {
        if (error && error.code === 'SHUTDOWN') {
          return { ok: false, error: 'SHUTDOWN', message: error.message };
        }
        if (error && error.code === 'LOCKED') return { ok: false, error: 'LOCKED', message: error.message };
        if (error && ['EACCES', 'EPERM', 'EROFS', 'ENOENT'].includes(error.code)) {
          return { ok: false, error: 'READ_ONLY', message: '工程所在目录只读或不可写，无法保存' };
        }
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
      try {
        let disk;
        try {
          disk = await readDiskState(target);
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
        if (disk.exists && !disk.isFile) return { ok: false, error: 'TARGET_NOT_FILE' };
        if (disk.tooLarge) return { ok: false, error: 'TARGET_TOO_LARGE' };
        const diskHash = disk.exists ? disk.hash : null;
        // 只与渲染层已确认的 acceptedHash 做 CAS；watcher 先观察到的外部内容未确认前不得被旧基线覆盖。
        if (diskHash !== expectedHash) {
          setImmediate(() => { void checkExternalChange(target); });
          return { ok: false, error: 'EXTERNAL_CONFLICT', conflict: true, diskHash, acceptedHash: expectedHash };
        }
        const hash = sha256(buffer);
        try {
          await atomicWrite(target, buffer, {
            expectedHash,
            beforeRename: typeof options.beforeRename === 'function'
              ? () => options.beforeRename({ target, expectedHash })
              : undefined,
          });
        } catch (error) {
          if (error && error.code === 'EXTERNAL_CONFLICT') {
            setImmediate(() => { void checkExternalChange(target); });
            return { ok: false, error: 'EXTERNAL_CONFLICT', conflict: true, diskHash: null, acceptedHash: expectedHash };
          }
          if (error && ['EACCES', 'EPERM', 'EROFS'].includes(error.code)) {
            return { ok: false, error: 'READ_ONLY', message: '工程所在目录只读或不可写，无法保存' };
          }
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
        if (boundPath === target) {
          acceptedHash = hash;
          observedHash = hash;
        }
        return { ok: true, path: forwardSlashes(target), hash, epoch: bindingEpoch };
      } finally {
        await lock.release();
      }
    });
  }

  async function read() {
    const target = boundPath;
    if (!target) return null;
    try {
      const state = await readDiskState(target);
      if (!state.exists) return null;
      if (!state.isFile) return { path: forwardSlashes(target), error: '不是文件' };
      if (state.tooLarge) return { path: forwardSlashes(target), error: 'TOO_LARGE' };
      return { path: forwardSlashes(target), text: state.text, hash: state.hash, mtimeMs: state.mtimeMs, epoch: bindingEpoch };
    } catch {
      return { path: forwardSlashes(target), error: '无法读取工程文件' };
    }
  }

  function getBoundPath() {
    return boundPath;
  }
  function getEpoch() {
    return bindingEpoch;
  }
  function isAuthorized(rawPath) {
    return typeof rawPath === 'string' && path.isAbsolute(rawPath) && authorized.has(pathKey(rawPath));
  }
  function getLastBoundPath() {
    return lastBoundPath;
  }

  /**
   * 异步收尾（退出前调用）：立即停止接受新的文件操作，有界等待已入队的保存 / 绑定操作以及
   * 所有进行中的取锁 / 持锁操作结束（各自释放旁路锁），停止 watcher，最后同步兜底释放仍归
   * 本进程持有的锁并重置状态。
   * boundPath 在队列排空前保持不动，避免在途保存行为异常；lastBoundPath 保留供下次启动恢复。
   */
  function shutdown() {
    if (shutdownPromise) return shutdownPromise;
    shuttingDown = true;
    stopWatcher();
    shutdownPromise = (async () => {
      const drained = await waitForDrain(shutdownWaitMs);
      stopWatcher();
      // 队列与进行中的取锁操作结束后正常应无剩余锁；对仍归本进程持有的锁做同步兜底（校验 nonce 后 unlink，并清心跳）。
      for (const entry of [...activeLocks]) {
        let released = false;
        try {
          released = entry.lock.releaseSync();
        } catch (error) {
          console.warn('[graphcraft] 退出时释放工程文件锁失败:', error);
        }
        if (released) {
          activeLocks.delete(entry);
        } else {
          console.warn('[graphcraft] 退出时仍未能释放工程文件旁路锁:', entry.lock.lockPath);
        }
      }
      disposed = true;
      boundPath = null;
      acceptedHash = null;
      observedHash = null;
      stagedBinds.clear();
      bindingEpoch += 1;
      if (!drained) {
        console.warn(`[graphcraft] 退出收尾等待工程文件操作超时（${shutdownWaitMs}ms），已强制释放本进程持有的旁路锁`);
        const error = new Error('退出收尾等待工程文件操作超时');
        error.code = 'SHUTDOWN_TIMEOUT';
        error.locksRemaining = activeLocks.size;
        throw error;
      }
      if (activeLocks.size > 0) {
        console.warn(`[graphcraft] 退出收尾仍有 ${activeLocks.size} 个工程文件旁路锁未能释放`);
      }
      return { ok: activeLocks.size === 0, epoch: bindingEpoch, locksRemaining: activeLocks.size };
    })();
    return shutdownPromise;
  }

  /** 兼容旧调用方：等价于 shutdown()，失败只记录日志不抛出。 */
  function dispose() {
    return shutdown().catch((error) => {
      console.error('[graphcraft] 清理工程文件服务失败:', error);
    });
  }

  loadAuthorized();

  return {
    authorizePath,
    isAuthorized,
    issueBindToken,
    allowRestore,
    stageBind,
    commitStagedBind,
    cancelStagedBind,
    acknowledgeChange,
    bind,
    restore,
    unbind,
    save,
    read,
    readPathLocked,
    getBoundPath,
    getEpoch,
    getLastBoundPath,
    dispose,
    shutdown,
    get boundPath() { return boundPath; },
  };
}

module.exports = { createProjectFileManager, forwardSlashes, MAX_PROJECT_BYTES, pathKey };
