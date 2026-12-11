import { GripVertical } from 'lucide-react';
import { memo, useCallback, useRef } from 'react';
import { UiSegmentedControl, UiSwitch, type SegmentedOption } from '../ui/Primitives.tsx';
import { Stepper } from '../ui/Stepper.tsx';
import {
  PROSE_MEASURE_MAX,
  PROSE_MEASURE_MIN,
  resolveActiveLayoutPreset,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  type LayoutConfig,
  type LayoutDensity,
  type LayoutPresetId,
  type MarginDock,
  type SurfaceRadius,
} from './useLayoutConfig.ts';
import type { MarginTab } from './workspaceTypes.ts';

export interface WorkspaceLayoutPanelProps {
  layout: LayoutConfig;
  onUpdate: (patch: Partial<LayoutConfig>) => void;
  onReorderMarginTabs: (from: MarginTab, to: MarginTab) => void;
  onApplyPreset: (preset: LayoutPresetId) => void;
  compact?: boolean;
  hideTypographyDuplicates?: boolean;
}

export const LAYOUT_PRESETS: ReadonlyArray<{
  id: LayoutPresetId;
  title: string;
  desc: string;
}> = [
  { id: 'standard', title: '标准精读', desc: '居中纸面 · 右侧研读边栏' },
  { id: 'focus', title: '沉浸宽屏', desc: '宽版心纸面 · 收起研读边栏' },
  { id: 'language', title: '双语习词', desc: '词汇面板置顶 · 语境精读专用' },
  { id: 'research', title: '上下分屏', desc: '正文居上 · 研读栏停靠底部' },
  { id: 'floating', title: '悬浮研读', desc: '研读栏脱离为自由悬浮窗' },
  { id: 'mirrored', title: '左栏研读', desc: '研读栏停靠左侧 · 正文居右' },
];

const MARGIN_TAB_LABELS: Record<MarginTab, string> = {
  extracts: '摘录与挖空',
  vocab: '语境词汇',
  note: '原子笔记侧写',
  outline: '章节目录',
};

const MARGIN_DOCK_OPTIONS: ReadonlyArray<SegmentedOption<MarginDock>> = [
  { value: 'right', label: '右侧' },
  { value: 'left', label: '左侧' },
  { value: 'bottom', label: '底部' },
  { value: 'float', label: '悬浮' },
];

const DENSITY_OPTIONS: ReadonlyArray<SegmentedOption<LayoutDensity>> = [
  { value: 'compact', label: '紧凑' },
  { value: 'comfortable', label: '舒适' },
  { value: 'relaxed', label: '舒朗' },
];

const RADIUS_OPTIONS: ReadonlyArray<SegmentedOption<SurfaceRadius>> = [
  { value: 'swiss', label: '瑞士锐角' },
  { value: 'soft', label: '柔和书页' },
];

const formatPx = (v: number) => `${v}px`;
const formatCh = (v: number) => `${v}ch`;

const PresetWireframe = memo(function PresetWireframe({ kind }: { kind: LayoutPresetId }) {
  return (
    <svg className="preset-wireframe" viewBox="0 0 64 40" width="64" height="40" aria-hidden="true">
      <rect x="1" y="1" width="62" height="38" rx="3" fill="none" stroke="currentColor" strokeOpacity="0.28" />
      {kind === 'standard' && (
        <>
          <rect x="5" y="4" width="38" height="32" rx="1.5" fill="currentColor" fillOpacity="0.09" />
          <rect x="46" y="4" width="13" height="32" rx="1.5" fill="currentColor" fillOpacity="0.22" />
        </>
      )}
      {kind === 'focus' && (
        <rect x="5" y="4" width="54" height="32" rx="1.5" fill="currentColor" fillOpacity="0.11" />
      )}
      {kind === 'language' && (
        <>
          <rect x="5" y="4" width="36" height="32" rx="1.5" fill="currentColor" fillOpacity="0.09" />
          <rect x="44" y="4" width="15" height="32" rx="1.5" fill="var(--accent)" fillOpacity="0.32" />
        </>
      )}
      {kind === 'research' && (
        <>
          <rect x="5" y="4" width="54" height="19" rx="1.5" fill="currentColor" fillOpacity="0.09" />
          <rect x="5" y="25" width="54" height="11" rx="1.5" fill="currentColor" fillOpacity="0.24" />
        </>
      )}
      {kind === 'floating' && (
        <>
          <rect x="5" y="4" width="54" height="32" rx="1.5" fill="currentColor" fillOpacity="0.08" />
          <rect x="36" y="9" width="20" height="22" rx="2" fill="var(--accent)" fillOpacity="0.32" stroke="var(--accent)" strokeWidth="0.9" />
        </>
      )}
      {kind === 'mirrored' && (
        <>
          <rect x="5" y="4" width="14" height="32" rx="1.5" fill="var(--accent)" fillOpacity="0.26" />
          <rect x="22" y="4" width="37" height="32" rx="1.5" fill="currentColor" fillOpacity="0.09" />
        </>
      )}
    </svg>
  );
});

export const WorkspaceLayoutPanel = memo(function WorkspaceLayoutPanel({
  layout,
  onUpdate,
  onReorderMarginTabs,
  onApplyPreset,
  compact = false,
  hideTypographyDuplicates = false,
}: WorkspaceLayoutPanelProps) {
  const dragMarginTabRef = useRef<MarginTab | null>(null);
  const activePreset = resolveActiveLayoutPreset(layout);

  const handleSidebarPinnedChange = useCallback(
    (checked: boolean) =>
      onUpdate({ sidebarPinned: checked, sidebarOpen: checked ? true : layout.sidebarOpen }),
    [layout.sidebarOpen, onUpdate],
  );
  const handleSidebarWidthChange = useCallback(
    (sidebarWidth: number) => onUpdate({ sidebarWidth }),
    [onUpdate],
  );
  const handleMarginDockChange = useCallback(
    (marginDock: MarginDock) => onUpdate({ marginDock, marginOpen: true }),
    [onUpdate],
  );
  const handleMarginHeightChange = useCallback(
    (marginHeight: number) => onUpdate({ marginHeight }),
    [onUpdate],
  );
  const handleMarginWidthChange = useCallback(
    (marginWidth: number) => onUpdate({ marginWidth }),
    [onUpdate],
  );
  const handleProseMeasureChange = useCallback(
    (proseMeasureCh: number) => onUpdate({ proseMeasureCh }),
    [onUpdate],
  );
  const handleDensityChange = useCallback(
    (density: LayoutDensity) => onUpdate({ density }),
    [onUpdate],
  );
  const handleRadiusChange = useCallback(
    (surfaceRadius: SurfaceRadius) => onUpdate({ surfaceRadius }),
    [onUpdate],
  );
  const handleShowDocTabsChange = useCallback(
    (showDocTabs: boolean) => onUpdate({ showDocTabs }),
    [onUpdate],
  );
  const handleSubtleScrollbarsChange = useCallback(
    (subtleScrollbars: boolean) => onUpdate({ subtleScrollbars }),
    [onUpdate],
  );

  return (
    <div className={compact ? 'customizer-body' : 'settings-stack'}>
      <section className={compact ? 'customizer-sec' : 'sys-card'}>
        {compact ? (
          <h4 className="customizer-sec-title">一键工作区预设</h4>
        ) : (
          <div className="sys-card-head">
            <h3>一键工作区预设</h3>
            <span className="sys-autosave-hint">研读栏亦支持按住标题栏拖拽停靠或悬浮</span>
          </div>
        )}
        <div className="preset-grid">
          {LAYOUT_PRESETS.map((p) => {
            const isActive = activePreset === p.id;
            return (
              <button
                key={p.id}
                type="button"
                className={`preset-card${isActive ? ' is-active' : ''}`}
                aria-pressed={isActive}
                onClick={() => onApplyPreset(p.id)}
              >
                <PresetWireframe kind={p.id} />
                <span className="preset-card-text">
                  <strong>{p.title}</strong>
                  <small>{p.desc}</small>
                </span>
              </button>
            );
          })}
        </div>
      </section>

      <section className={compact ? 'customizer-sec' : 'sys-card'}>
        {compact ? (
          <h4 className="customizer-sec-title">侧栏与研读栏停靠</h4>
        ) : (
          <div className="sys-card-head">
            <h3>侧栏与研读栏停靠</h3>
          </div>
        )}
        <div className={compact ? 'customizer-rows' : 'sys-setting-list'}>
          <div className={compact ? 'customizer-row' : 'sys-setting-row'}>
            <div className={compact ? 'customizer-row-label' : 'sys-setting-info'}>
              <strong>左侧资料库侧栏</strong>
              <small>默认折叠（⌘\ 或贴左边缘唤出），固定后可拖拽边缘调整宽度</small>
            </div>
            <div className="customizer-row-ctrl">
              <label className="switch-field">
                <span>固定停靠</span>
                <UiSwitch
                  checked={layout.sidebarPinned}
                  onCheckedChange={handleSidebarPinnedChange}
                  aria-label="固定左侧资料库侧栏"
                />
              </label>
              <Stepper
                value={layout.sidebarWidth}
                min={SIDEBAR_WIDTH_MIN}
                max={SIDEBAR_WIDTH_MAX}
                step={16}
                format={formatPx}
                label="侧栏宽度"
                onChange={handleSidebarWidthChange}
              />
            </div>
          </div>

          <div className={compact ? 'customizer-row' : 'sys-setting-row'}>
            <div className={compact ? 'customizer-row-label' : 'sys-setting-info'}>
              <strong>阅读研读栏</strong>
              <small>支持左 / 右 / 底部上下分屏，或自由悬浮在正文之上（⌘. 快速开关）</small>
            </div>
            <div className="customizer-row-ctrl">
              <UiSegmentedControl<MarginDock>
                value={layout.marginDock}
                onValueChange={handleMarginDockChange}
                aria-label="研读栏停靠位置"
                options={MARGIN_DOCK_OPTIONS}
              />
              {layout.marginDock === 'bottom' ? (
                <Stepper
                  value={layout.marginHeight}
                  min={180}
                  max={480}
                  step={20}
                  format={formatPx}
                  label="底部高度"
                  onChange={handleMarginHeightChange}
                />
              ) : (
                <Stepper
                  value={layout.marginWidth}
                  min={280}
                  max={560}
                  step={16}
                  format={formatPx}
                  label="研读栏宽度"
                  onChange={handleMarginWidthChange}
                />
              )}
            </div>
          </div>

          <div className={compact ? 'customizer-row' : 'sys-setting-row'}>
            <div className={compact ? 'customizer-row-label' : 'sys-setting-info'}>
              <strong>研读栏标签顺序</strong>
              <small>拖拽调整摘录、词汇、原子笔记与目录的排列次序</small>
            </div>
            <div className="customizer-drag-list">
              {layout.marginTabOrder.map((tabId) => (
                <div
                  key={tabId}
                  className="customizer-drag-item"
                  draggable
                  onDragStart={() => {
                    dragMarginTabRef.current = tabId;
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    const dragged = dragMarginTabRef.current;
                    if (dragged && dragged !== tabId) {
                      onReorderMarginTabs(dragged, tabId);
                    }
                  }}
                  onDragEnd={() => {
                    dragMarginTabRef.current = null;
                  }}
                >
                  <GripVertical size={13} className="drag-grip-ico" />
                  <span>{MARGIN_TAB_LABELS[tabId]}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {!hideTypographyDuplicates && (
        <section className={compact ? 'customizer-sec' : 'sys-card'}>
          {compact ? (
            <h4 className="customizer-sec-title">版式、质感与显示</h4>
          ) : (
            <div className="sys-card-head">
              <h3>版式、质感与显示</h3>
            </div>
          )}
          <div className={compact ? 'customizer-rows' : 'sys-setting-list'}>
            <div className={compact ? 'customizer-row' : 'sys-setting-row'}>
              <div className={compact ? 'customizer-row-label' : 'sys-setting-info'}>
                <strong>正文版心宽度</strong>
                <small>支持在阅读页左右边缘直接拖拽调节（默认 68ch，范围 44–180 ch）</small>
              </div>
              <Stepper
                value={layout.proseMeasureCh}
                min={PROSE_MEASURE_MIN}
                max={PROSE_MEASURE_MAX}
                step={2}
                format={formatCh}
                label="正文版心宽度"
                onChange={handleProseMeasureChange}
              />
            </div>

            <div className={compact ? 'customizer-row' : 'sys-setting-row'}>
              <div className={compact ? 'customizer-row-label' : 'sys-setting-info'}>
                <strong>界面密度与圆角</strong>
                <small>按屏幕尺寸调节行距紧凑度与几何轮廓</small>
              </div>
              <div className="customizer-row-ctrl">
                <UiSegmentedControl<LayoutDensity>
                  value={layout.density}
                  onValueChange={handleDensityChange}
                  aria-label="界面密度"
                  options={DENSITY_OPTIONS}
                />
                <UiSegmentedControl<SurfaceRadius>
                  value={layout.surfaceRadius}
                  onValueChange={handleRadiusChange}
                  aria-label="圆角风格"
                  options={RADIUS_OPTIONS}
                />
              </div>
            </div>

            <div className={compact ? 'customizer-row' : 'sys-setting-row'}>
              <div className={compact ? 'customizer-row-label' : 'sys-setting-info'}>
                <strong>界面显示开关</strong>
                <small>控制顶部多文档标签栏与隐形细滚动条</small>
              </div>
              <div className="customizer-switch-group">
                <label className="switch-field">
                  <span>文档标签</span>
                  <UiSwitch
                    checked={layout.showDocTabs}
                    onCheckedChange={handleShowDocTabsChange}
                    aria-label="显示文档标签"
                  />
                </label>
                <label className="switch-field">
                  <span>隐形滚动条</span>
                  <UiSwitch
                    checked={layout.subtleScrollbars}
                    onCheckedChange={handleSubtleScrollbarsChange}
                    aria-label="启用隐形滚动条"
                  />
                </label>
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
});
