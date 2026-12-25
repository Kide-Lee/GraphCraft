import { basenamePath } from './paths';

export interface ProjectFileLabel {
  /** 顶栏文件名干名（不含 .json 后缀）；非 .json 文件保留完整 basename。 */
  fileName: string;
  /** 顶栏灰色后缀；仅实际以 .json 结尾时为 `.json`（保留原大小写），否则为空串。 */
  suffix: string;
  /** document.title / 打开提示使用的名称。 */
  titleName: string;
}

const JSON_SUFFIX = '.json';

/**
 * 已绑定本地工程文件时，标题应展示实际打开的文件名，而不是文件内可能过时的 doc.name。
 * 仅去掉末尾一层 `.json`（`general.graph.json` → `general.graph` + `.json`）；
 * 非 `.json` 文件（打开对话框允许「所有文件」）原样显示 basename，不伪造 `.json` 后缀。
 * 未绑定时沿用工程内部名称。
 */
export function resolveProjectFileLabel(
  projectPath: string | null | undefined,
  fallbackName: string,
): ProjectFileLabel {
  const base = projectPath ? basenamePath(projectPath) : '';
  if (base) {
    if (base.length > JSON_SUFFIX.length && base.toLowerCase().endsWith(JSON_SUFFIX)) {
      const stem = base.slice(0, -JSON_SUFFIX.length);
      return { fileName: stem, suffix: base.slice(-JSON_SUFFIX.length), titleName: stem };
    }
    return { fileName: base, suffix: '', titleName: base };
  }
  return { fileName: fallbackName, suffix: JSON_SUFFIX, titleName: fallbackName };
}
