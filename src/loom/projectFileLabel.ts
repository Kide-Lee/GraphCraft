import { basenamePath } from './paths';

export interface ProjectFileLabel {
  /** 顶栏文件名干名（不含 .graft / .json 后缀）；其它扩展名保留完整 basename。 */
  fileName: string;
  /** 顶栏灰色后缀；仅实际以 .graft / .json 结尾时为对应后缀（保留原大小写），否则为空串。 */
  suffix: string;
  /** document.title / 打开提示使用的名称。 */
  titleName: string;
}

const PROJECT_SUFFIXES = ['.graft', '.json'];
const DEFAULT_SUFFIX = '.graft';

/**
 * 已绑定本地工程文件时，标题应展示实际打开的文件名，而不是文件内可能过时的 doc.name。
 * .graft 与 .json 都识别（保留实际大小写）；仅去掉末尾一层
 * （`general.graph.graft` → `general.graph` + `.graft`），只有后缀本身不剥成空干名。
 * 其它扩展名（打开对话框允许「所有文件」）原样显示 basename，不伪造工程后缀。
 * 未绑定时沿用工程内部名称，并使用默认 `.graft` 后缀。
 */
export function resolveProjectFileLabel(
  projectPath: string | null | undefined,
  fallbackName: string,
): ProjectFileLabel {
  const base = projectPath ? basenamePath(projectPath) : '';
  if (base) {
    const lower = base.toLowerCase();
    for (const suffix of PROJECT_SUFFIXES) {
      if (base.length > suffix.length && lower.endsWith(suffix)) {
        const stem = base.slice(0, -suffix.length);
        return { fileName: stem, suffix: base.slice(-suffix.length), titleName: stem };
      }
    }
    return { fileName: base, suffix: '', titleName: base };
  }
  return { fileName: fallbackName, suffix: DEFAULT_SUFFIX, titleName: fallbackName };
}
