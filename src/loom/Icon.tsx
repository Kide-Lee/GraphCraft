import type { CSSProperties, ReactNode } from 'react';

export type IconName =
  | 'plus'
  | 'close'
  | 'trash'
  | 'copy'
  | 'fit'
  | 'layout'
  | 'link'
  | 'undo'
  | 'redo'
  | 'download'
  | 'upload'
  | 'fileExport'
  | 'more'
  | 'help'
  | 'search'
  | 'chevronDown'
  | 'chevronLeft'
  | 'book'
  | 'minus'
  | 'check'
  | 'info'
  | 'image'
  | 'fileJson'
  | 'sparkles'
  | 'arrowRight'
  | 'arrowDown'
  | 'flame'
  | 'gear'
  | 'pickaxe'
  | 'flask'
  | 'roller'
  | 'factory'
  | 'map'
  | 'keyboard'
  | 'mouse'
  | 'eye'
  | 'eyeOff'
  | 'sun'
  | 'moon'
  | 'box'
  | 'anvil'
  | 'bolt'
  | 'brick'
  | 'saw'
  | 'droplet'
  | 'leaf'
  | 'wheat'
  | 'diamond'
  | 'star'
  | 'bell'
  | 'cog'
  | 'crate'
  | 'truck'
  | 'tower'
  | 'windmill'
  | 'battery'
  | 'chip'
  | 'pipe'
  | 'tank'
  | 'tool'
  | 'edit'
  | 'folder'
  | 'layers'
  | 'table'
  | 'list'
  | 'folderOpen'
  | 'file'
  | 'sliders'
  | 'chevronRight'
  | 'arrowUp'
  | 'globe'
  | 'languages'
  | 'palette'
  | 'sortAsc'
  | 'sortDesc';

const iconPaths: Record<IconName, ReactNode> = {
  plus: <path d="M12 5v14M5 12h14" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  trash: (
    <>
      <path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12" />
      <path d="M10 11v5M14 11v5" />
    </>
  ),
  copy: (
    <>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15V6a2 2 0 0 1 2-2h9" />
    </>
  ),
  fit: <path d="M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4" />,
  layout: (
    <>
      <rect x="3" y="4" width="5" height="16" rx="1.4" />
      <rect x="10" y="4" width="5" height="10" rx="1.4" />
      <rect x="17" y="4" width="4" height="13" rx="1.4" />
    </>
  ),
  link: (
    <>
      <path d="M10 13a4.5 4.5 0 0 0 6.4.4l2.2-2.2a4.5 4.5 0 0 0-6.4-6.4l-1.3 1.3" />
      <path d="M14 11a4.5 4.5 0 0 0-6.4-.4l-2.2 2.2a4.5 4.5 0 0 0 6.4 6.4l1.3-1.3" />
    </>
  ),
  undo: <path d="M8 5 4 9l4 4M4 9h9a6 6 0 0 1 0 12h-2" />,
  redo: <path d="m16 5 4 4-4 4M20 9h-9a6 6 0 0 0 0 12h2" />,
  download: <path d="M12 4v11M7 10l5 5 5-5M4 20h16" />,
  upload: <path d="M12 16V5M7 10l5-5 5 5M4 20h16" />,
  fileExport: (
    <>
      <path d="M12 15V4M7.5 8.5 12 4l4.5 4.5" />
      <path d="M5 13v5.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V13" />
    </>
  ),
  more: (
    <>
      <circle cx="5" cy="12" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1.2" fill="currentColor" stroke="none" />
    </>
  ),
  help: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.4 9.3a2.7 2.7 0 1 1 4.2 2.3c-.9.6-1.6 1-1.6 2.2M12 17.1v.1" />
    </>
  ),
  search: (
    <>
      <circle cx="10.7" cy="10.7" r="6.4" />
      <path d="m15.5 15.5 4.6 4.6" />
    </>
  ),
  chevronDown: <path d="m6 9 6 6 6-6" />,
  chevronLeft: <path d="m14 6-6 6 6 6" />,
  book: (
    <>
      <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H11v16H6.5A2.5 2.5 0 0 0 4 21.5z" />
      <path d="M20 5.5A2.5 2.5 0 0 0 17.5 3H13v16h4.5a2.5 2.5 0 0 1 2.5 2.5z" />
    </>
  ),
  minus: <path d="M5 12h14" />,
  check: <path d="m5 12.5 4.4 4.4L19 7.2" />,
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5.5M12 7.5v.1" />
    </>
  ),
  image: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <circle cx="8.5" cy="9.5" r="1.4" />
      <path d="m4 17 5-4.5 3.5 3 3-2.5 4.5 4" />
    </>
  ),
  fileJson: (
    <>
      <path d="M6 3h8l4 4v14H6zM14 3v4h4" />
      <path d="M10 11c-1 0-1 .7-1 1.5s0 1.5-1 1.5c1 0 1 .7 1 1.5s0 1.5 1 1.5M14 11c1 0 1 .7 1 1.5s0 1.5 1 1.5c-1 0-1 .7-1 1.5s0 1.5-1 1.5" />
    </>
  ),
  sparkles: (
    <>
      <path d="m11 4 1.6 4.4L17 10l-4.4 1.6L11 16l-1.6-4.4L5 10l4.4-1.6zM18.5 14l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" />
    </>
  ),
  arrowRight: <path d="M4 12h15M13 6l6 6-6 6" />,
  arrowDown: <path d="M12 4v15M6 13l6 6 6-6" />,
  flame: <path d="M12 21c4 0 7-2.8 7-6.6 0-3.2-2.2-5.4-3.7-7.2-.5 1.6-1.4 2.6-2.4 3.2C12.7 7.4 11.4 4.7 9 3c.2 3-1.4 4.7-2.7 6.4A7.4 7.4 0 0 0 5 14.4C5 18.2 8 21 12 21Z" />,
  gear: (
    <>
      <circle cx="12" cy="12" r="3.1" />
      <path d="M12 2.8v2.3M12 18.9v2.3M2.8 12h2.3M18.9 12h2.3M5.5 5.5l1.6 1.6M16.9 16.9l1.6 1.6M18.5 5.5l-1.6 1.6M7.1 16.9l-1.6 1.6" />
      <circle cx="12" cy="12" r="6.7" />
    </>
  ),
  pickaxe: <path d="M5 19 16 8M7.5 5.8c3-1.4 6.6-.6 9.2 2 1.4 1.4 2.2 3.2 2.4 5.1-1.8-.2-3.6-1-5-2.4-2.5-2.5-3.2-3.8-6.6-4.7ZM4 20l3-1" />,
  flask: (
    <>
      <path d="M9 3h6M10 3v5.2L4.8 18a2 2 0 0 0 1.8 3h10.8a2 2 0 0 0 1.8-3L14 8.2V3" />
      <path d="M7.2 14h9.6" />
    </>
  ),
  roller: (
    <>
      <rect x="4" y="4" width="16" height="6" rx="1.5" />
      <path d="M8 10v3.5M16 10v3.5M6 13.5h12v3H6zM6 16.5V20M18 16.5V20" />
    </>
  ),
  factory: (
    <>
      <path d="M3 21V10l5 3v-3l5 3v-3l5 3V3h3v18z" />
      <path d="M7 17h1M11 17h1M15 17h1" />
    </>
  ),
  map: (
    <>
      <path d="m3 6 6-2 6 2 6-2v14l-6 2-6-2-6 2zM9 4v14M15 6v14" />
    </>
  ),
  keyboard: (
    <>
      <rect x="2.5" y="6" width="19" height="12" rx="2" />
      <path d="M6 10h.01M9.5 10h.01M13 10h.01M16.5 10h.01M7.5 14h9" />
    </>
  ),
  mouse: (
    <>
      <rect x="6.5" y="3" width="11" height="18" rx="5.5" />
      <path d="M12 7v3.5" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 12s3.6-6.5 9.5-6.5S21.5 12 21.5 12s-3.6 6.5-9.5 6.5S2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="2.8" />
    </>
  ),
  eyeOff: (
    <>
      <path d="M4.2 4.2l15.6 15.6" />
      <path d="M9.9 5.7A9.8 9.8 0 0 1 12 5.5c5.9 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.7 3.6M6.2 7.1A17.2 17.2 0 0 0 2.5 12s3.6 6.5 9.5 6.5c1.3 0 2.5-.3 3.6-.8" />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.6v2.1M12 19.3v2.1M2.6 12h2.1M19.3 12h2.1M5.4 5.4l1.5 1.5M17.1 17.1l1.5 1.5M18.6 5.4l-1.5 1.5M6.9 17.1l-1.5 1.5" />
    </>
  ),
  moon: <path d="M20.4 14.1A8.5 8.5 0 0 1 9.9 3.6 8.5 8.5 0 1 0 20.4 14.1Z" />,
  box: (
    <>
      <path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z" />
      <path d="m4 7.5 8 4.5 8-4.5M12 12v9" />
    </>
  ),
  anvil: (
    <>
      <path d="M4 10h6l2 2h5a3 3 0 0 0-1-4h-1V6H9v2l-1 .5L4 10Z" />
      <path d="M9 12v3h4v-3M6 20h12M9 15l-1 5M16 12l2 3-1 5" />
    </>
  ),
  bolt: <path d="M13 2 5 13h5l-1 9 8-11h-5l1-9Z" />,
  brick: (
    <>
      <rect x="3" y="6" width="18" height="12" rx="1.5" />
      <path d="M3 11h18M9 6v5M15 11v7" />
    </>
  ),
  saw: (
    <>
      <path d="M3 17 17 3l4 4L7 21l-4-4Z" />
      <path d="M6 14l3 3M9 11l3 3M12 8l3 3" />
    </>
  ),
  droplet: <path d="M12 3c3.6 4.2 6 7 6 10a6 6 0 0 1-12 0c0-3 2.4-5.8 6-10Z" />,
  leaf: (
    <>
      <path d="M4 20c0-9 6-15 16-15 0 10-6 15-16 15Z" />
      <path d="M4 20c3-6 7-9 12-11" />
    </>
  ),
  wheat: (
    <>
      <path d="M12 21V9" />
      <path d="M12 9c-2 0-3-1.4-3-3 2 0 3 1.4 3 3ZM12 9c2 0 3-1.4 3-3-2 0-3 1.4-3 3ZM12 14c-2 0-3-1.4-3-3 2 0 3 1.4 3 3ZM12 14c2 0 3-1.4 3-3-2 0-3 1.4-3 3Z" />
    </>
  ),
  diamond: <path d="M12 3l7 5-7 13-7-13 7-5ZM5 8h14M12 3 8 8l4 13 4-13-4-5Z" />,
  star: <path d="m12 3 2.8 6 6.2.9-4.5 4.4 1 6.7-5.5-3-5.5 3 1-6.7L3 9.9 9.2 9 12 3Z" />,
  bell: (
    <>
      <path d="M6 9a6 6 0 0 1 12 0c0 5 2 6 2 6H4s2-1 2-6Z" />
      <path d="M10 19a2 2 0 0 0 4 0" />
    </>
  ),
  cog: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.4l1.5 2.1 2.5-.6.6 2.5 2.1 1.5-1.1 2.3 1.1 2.3-2.1 1.5-.6 2.5-2.5-.6L12 21.6l-1.5-2.1-2.5.6-.6-2.5-2.1-1.5L6.4 12 5.3 9.7l2.1-1.5.6-2.5 2.5.6L12 2.4Z" />
    </>
  ),
  crate: (
    <>
      <rect x="3" y="6" width="18" height="14" rx="1.5" />
      <path d="M3 10h18M8 6v14M16 6v14" />
    </>
  ),
  truck: (
    <>
      <path d="M3 7h10v10H3zM13 10h4l4 4v3h-8z" />
      <circle cx="7" cy="18.5" r="1.6" />
      <circle cx="17" cy="18.5" r="1.6" />
    </>
  ),
  tower: (
    <>
      <path d="M8 21V8l4-5 4 5v13zM6 21h12M8 13h8" />
      <path d="M10 8h4" />
    </>
  ),
  windmill: (
    <>
      <path d="M12 12 4 8M12 12l8-4M12 12l-8 4M12 12l8 4" />
      <circle cx="12" cy="12" r="3" />
      <path d="M12 15v6" />
    </>
  ),
  battery: (
    <>
      <rect x="3" y="8" width="16" height="9" rx="2" />
      <path d="M21 11v3M7 11v3M11 11v3" />
    </>
  ),
  chip: (
    <>
      <rect x="7" y="7" width="10" height="10" rx="1.5" />
      <path d="M10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4" />
    </>
  ),
  pipe: (
    <>
      <path d="M4 8h6a2 2 0 0 1 2 2v4a2 2 0 0 0 2 2h6" />
      <path d="M4 5v6M20 13v6" />
    </>
  ),
  tank: (
    <>
      <rect x="4" y="7" width="16" height="12" rx="5" />
      <path d="M4 12h16M9 4v3M15 4v3" />
    </>
  ),
  tool: (
    <>
      <path d="M14.5 6.5a4 4 0 0 1 5 5L8 23l-4-4L15.5 7.5" />
      <path d="m5 15 4 4" />
    </>
  ),
  edit: (
    <>
      <path d="M4 20h4l10.5-10.5a2.6 2.6 0 0 0-3.7-3.7L4.3 16.3 4 20Z" />
      <path d="m13.5 6.5 4 4" />
    </>
  ),
  folder: (
    <path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-9Z" />
  ),
  layers: (
    <>
      <path d="m12 3 9 5-9 5-9-5 9-5Z" />
      <path d="m3 12 9 5 9-5M3 16l9 5 9-5" />
    </>
  ),
  table: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 9h18M3 14.5h18M9 4v16" />
    </>
  ),
  list: (
    <>
      <path d="M8 6h12M8 12h12M8 18h12" />
      <circle cx="4" cy="6" r="1" />
      <circle cx="4" cy="12" r="1" />
      <circle cx="4" cy="18" r="1" />
    </>
  ),
  folderOpen: (
    <>
      <path d="M3.5 8.5a2 2 0 0 1 2-2h3.6l1.8 2h6.6a2 2 0 0 1 2 2v1" />
      <path d="M3.5 10.5h17l-1.7 7.2a1.6 1.6 0 0 1-1.6 1.3H5.2a1.6 1.6 0 0 1-1.6-1.3l-1.1-7.2h1Z" />
    </>
  ),
  file: (
    <>
      <path d="M6 3h8l4 4v14H6V3Z" />
      <path d="M14 3v4h4" />
    </>
  ),
  sliders: (
    <>
      <path d="M5 4v6M5 14v6M12 4v3M12 11v9M19 4v9M19 17v3" />
      <circle cx="5" cy="12" r="2" />
      <circle cx="12" cy="9" r="2" />
      <circle cx="19" cy="15" r="2" />
    </>
  ),
  chevronRight: <path d="m10 6 6 6-6 6" />,
  arrowUp: <path d="M12 20V5M6 11l6-6 6 6" />,
  globe: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18" />
    </>
  ),
  languages: (
    <>
      <path d="m5 8 6 6M4 14l6-6 2-3M2 5h12M7 2h1M22 22l-5-10-5 10M14 18h6" />
    </>
  ),
  palette: (
    <>
      <circle cx="13.5" cy="6.5" r=".5" fill="currentColor" />
      <circle cx="17.5" cy="10.5" r=".5" fill="currentColor" />
      <circle cx="8.5" cy="7.5" r=".5" fill="currentColor" />
      <circle cx="6.5" cy="12.5" r=".5" fill="currentColor" />
      <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z" />
    </>
  ),
  sortAsc: <path d="M11 5h10M11 9h7M11 13h4M3 17l3 3 3-3M6 18V4" />,
  sortDesc: <path d="M11 5h4M11 9h7M11 13h10M3 7l3-3 3 3M6 6v14" />,
};

export interface IconProps {
  name: IconName;
  size?: number;
  strokeWidth?: number;
  className?: string;
  style?: CSSProperties;
}

export function Icon({ name, size = 18, strokeWidth = 1.75, className, style }: IconProps) {
  return (
    <svg
      className={className}
      style={style}
      data-icon={name}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {iconPaths[name]}
    </svg>
  );
}

export function buildingIcon(building: string): IconName {
  const name = building.toLowerCase();
  if (/采|矿|钻|掘|镐|mine|drill/.test(name)) return 'pickaxe';
  if (/炉|窑|熔|炼|烧|smelt|furnace|kiln/.test(name)) return 'flame';
  if (/化|反应|蒸馏|发酵|萃取|药|chem|refin/.test(name)) return 'flask';
  if (/拉丝|轧|研磨|粉碎|粉碎|滚|压片|mix|mill|roller/.test(name)) return 'roller';
  if (/组|装|配|制造|加工|蚀刻|craft|assembl|fab/.test(name)) return 'gear';
  return 'factory';
}

export function BrandMark({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="loom-mark-gradient" x1="8" y1="6" x2="56" y2="58" gradientUnits="userSpaceOnUse">
          <stop stopColor="#d9fb86" />
          <stop offset="1" stopColor="#7fe0bc" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="17" fill="#131820" />
      <rect x="0.5" y="0.5" width="63" height="63" rx="16.5" fill="none" stroke="rgba(255,255,255,.1)" />
      <path
        d="M18 20h13a5 5 0 0 1 5 5v14a5 5 0 0 0 5 5h7"
        fill="none"
        stroke="url(#loom-mark-gradient)"
        strokeWidth="4"
        strokeLinecap="round"
      />
      <circle cx="18" cy="20" r="6" fill="url(#loom-mark-gradient)" />
      <circle cx="48" cy="44" r="6" fill="url(#loom-mark-gradient)" />
      <circle cx="36" cy="25" r="3.6" fill="#131820" stroke="#d9fb86" strokeWidth="2.8" />
    </svg>
  );
}

/** 供图标选择器搜索用的关键词表：图标名 → 中文 / 英文关键词。 */
export const ICON_KEYWORDS: Record<string, string> = {
  anvil: '铁砧 锻造 打铁 anvil forge',
  bolt: '闪电 电力 能量 bolt power energy',
  brick: '砖 建材 砌砖 brick',
  saw: '锯 切割 木材 saw cut',
  droplet: '水滴 液体 油 droplet liquid',
  leaf: '叶子 植物 农业 leaf plant',
  wheat: '小麦 谷物 作物 wheat crop',
  diamond: '钻石 宝石 稀有 diamond gem',
  star: '星标 收藏 星级 star',
  bell: '铃铛 通知 警报 bell alert',
  cog: '齿轮 机械 零件 cog gear',
  crate: '板条箱 箱子 货物 crate box',
  truck: '卡车 运输 物流 truck',
  tower: '塔 高塔 建筑 tower',
  windmill: '风车 风能 磨坊 windmill',
  battery: '电池 储能 电量 battery',
  chip: '芯片 电路 半导体 chip circuit',
  pipe: '管道 管线 pipe pipe',
  tank: '储罐 罐体 容器 tank',
  tool: '工具 扳手 tool wrench',
  pickaxe: '镐 采矿 挖掘 pickaxe mine',
  flame: '火焰 熔炉 燃烧 flame furnace',
  gear: '齿轮 装配 加工 gear',
  flask: '烧瓶 化学 反应 flask chem',
  roller: '滚筒 轧制 拉丝 roller',
  factory: '工厂 车间 生产 factory',
  box: '盒子 物品 箱子 box item',
  map: '地图 区域 map',
  rocket: '火箭 rocket',
  sparkles: '闪光 特效 sparkle',
};

/** 全部内置图标名（供文件校验与选择器使用）。 */
export const ICON_NAMES = new Set<string>(Object.keys(iconPaths));
