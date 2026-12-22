/**
 * 文件地址字段控件：正斜杠路径输入 + 选择文件 + 打开所在目录 + 存在性提示。
 *
 * - 值统一以正斜杠保存；手填时把反斜杠转成正斜杠；
 * - 解析绝对路径 = 绝对路径值本身，或 `root + '/' + 相对路径`；
 * - root = 自定义根目录（rootMode='custom'）或项目文件目录（rootMode='project'）；
 * - 选择文件后按根目录转成相对路径；根未知时保留绝对路径并提示；
 * - 异步 statPath 用 cancelled 标志防止卸载 / 竞态写入旧状态。
 */

import { useEffect, useState } from 'react';
import type { CommitResult, FileSpec, LoomDoc, ScalarValue } from '../../types';
import { extensionAllowed, isAbsolutePath, relativePath, resolveFileValue, toForwardSlashes } from '../../paths';
import { Icon } from '../../Icon';
import { useT } from '../../i18n';
import { useCommitFeedback } from './shared';
import { Button } from '../../ui';

type FileStatus =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'exists'; isDirectory: boolean }
  | { kind: 'missing' }
  | { kind: 'error'; message: string };

export interface FilePathFieldProps {
  doc: LoomDoc;
  spec: FileSpec;
  value: string;
  projectDir: string;
  projectSaved: boolean;
  anchorId: string;
  ariaLabel: string;
  compact?: boolean;
  disabled?: boolean;
  onCommit(next: string): CommitResult;
}

export function FilePathField({
  spec,
  value,
  projectDir,
  projectSaved,
  anchorId,
  ariaLabel,
  compact = false,
  disabled = false,
  onCommit,
}: FilePathFieldProps) {
  const t = useT();
  const [draft, setDraft] = useState(value);
  const [status, setStatus] = useState<FileStatus>({ kind: 'idle' });
  const [busy, setBusy] = useState(false);
  const feedback = useCommitFeedback();

  const root = toForwardSlashes(spec.rootMode === 'custom' ? spec.rootPath : projectDir).trim();
  const committedAbs = value ? resolveFileValue(value, root) : '';
  const hasRoot = root !== '';
  const canReveal = committedAbs !== '' && isAbsolutePath(committedAbs);
  const customRootMissing = spec.rootMode === 'custom' && !root;

  useEffect(() => {
    setDraft(value);
  }, [value]);

  /* 存在性检查：只检查已提交的绝对路径，并防止竞态 / 卸载后 setState。 */
  useEffect(() => {
    if (!committedAbs || !isAbsolutePath(committedAbs)) {
      setStatus({ kind: 'idle' });
      return;
    }
    const files = typeof window !== 'undefined' ? window.graphCraft?.files : undefined;
    if (!files) {
      setStatus({ kind: 'error', message: t('当前环境不支持文件检查') });
      return;
    }
    let cancelled = false;
    setStatus({ kind: 'checking' });
    files
      .statPath(committedAbs)
      .then((result) => {
        if (cancelled) return;
        setStatus(
          result.exists
            ? { kind: 'exists', isDirectory: Boolean(result.isDirectory) }
            : { kind: 'missing' },
        );
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setStatus({
          kind: 'error',
          message: error instanceof Error && error.message ? error.message : t('无法检查文件'),
        });
      });
    // 不把 t 放进依赖：无 Provider 时回退的 t 每次渲染都是新函数，会引发无限重查。
    return () => {
      cancelled = true;
    };
  }, [committedAbs]);

  const revert = () => setDraft(value);

  // 草稿与已提交值不同时，存在性状态针对的是旧路径，必须隐藏以免误导。
  const draftNormalized = toForwardSlashes(draft).trim();
  const editing = draftNormalized !== toForwardSlashes(value).trim();

  const commit = (candidate: string = draft): boolean => {
    const next = toForwardSlashes(candidate).trim();
    if (next === value) {
      setDraft(value);
      feedback.clearError();
      return true;
    }
    if (next !== '' && spec.allowedExtensions.length > 0 && !extensionAllowed(next, spec.allowedExtensions)) {
      feedback.fail(t('文件类型需为 {types}', { types: spec.allowedExtensions.join(' / ') }));
      revert();
      return false;
    }
    const result = onCommit(next);
    if (!feedback.apply(result)) {
      revert();
      return false;
    }
    setDraft(next);
    return true;
  };

  const pickFile = async () => {
    if (disabled || busy) return;
    const files = typeof window !== 'undefined' ? window.graphCraft?.files : undefined;
    if (!files) {
      feedback.fail(t('当前环境不支持文件选择'));
      return;
    }
    setBusy(true);
    try {
      const extensions = spec.allowedExtensions
        .map((entry) => entry.trim().replace(/^\.+/, ''))
        .filter((entry) => entry.length > 0);
      const options: { title?: string; extensions?: string[]; defaultPath?: string } = {
        title: t('选择文件'),
      };
      if (extensions.length > 0) options.extensions = extensions;
      const defaultPath = committedAbs || root;
      if (defaultPath) options.defaultPath = defaultPath;
      const picked = await files.pickFile(options);
      if (!picked) return;
      const absolute = toForwardSlashes(picked);
      const next = hasRoot ? relativePath(absolute, root) : absolute;
      const stored = toForwardSlashes(next);
      const result = onCommit(stored);
      if (feedback.apply(result)) {
        setDraft(stored);
      } else {
        revert();
      }
    } catch (error) {
      feedback.fail(
        error instanceof Error && error.message ? error.message : t('选择文件失败'),
      );
    } finally {
      setBusy(false);
    }
  };

  const reveal = async () => {
    if (disabled) return;
    const files = typeof window !== 'undefined' ? window.graphCraft?.files : undefined;
    if (!files) {
      feedback.fail(t('当前环境不支持打开文件位置'));
      return;
    }
    if (!canReveal) {
      feedback.fail(
        committedAbs === ''
          ? t('先填写或选择文件路径')
          : t('根目录未知，无法解析这个相对路径'),
      );
      return;
    }
    try {
      const result = await files.revealPath(committedAbs);
      if (result.ok) {
        feedback.clearError();
      } else {
        feedback.fail(result.error || t('无法打开所在目录'));
      }
    } catch (error) {
      feedback.fail(
        error instanceof Error && error.message ? error.message : t('无法打开所在目录'),
      );
    }
  };

  const statusText = (() => {
    switch (status.kind) {
      case 'checking':
        return t('检查中…');
      case 'exists':
        return status.isDirectory ? t('文件存在（是文件夹）') : t('文件存在');
      case 'missing':
        return t('文件不存在');
      case 'error':
        return status.message || t('无法检查文件');
      default:
        return '';
    }
  })();

  // 提示互斥：根目录缺失时只说一种结果，避免同时出现「以文档目录为根」
  // 与「根目录未知」这类互相矛盾的说法。
  const notes: string[] = [];
  if (customRootMissing) {
    notes.push(t('未配置自定义根目录，路径将以绝对路径保存'));
  } else if (!hasRoot) {
    notes.push(t('未取得项目文件目录，路径将以绝对路径保存'));
  } else if (spec.rootMode === 'project' && !projectSaved) {
    notes.push(t('项目尚未保存为 JSON，路径暂以文档目录为根'));
  }

  return (
    <div className={`loom-file ${compact ? 'is-compact' : ''}`}>
      <div className="loom-file-row">
        <input
          className="input loom-file-input"
          type="text"
          value={draft}
          disabled={disabled}
          spellCheck={false}
          autoComplete="off"
          placeholder={t('相对路径或绝对路径，例如 assets/icon.png')}
          data-testid={`${anchorId}-input`}
          aria-label={ariaLabel}
          aria-invalid={feedback.error ? true : undefined}
          onChange={(event) => {
            setDraft(toForwardSlashes(event.target.value));
            if (feedback.error) feedback.clearError();
          }}
          onBlur={() => commit()}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              commit();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              revert();
              feedback.clearError();
            }
          }}
        />
        <Button
          variant="subtle"
          className="loom-file-btn"
          data-testid={`${anchorId}-pick`}
          disabled={disabled || busy}
          onClick={() => void pickFile()}
          aria-label={`${t('选择文件')}：${ariaLabel}`}
          title={t('用系统文件选择器选择文件')}
        >
          <Icon name="folderOpen" size={13} />
          {busy ? t('选择中…') : t('选择文件')}
        </Button>
        <button
          type="button"
          className="icon-btn loom-file-reveal"
          data-testid={`${anchorId}-reveal`}
          disabled={disabled || !canReveal}
          onClick={() => void reveal()}
          aria-label={t('打开所在目录')}
          title={canReveal ? t('打开所在目录') : t('路径无法解析为绝对路径')}
        >
          <Icon name="folder" size={14} />
        </button>
      </div>

      <div className="loom-file-meta">
        {!editing && statusText !== '' && (
          <span className={`loom-file-status is-${status.kind}`} data-testid={`${anchorId}-status`}>
            <i aria-hidden="true" />
            {statusText}
          </span>
        )}
        {value !== '' && (
          <span className="loom-file-root" title={committedAbs || value}>
            {t('根：')}{hasRoot ? root : t('未设置')}
          </span>
        )}
      </div>
      {notes.map((note) => (
        <div key={note} className="loom-file-note">
          {note}
        </div>
      ))}
      {feedback.error && (
        <div className="field-error" role="alert">
          {feedback.error}
        </div>
      )}
    </div>
  );
}
