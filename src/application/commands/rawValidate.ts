/**
 * 面向原始工程 JSON 的严格校验（project.validate 使用）。
 *
 * parseProject / reconcileDoc 的职责是容错读取旧文件；但 validate 不能把
 * 损坏内容静默修复后宣称 valid。这里检查原始 JSON 的顶层结构、editor 元数据
 * （sheets / order / localization / ui）、schema 字段配置（复用 validateEnumTypeMeta）、
 * 元素对象与字段值，并与模型规范化结果比对，发现会被容错修复的差异即报错。
 */
import {
  normalizeElementLabels,
  normalizeLocalization,
  validateElementName,
  validateEnumTypeMeta,
} from '../../loom/schema';
import { parseProjectText } from '../../loom/serialize';
import { LoomError, type EnumTypeMeta, type FieldDef, type LoomDoc } from '../../loom/types';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function finiteNumber(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value);
}

const LANGUAGE_CODE_PATTERN = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

/** 键顺序无关的 JSON 值深比较（数组保持顺序，对象按 key 排序）。 */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonical(item)).join(',')}]`;
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function validateEditorShape(editor: Record<string, unknown>, problems: string[]): void {
  if (!Array.isArray(editor.sheets)) {
    problems.push('editor.sheets 必须是数组');
  } else {
    editor.sheets.forEach((sheet, index) => {
      if (!isPlainObject(sheet)) {
        problems.push(`editor.sheets 第 ${index + 1} 项必须是对象`);
        return;
      }
      if (sheet.id !== undefined && typeof sheet.id !== 'string') {
        problems.push(`editor.sheets 第 ${index + 1} 项 id 必须是字符串`);
      }
      if (sheet.name !== undefined && typeof sheet.name !== 'string') {
        problems.push(`editor.sheets 第 ${index + 1} 项 name 必须是字符串`);
      }
      if (sheet.hiddenTypes !== undefined && !isStringArray(sheet.hiddenTypes)) {
        problems.push(`editor.sheets 第 ${index + 1} 项 hiddenTypes 必须是字符串数组`);
      }
      if (sheet.visible !== undefined) {
        if (!isPlainObject(sheet.visible)) {
          problems.push(`editor.sheets 第 ${index + 1} 项 visible 必须是对象`);
        } else {
          for (const [typeName, names] of Object.entries(sheet.visible)) {
            if (!isStringArray(names)) {
              problems.push(`editor.sheets 第 ${index + 1} 项 visible「${typeName}」必须是字符串数组`);
            }
          }
        }
      }
      if (sheet.positions !== undefined) {
        if (!isPlainObject(sheet.positions)) {
          problems.push(`editor.sheets 第 ${index + 1} 项 positions 必须是对象`);
        } else {
          for (const [typeName, map] of Object.entries(sheet.positions)) {
            if (!isPlainObject(map)) {
              problems.push(`editor.sheets 第 ${index + 1} 项 positions「${typeName}」必须是对象`);
              continue;
            }
            for (const [name, point] of Object.entries(map)) {
              if (!isPlainObject(point) || !finiteNumber(point.x) || !finiteNumber(point.y)) {
                problems.push(`editor.sheets 第 ${index + 1} 项位置「${typeName}/${name}」必须是含有限 x/y 的对象`);
              }
            }
          }
        }
      }
      if (sheet.tables !== undefined) {
        if (!Array.isArray(sheet.tables)) {
          problems.push(`editor.sheets 第 ${index + 1} 项 tables 必须是数组`);
        } else {
          sheet.tables.forEach((table, tableIndex) => {
            const label = `editor.sheets 第 ${index + 1} 项 tables 第 ${tableIndex + 1} 项`;
            if (!isPlainObject(table)) {
              problems.push(`${label}必须是对象`);
              return;
            }
            if (typeof table.id !== 'string') problems.push(`${label}缺少字符串 id`);
            if (typeof table.enumType !== 'string') problems.push(`${label}缺少字符串 enumType`);
            for (const key of ['columnOrder', 'hiddenColumns', 'rowOrder', 'hiddenRows']) {
              if (table[key] !== undefined && !isStringArray(table[key])) {
                problems.push(`${label}的 ${key} 必须是字符串数组`);
              }
            }
            if (table.x !== undefined && !finiteNumber(table.x)) problems.push(`${label}的 x 必须是数字`);
            if (table.y !== undefined && !finiteNumber(table.y)) problems.push(`${label}的 y 必须是数字`);
          });
        }
      }
    });
  }
  if (editor.order !== undefined) {
    if (!isPlainObject(editor.order)) {
      problems.push('editor.order 必须是对象');
    } else {
      if (editor.order.types !== undefined && !isStringArray(editor.order.types)) {
        problems.push('editor.order.types 必须是字符串数组');
      }
      if (editor.order.elements !== undefined) {
        if (!Array.isArray(editor.order.elements)) {
          problems.push('editor.order.elements 必须是数组');
        } else {
          editor.order.elements.forEach((entry, index) => {
            if (!isPlainObject(entry) || typeof entry.type !== 'string' || !isStringArray(entry.names)) {
              problems.push(`editor.order.elements 第 ${index + 1} 项必须包含字符串 type 与字符串数组 names`);
            }
          });
        }
      }
    }
  }
  if (editor.localization !== undefined) {
    if (!isPlainObject(editor.localization)) {
      problems.push('editor.localization 必须是对象');
    } else {
      if (!isStringArray(editor.localization.languages) || editor.localization.languages.length === 0) {
        problems.push('editor.localization.languages 必须是非空字符串数组');
      }
      if (typeof editor.localization.displayLanguage !== 'string') {
        problems.push('editor.localization.displayLanguage 必须是字符串');
      }
      if (Object.prototype.hasOwnProperty.call(editor.localization, 'sourceLanguage')) {
        const rawSource = editor.localization.sourceLanguage;
        if (typeof rawSource !== 'string') {
          problems.push('editor.localization.sourceLanguage 必须是字符串');
        } else if (!LANGUAGE_CODE_PATTERN.test(rawSource)) {
          problems.push(`editor.localization.sourceLanguage「${rawSource}」不是有效的语言代码`);
        } else if (!Array.isArray(editor.localization.languages) || !editor.localization.languages.includes(rawSource)) {
          problems.push(`editor.localization.sourceLanguage「${rawSource}」必须存在于 languages 中`);
        }
      }
    }
  }
  if (editor.ui !== undefined) {
    if (!isPlainObject(editor.ui)) {
      problems.push('editor.ui 必须是对象');
    } else {
      for (const key of ['sidebarOpen', 'railOpen']) {
        if (editor.ui[key] !== undefined && typeof editor.ui[key] !== 'boolean') {
          problems.push(`editor.ui.${key} 必须是布尔值`);
        }
      }
      if (editor.ui.activeType !== undefined && editor.ui.activeType !== null && typeof editor.ui.activeType !== 'string') {
        problems.push('editor.ui.activeType 必须是字符串或 null');
      }
    }
  }
}

/**
 * 校验 schema 类型上的 elementLabels（元素名称译文）原始结构：
 * 仅现存元素键、仅启用且≠主语言的语言、文本 trim 非空 / ≤60 / 无控制字符。
 * 最后与模型规范化结果对比，把 parse 会静默修复的输入也报出来。
 */
function validateRawElementLabels(
  typeName: string,
  rawLabels: unknown,
  elementKeys: readonly string[],
  languages: readonly string[],
  sourceLanguage: string,
  problems: string[],
): void {
  if (rawLabels === undefined) return;
  const before = problems.length;
  const label = `类型「${typeName}」的 elementLabels`;
  if (!isPlainObject(rawLabels)) {
    problems.push(`${label} 必须是对象`);
    return;
  }
  const elementKeySet = new Set(elementKeys);
  for (const [elementKey, rawEntries] of Object.entries(rawLabels)) {
    if (!elementKeySet.has(elementKey)) {
      problems.push(`${label} 引用了不存在的元素「${elementKey}」`);
      continue;
    }
    if (!isPlainObject(rawEntries)) {
      problems.push(`${label} 中元素「${elementKey}」的语言映射必须是对象`);
      continue;
    }
    for (const [language, rawText] of Object.entries(rawEntries)) {
      if (language === sourceLanguage) {
        problems.push(`${label} 中元素「${elementKey}」不应包含主语言「${language}」`);
        continue;
      }
      if (!languages.includes(language)) {
        problems.push(`${label} 中元素「${elementKey}」的语言「${language}」未启用`);
        continue;
      }
      if (typeof rawText !== 'string') {
        problems.push(`${label} 中元素「${elementKey}」的「${language}」译文必须是文本`);
        continue;
      }
      const text = rawText.trim();
      if (!text) {
        problems.push(`${label} 中元素「${elementKey}」的「${language}」译文不能为空`);
        continue;
      }
      if (text !== rawText) {
        problems.push(`${label} 中元素「${elementKey}」的「${language}」译文不应包含首尾空白`);
      }
      if (text.length > 60) {
        problems.push(`${label} 中元素「${elementKey}」的「${language}」译文不能超过 60 个字符`);
      }
      if (/[\u0000-\u001f\u007f]/.test(text)) {
        problems.push(`${label} 中元素「${elementKey}」的「${language}」译文不能包含控制字符`);
      }
    }
  }
  if (problems.length === before) {
    const normalized = normalizeElementLabels(rawLabels, elementKeys, languages, sourceLanguage);
    if (canonical(normalized) !== canonical(rawLabels)) {
      problems.push(`${label} 需要规范化（存在会被静默修复的空译文或无效条目）`);
    }
  }
}

export function validateRawProjectText(text: string): string[] {
  let raw: unknown;
  try {
    raw = JSON.parse(String(text ?? ''));
  } catch {
    return ['文件不是有效的 JSON'];
  }
  if (!isPlainObject(raw)) return ['文件内容不是 JSON 对象'];
  if (Object.keys(raw).length === 0) return []; // 与 parseProjectText 的空白工程约定一致
  const problems: string[] = [];
  if (!Object.prototype.hasOwnProperty.call(raw, 'editor')) {
    return ['缺少 editor 字段，可能来自旧版本或其它工具'];
  }
  if (typeof raw.name !== 'string') problems.push('工程 name 必须是字符串');
  const editor = raw.editor;
  if (!isPlainObject(editor)) return ['editor 字段格式不正确'];
  if (editor.version !== 3) problems.push(`版本为 ${String(editor.version)}，需要 3`);
  if (editor.format !== undefined && editor.format !== 'recipe-loom') {
    problems.push(`editor.format 应为 recipe-loom，实际为 ${String(editor.format)}`);
  }
  if (!isPlainObject(raw.types)) {
    problems.push('types 字段必须是对象');
  }
  const schemaRaw = editor.schema === undefined ? {} : editor.schema;
  if (!isPlainObject(schemaRaw)) {
    problems.push('editor.schema 字段格式不正确');
    return problems;
  }
  validateEditorShape(editor, problems);
  const typesRecord = isPlainObject(raw.types) ? raw.types : {};
  for (const typeName of Object.keys(typesRecord)) {
    if (!Object.prototype.hasOwnProperty.call(schemaRaw, typeName)) {
      problems.push(`类型「${typeName}」缺少字段定义`);
    } else if (!isPlainObject(typesRecord[typeName])) {
      problems.push(`类型「${typeName}」的元素表必须是对象`);
    }
  }
  for (const typeName of Object.keys(schemaRaw)) {
    if (isPlainObject(raw.types) && !Object.prototype.hasOwnProperty.call(typesRecord, typeName)) {
      problems.push(`types 缺少类型「${typeName}」的元素表`);
    }
  }
  // 供目标类型存在性 / 默认值校验使用的粗粒度文档（只保留类型名与元素名）。
  // localization 必须使用原始文件的真实配置：optionLabels 语言校验依赖已启用语言，
  // 缺失时会回退默认 zh/en，导致合法自定义语言误判 / 非法语言漏判。
  const localization = normalizeLocalization(editor.localization);
  const docTypes = Object.keys(schemaRaw).map((typeName) => {
    const rawElements = isPlainObject(typesRecord[typeName]) ? (typesRecord[typeName] as Record<string, unknown>) : {};
    const elements: Record<string, { values: Record<string, never> }> = {};
    for (const name of Object.keys(rawElements)) elements[name] = { values: {} };
    return { name: typeName, fields: [], elements } as unknown as LoomDoc['types'][number];
  });
  const doc = {
    name: typeof raw.name === 'string' ? raw.name : '',
    types: docTypes,
    localization,
  } as LoomDoc;

  let schemaOk = true;
  for (const [typeName, metaRaw] of Object.entries(schemaRaw)) {
    if (!isPlainObject(metaRaw)) {
      problems.push(`类型「${typeName}」的字段定义格式不正确`);
      schemaOk = false;
      continue;
    }
    const rawElements = isPlainObject(typesRecord[typeName])
      ? (typesRecord[typeName] as Record<string, unknown>)
      : {};
    validateRawElementLabels(
      typeName,
      metaRaw.elementLabels,
      Object.keys(rawElements),
      localization.languages,
      localization.sourceLanguage,
      problems,
    );
    const fieldsRaw = metaRaw.fields;
    if (!Array.isArray(fieldsRaw)) {
      problems.push(`类型「${typeName}」缺少 fields 数组`);
      schemaOk = false;
      continue;
    }
    let fieldShapesOk = true;
    for (let index = 0; index < fieldsRaw.length; index += 1) {
      const field = fieldsRaw[index];
      if (!isPlainObject(field)) {
        problems.push(`类型「${typeName}」第 ${index + 1} 个字段必须是对象`);
        fieldShapesOk = false;
        continue;
      }
      if (typeof field.name !== 'string') {
        problems.push(`类型「${typeName}」第 ${index + 1} 个字段缺少字符串 name`);
        fieldShapesOk = false;
      }
      if (typeof field.type !== 'string') {
        problems.push(`类型「${typeName}」字段「${String(field.name ?? index + 1)}」缺少字符串 type`);
        fieldShapesOk = false;
      }
    }
    if (!fieldShapesOk) {
      schemaOk = false;
      continue;
    }
    const meta: EnumTypeMeta = {
      name: typeName,
      primary: metaRaw.primary === true,
      fields: fieldsRaw as unknown as FieldDef[],
      cardFields: Array.isArray(metaRaw.cardFields) ? (metaRaw.cardFields as string[]) : [],
    };
    if (Object.prototype.hasOwnProperty.call(metaRaw, 'icon')) meta.icon = metaRaw.icon as EnumTypeMeta['icon'];
    if (Object.prototype.hasOwnProperty.call(metaRaw, 'cardStyle')) meta.cardStyle = metaRaw.cardStyle as EnumTypeMeta['cardStyle'];
    try {
      validateEnumTypeMeta(doc, meta, typeName);
    } catch (error) {
      const message = error instanceof LoomError ? error.message : error instanceof Error ? error.message : String(error);
      problems.push(`类型「${typeName}」：${message}`);
      schemaOk = false;
    }
  }

  // 原始元素对象 / 字段值校验：与模型的规范化结果对比（不合法值被修复也会在这里报出）。
  let imported: ReturnType<typeof parseProjectText> | null = null;
  try {
    imported = parseProjectText(String(text ?? ''));
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }
  if (imported) {
    for (const [typeName, rawElements] of Object.entries(typesRecord)) {
      if (!isPlainObject(rawElements)) continue;
      const metaRaw = schemaRaw[typeName];
      if (!isPlainObject(metaRaw) || !Array.isArray(metaRaw.fields)) continue;
      const fieldNames = metaRaw.fields
        .filter((field) => isPlainObject(field) && typeof field.name === 'string')
        .map((field) => field.name as string);
      const importedType = imported.snapshot.doc.types.find((type) => type.name === typeName);
      for (const [elementName, rawElement] of Object.entries(rawElements)) {
        if (!isPlainObject(rawElement)) {
          problems.push(`类型「${typeName}」元素「${elementName}」必须是字段值对象`);
          continue;
        }
        if (elementName !== elementName.trim()) {
          problems.push(`类型「${typeName}」元素名称「${elementName}」不应包含首尾空白`);
        }
        const nameError = validateElementName(imported.snapshot.doc, typeName, elementName, elementName);
        if (nameError) problems.push(`类型「${typeName}」元素「${elementName}」：${nameError}`);
        for (const key of Object.keys(rawElement)) {
          if (!fieldNames.includes(key)) {
            problems.push(`类型「${typeName}」元素「${elementName}」包含未定义字段「${key}」`);
          }
        }
        const importedElement = importedType?.elements?.[elementName];
        if (!importedElement) {
          problems.push(`类型「${typeName}」元素「${elementName}」无法被工程解析`);
          continue;
        }
        for (const fieldName of fieldNames) {
          if (!Object.prototype.hasOwnProperty.call(rawElement, fieldName)) {
            problems.push(`类型「${typeName}」元素「${elementName}」缺少字段「${fieldName}」的值`);
            continue;
          }
          if (canonical(rawElement[fieldName]) !== canonical(importedElement.values[fieldName])) {
            problems.push(`类型「${typeName}」元素「${elementName}」字段「${fieldName}」的值不合法`);
          }
        }
      }
    }
  }
  if (!schemaOk && problems.length === 0) problems.push('工程 schema 校验失败');
  return problems;
}
