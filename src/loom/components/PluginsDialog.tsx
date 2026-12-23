import { useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon';
import { useT } from '../i18n';
import { Button, useDialogFocus } from '../ui';

export interface PluginView {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly enabled: boolean;
  readonly status: string;
  readonly core: boolean;
  readonly services: readonly string[];
  readonly error?: string;
}

export interface PluginManagerLike {
  list(): readonly PluginView[];
  subscribe(listener: () => void): () => void;
  setEnabled(id: string, enabled: boolean): Promise<void>;
  reload?(id: string): Promise<void>;
}

interface PluginsDialogProps {
  manager: PluginManagerLike;
  onClose: () => void;
}

function statusLabel(status: string, t: (value: string) => string): string {
  const labels: Record<string, string> = {
    active: '运行中',
    disabled: '已禁用',
    loading: '加载中',
    unloading: '卸载中',
    failed: '加载失败',
  };
  return t(labels[status] ?? status);
}

export function PluginsDialog({ manager, onClose }: PluginsDialogProps) {
  const t = useT();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [plugins, setPlugins] = useState<readonly PluginView[]>(() => manager.list());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useDialogFocus(dialogRef);

  useEffect(() => {
    const refresh = () => setPlugins([...manager.list()]);
    refresh();
    return manager.subscribe(refresh);
  }, [manager]);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleEscape, true);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleEscape, true);
    };
  }, [onClose]);

  async function toggle(plugin: PluginView): Promise<void> {
    if (plugin.core || busy) return;
    setBusy(plugin.id);
    setError(null);
    try {
      await manager.setEnabled(plugin.id, !plugin.enabled);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="modal-backdrop" onPointerDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="dialog plugins-dialog" ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="plugins-title">
        <div className="dialog-head">
          <div>
            <h2 id="plugins-title" className="dialog-title">{t('插件')}</h2>
            <p className="dialog-subtitle">{t('管理当前应用内置插件；扩展包安装暂不支持。')}</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t('关闭')} title={t('关闭')}>
            <Icon name="close" size={18} />
          </button>
        </div>
        <div className="plugins-scroll">
          {plugins.map((plugin) => (
            <div className="plugin-row" key={plugin.id}>
              <div className="plugin-main">
                <div className="plugin-title-line">
                  <strong>{t(plugin.name)}</strong>
                  <span className={`plugin-status plugin-status-${plugin.status}`}>{statusLabel(plugin.status, t)}</span>
                  {plugin.core && <span className="plugin-lock">{t('核心')}</span>}
                </div>
                {plugin.description && <p>{t(plugin.description)}</p>}
                {plugin.services.length > 0 && <small>{t('服务')}: {plugin.services.join(' · ')}</small>}
                {plugin.error && <small className="plugin-error">{plugin.error}</small>}
              </div>
              <Button
                type="button"
                variant={plugin.enabled ? 'subtle' : 'primary'}
                disabled={plugin.core || busy !== null || plugin.status === 'loading' || plugin.status === 'unloading'}
                onClick={() => void toggle(plugin)}
              >
                {plugin.core ? t('始终启用') : plugin.enabled ? t('禁用') : t('启用')}
              </Button>
            </div>
          ))}
          {plugins.length === 0 && <div className="plugins-empty">{t('没有可用插件')}</div>}
          {error && <div className="plugin-error plugins-error">{error}</div>}
        </div>
        <div className="dialog-foot plugins-foot">
          <span>{t('插件运行在受信任的应用进程中，未知扩展不会被下载或执行。')}</span>
          <Button type="button" variant="subtle" onClick={onClose}>{t('完成')}</Button>
        </div>
      </div>
    </div>
  );
}
