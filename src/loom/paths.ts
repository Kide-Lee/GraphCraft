/**
 * 路径工具（core-data）。
 *
 * 文件地址字段在所有平台上一律以正斜杠保存；这里实现一套零依赖的
 * POSIX / Windows 盘符路径运算，不引入 Node 的 `path` 模块，因此浏览器
 * 渲染进程、Electron 主进程与测试脚本都能直接使用。
 *
 * 约定：
 * - 输入输出都会先转成正斜杠；
 * - 允许 Windows 盘符（`C:/a/b`，也接受 `c:/`，比较时盘符不区分大小写）与
 *   UNC 根（`//server/share/...`）；
 * - 相对路径不会补 `.`，空字符串表示「没有值 / 当前目录」。
 */

/** 把反斜杠统一换成正斜杠（Windows 路径来自主进程或用户手填）。 */
export function toForwardSlashes(p: string): string {
  return String(p ?? '').replace(/\\/g, '/');
}

/** 是否绝对路径：POSIX `/`、UNC `//`、Windows 盘符 `C:/`。 */
export function isAbsolutePath(p: string): boolean {
  const value = toForwardSlashes(p);
  return value.startsWith('/') || /^[A-Za-z]:\//.test(value);
}

interface SplitPath {
  /** 根前缀：`''`、`'/'`、`'C:/'`、`'//server/share/'`。 */
  root: string;
  /** 根之后、已丢弃空段的原始段（未解析 `.` / `..`）。 */
  segments: string[];
}

function splitPath(p: string): SplitPath {
  const value = toForwardSlashes(p);
  if (!value) return { root: '', segments: [] };

  const drive = /^([A-Za-z]):(?:\/|$)/.exec(value);
  if (drive) {
    return {
      root: `${drive[1]}:/`,
      segments: value.slice(drive[0].length).split('/').filter((part) => part.length > 0),
    };
  }

  if (value.startsWith('//')) {
    const parts = value.slice(2).split('/').filter((part) => part.length > 0);
    if (parts.length >= 2) {
      return { root: `//${parts[0]}/${parts[1]}/`, segments: parts.slice(2) };
    }
    return { root: `//${parts.join('/')}`, segments: [] };
  }

  if (value.startsWith('/')) {
    return { root: '/', segments: value.slice(1).split('/').filter((part) => part.length > 0) };
  }

  return { root: '', segments: value.split('/').filter((part) => part.length > 0) };
}

function joinRootAndSegments(root: string, segments: string[]): string {
  if (!segments.length) return root || '';
  return `${root}${segments.join('/')}`;
}

/**
 * 词法规范化路径：统一正斜杠、去掉 `.`、折叠 `..`（根之外无法再往上的
 * `..` 在绝对路径中丢弃，在相对路径中保留）。
 */
export function normalizePath(p: string): string {
  const value = toForwardSlashes(p);
  if (!value) return '';

  const { root, segments } = splitPath(value);
  const out: string[] = [];
  for (const segment of segments) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (out.length > 0 && out[out.length - 1] !== '..') out.pop();
      else if (!root) out.push('..');
      continue;
    }
    out.push(segment);
  }
  return joinRootAndSegments(root, out);
}

/** 拼接路径：`rel` 是绝对路径时直接返回它；结果总是规范化后的正斜杠路径。 */
export function joinPath(base: string, rel: string): string {
  const b = toForwardSlashes(base);
  const r = toForwardSlashes(rel);
  if (!r) return normalizePath(b);
  if (isAbsolutePath(r)) return normalizePath(r);
  if (!b) return normalizePath(r);
  return normalizePath(`${b.replace(/\/+$/, '')}/${r}`);
}

function rootKey(root: string): string {
  return root.replace(/\/+$/, '').toLowerCase();
}

/** 计算从 `baseDir` 到 `targetAbs` 的相对路径（使用 `/`）。跨盘符时返回绝对路径。 */
export function relativePath(targetAbs: string, baseDir: string): string {
  const target = normalizePath(targetAbs);
  if (!target) return '';
  const base = normalizePath(baseDir);
  if (!base) return target;

  const targetSplit = splitPath(target);
  const baseSplit = splitPath(base);
  const targetRoot = rootKey(targetSplit.root);
  const baseRoot = rootKey(baseSplit.root);
  const targetAbsolute = isAbsolutePath(target);
  const baseAbsolute = isAbsolutePath(base);
  if (targetAbsolute !== baseAbsolute || targetRoot !== baseRoot) return target;

  const tSegments = targetSplit.root
    ? targetSplit.segments
    : normalizePath(target).split('/').filter(Boolean);
  const bSegments = baseSplit.root
    ? baseSplit.segments
    : normalizePath(base).split('/').filter(Boolean);

  let common = 0;
  while (common < tSegments.length && common < bSegments.length && tSegments[common] === bSegments[common]) {
    common += 1;
  }

  const parts: string[] = [];
  for (let index = common; index < bSegments.length; index += 1) parts.push('..');
  for (let index = common; index < tSegments.length; index += 1) parts.push(tSegments[index]);
  return parts.join('/');
}

/** 父目录；根目录返回自身，单个相对段返回空字符串。 */
export function dirnamePath(p: string): string {
  const value = normalizePath(p);
  if (!value) return '';
  const { root, segments } = splitPath(value);
  if (!segments.length) return root;
  return joinRootAndSegments(root, segments.slice(0, -1));
}

/** 文件名（最后一段）；根目录返回空字符串。 */
export function basenamePath(p: string): string {
  const value = normalizePath(p);
  if (!value) return '';
  const { segments } = splitPath(value);
  return segments.length ? segments[segments.length - 1] : '';
}

/**
 * 把文件字段值绝对化：绝对路径原样规范化；相对路径相对于 `root`；
 * 空值返回空字符串（表示未选择文件）。
 */
export function resolveFileValue(value: string, root: string): string {
  const v = toForwardSlashes(value);
  if (!v) return '';
  if (isAbsolutePath(v)) return normalizePath(v);
  const r = toForwardSlashes(root);
  if (!r) return normalizePath(v);
  return joinPath(r, v);
}

function normalizeExtension(entry: string): string {
  const value = String(entry ?? '').trim().toLowerCase();
  if (!value) return '';
  if (value === '*' || value === '.*') return '*';
  return value.startsWith('.') ? value : `.${value}`;
}

/** 文件扩展名是否在允许列表里；允许列表为空表示不限类型。 */
export function extensionAllowed(path: string, allowed: string[]): boolean {
  const list = Array.isArray(allowed) ? allowed.map(normalizeExtension).filter(Boolean) : [];
  if (!list.length) return true;
  if (list.includes('*')) return true;

  const base = basenamePath(path).toLowerCase();
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return false;
  const extension = base.slice(dot);
  return list.includes(extension);
}
