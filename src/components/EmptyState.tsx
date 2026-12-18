import { Icon } from './Icon';

export function EmptyState({
  onAdd,
  onLoadSample,
  allHidden = false,
  onShowAll,
}: {
  onAdd: () => void;
  onLoadSample: () => void;
  allHidden?: boolean;
  onShowAll?: () => void;
}) {
  return (
    <div className="empty-state">
      <div className="empty-card">
        <div className="empty-illustration" aria-hidden="true">
          <svg viewBox="0 0 330 132" fill="none">
            <defs>
              <linearGradient id="empty-flow" x1="112" y1="66" x2="218" y2="66" gradientUnits="userSpaceOnUse">
                <stop stopColor="var(--empty-blue)" />
                <stop offset="1" stopColor="var(--empty-lime)" />
              </linearGradient>
            </defs>
            <path
              d="M112 66 C 140 66, 160 66, 218 66"
              stroke="url(#empty-flow)"
              strokeWidth="2"
              strokeDasharray="5 6"
              strokeLinecap="round"
            />
            <circle cx="112" cy="66" r="5" fill="var(--empty-port-in)" stroke="var(--empty-blue)" strokeWidth="2.2" />
            <circle cx="218" cy="66" r="5" fill="var(--empty-port-out)" />
            <g className="empty-node-left">
              <rect x="22" y="30" width="92" height="72" rx="12" fill="var(--empty-node-bg)" stroke="var(--empty-node-stroke)" />
              <rect x="22" y="30" width="92" height="3" rx="1.5" fill="var(--empty-blue)" />
              <circle cx="38" cy="48" r="5" fill="var(--empty-blue-soft)" />
              <rect x="49" y="45" width="34" height="5" rx="2.5" fill="var(--empty-bar-mid)" />
              <rect x="34" y="65" width="42" height="6" rx="3" fill="var(--empty-bar-strong)" />
              <rect x="34" y="81" width="24" height="4" rx="2" fill="var(--empty-bar-weak)" />
              <rect x="76" y="80" width="22" height="6" rx="3" fill="var(--empty-blue-pill)" />
            </g>
            <g className="empty-node-right">
              <rect x="218" y="22" width="92" height="84" rx="12" fill="var(--empty-node-bg)" stroke="var(--empty-node-stroke)" />
              <rect x="218" y="22" width="92" height="3" rx="1.5" fill="var(--empty-lime)" />
              <circle cx="234" cy="42" r="5" fill="var(--empty-lime-soft)" />
              <rect x="245" y="39" width="30" height="5" rx="2.5" fill="var(--empty-bar-mid)" />
              <rect x="230" y="59" width="44" height="6" rx="3" fill="var(--empty-bar-strong)" />
              <rect x="230" y="76" width="24" height="4" rx="2" fill="var(--empty-bar-weak)" />
              <rect x="268" y="83" width="26" height="7" rx="3.5" fill="var(--empty-lime-pill)" />
            </g>
            <circle cx="165" cy="66" r="12" fill="var(--empty-hub-bg)" stroke="var(--empty-hub-stroke)" />
            <path d="M165 60v12M159 66h12" stroke="var(--empty-hub-plus)" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        </div>
        <div className="panel-eyebrow">{allHidden ? 'HIDDEN RECIPES' : 'START WEAVING'}</div>
        <h2>{allHidden ? '画布上的配方都已隐藏' : '画布还空着，先放下一道配方'}</h2>
        <p>
          {allHidden
            ? '它们还好好地在左侧列表里。点一下眼睛，就能重新显示在画布上。'
            : '定义原料、产物和建筑，让物料顺着连线，自己找到去处。'}
        </p>
        <div className="empty-actions">
          {allHidden ? (
            <>
              <button type="button" className="btn btn-primary btn-lg" onClick={onShowAll}>
                <Icon name="eye" size={17} />
                显示全部配方
              </button>
              <button type="button" className="btn btn-subtle btn-lg" onClick={onAdd}>
                <Icon name="plus" size={16} />
                再添加一个配方
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn btn-primary btn-lg" onClick={onAdd}>
                <Icon name="plus" size={17} strokeWidth={2.1} />
                添加第一个配方
              </button>
              <button type="button" className="btn btn-subtle btn-lg" onClick={onLoadSample}>
                <Icon name="factory" size={16} />
                加载示例配方网
              </button>
            </>
          )}
        </div>
        <span className="empty-hint">
          {allHidden ? '隐藏只是从画布上收起，配方数据、物料和连线都还在。' : '也可以直接双击画布任意位置，添加一个配方'}
        </span>
      </div>
    </div>
  );
}
