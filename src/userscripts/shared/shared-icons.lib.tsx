// 图标来自 lucide-preact 包（采用 ISC License，随包一同打包）。
// 本模块仅固定共用的图标名称与脚本样式使用的 wk-icon 类名。
import { render } from 'preact';
import { Check, Loader, RefreshCw, Settings, TriangleAlert, X } from 'lucide-preact';

const ICONS = {
  x: X,
  'refresh-cw': RefreshCw,
  settings: Settings,
  check: Check,
  'alert-triangle': TriangleAlert,
  loader: Loader,
};

export type IconName = keyof typeof ICONS;

const ICON_NAMES = Object.keys(ICONS) as IconName[];

export interface IconProps {
  name: IconName;
  size?: number;
  strokeWidth?: number;
}

function Icon({ name, size = 16, strokeWidth = 2 }: IconProps) {
  const Glyph = ICONS[name];
  if (!Glyph) {
    throw new Error(`shared-icons: unknown icon "${name}". Available: ${ICON_NAMES.join(', ')}`);
  }
  return (
    <Glyph
      size={size}
      strokeWidth={strokeWidth}
      class={`wk-icon wk-icon-${name}`}
      aria-hidden="true"
      focusable="false"
    />
  );
}

// 用于仍以字符串拼接 HTML 标记的场景：将图标渲染到现有占位节点中。
function mountIcon<T extends Element | null | undefined>(
  slot: T,
  name: IconName,
  options: Omit<IconProps, 'name'> = {},
): T {
  if (slot) render(<Icon name={name} {...options} />, slot);
  return slot;
}

export { ICON_NAMES, Icon, mountIcon };
