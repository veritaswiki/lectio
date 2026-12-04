import { ChevronRight } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import type {
  CustomFontItem,
  ReadFontFamily,
  ThemeMode,
  WorkspaceSnapshot,
} from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import {
  PROSE_MEASURE_MAX,
  PROSE_MEASURE_MIN,
  type LayoutConfig,
  type LayoutDensity,
} from '../../app/useLayoutConfig.ts';
import { UiSegmentedControl, UiSwitch } from '../../ui/Primitives.tsx';
import { Stepper } from '../../ui/Stepper.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';
import { CustomFontLibrarySection, FontSettingsSection } from './FontSettingsSection.tsx';
import type { SettingsNumericPatch, SettingsSearchContext } from './settingsSearchIndex.ts';

export interface AppearanceSettingsPanelProps {
  telemetry: WorkspaceSnapshot['telemetry'];
  theme: ThemeMode;
  onThemeChange: (theme: ThemeMode) => void;
  readFontFamily: ReadFontFamily;
  readFontCustomFamily: string;
  customFonts: CustomFontItem[];
  onReadFontFamilyChange: (family: ReadFontFamily, customFamily?: string) => Promise<void>;
  onRefreshCustomFonts?: () => Promise<CustomFontItem[]>;
  layout: LayoutConfig;
  onUpdateLayout: (patch: Partial<LayoutConfig>) => void;
  onQueueSettingsPatch: (patch: SettingsNumericPatch) => void;
  search: SettingsSearchContext;
  groupBanner?: ReactNode;
  toast: ToastFn;
}

const TYPOGRAPHY_PRESETS: ReadonlyArray<{
  id: 'standard' | 'compact' | 'wide';
  label: string;
  meta: string;
  measureCh: number;
  fontSize: number;
  leading: number;
}> = [
  {
    id: 'standard',
    label: '标准精读',
    meta: '18px · 行距 1.72 · 宽 68',
    measureCh: 68,
    fontSize: 18,
    leading: 1.72,
  },
  {
    id: 'compact',
    label: '紧凑阅读',
    meta: '17px · 行距 1.65 · 宽 62',
    measureCh: 62,
    fontSize: 17,
    leading: 1.65,
  },
  {
    id: 'wide',
    label: '宽幅舒展',
    meta: '19px · 行距 1.78 · 宽 78',
    measureCh: 78,
    fontSize: 19,
    leading: 1.78,
  },
];

export function AppearanceSettingsPanel({
  telemetry,
  theme,
  onThemeChange,
  readFontFamily,
  readFontCustomFamily,
  customFonts,
  onReadFontFamilyChange,
  onRefreshCustomFonts,
  layout,
  onUpdateLayout,
  onQueueSettingsPatch,
  search,
  groupBanner,
  toast,
}: AppearanceSettingsPanelProps) {
  const { isSearching, matchedIds, showItem, hitClass } = search;

  const [appearanceAdvOpen, setAppearanceAdvOpen] = useState(() => readFontFamily === 'custom');
  const [fontSize, setFontSize] = useState(() => Math.round(telemetry.read_font_size));
  const [leading, setLeading] = useState(() => Number(telemetry.read_leading.toFixed(2)));
  const [uiScalePct, setUiScalePct] = useState(() => Math.round(telemetry.ui_font_scale * 100));

  useEffect(() => {
    if (readFontFamily === 'custom') {
      setAppearanceAdvOpen(true);
    }
  }, [readFontFamily]);

  useEffect(() => {
    setFontSize(Math.round(telemetry.read_font_size));
    setLeading(Number(telemetry.read_leading.toFixed(2)));
    setUiScalePct(Math.round(telemetry.ui_font_scale * 100));
  }, [telemetry.read_font_size, telemetry.read_leading, telemetry.ui_font_scale]);

  const handleRefreshFontsFallback = useCallback(async (): Promise<CustomFontItem[]> => {
    if (onRefreshCustomFonts) return onRefreshCustomFonts();
    const res = await api.listFonts();
    return res.fonts;
  }, [onRefreshCustomFonts]);

  const appearanceHasAdvMatch =
    matchedIds.has('appearance.customFonts') ||
    matchedIds.has('appearance.uiScale') ||
    matchedIds.has('appearance.docTabs');

  const showBasic =
    showItem('appearance.theme') ||
    showItem('appearance.presets') ||
    showItem('appearance.typography') ||
    showItem('appearance.density') ||
    showItem('appearance.font');
  const showAdvanced = !isSearching || appearanceHasAdvMatch;

  return (
    <div className="settings-stack">
      {groupBanner}

      {showBasic && (
        <section className="settings-group" aria-label="基础外观与排版">
          {showItem('appearance.theme') && (
            <div className={`settings-row${hitClass('appearance.theme')}`}>
              <div className="settings-row-info">
                <strong>色彩主题</strong>
                <small>石纸浅色与深海暗色，长时间阅读更舒适</small>
              </div>
              <div className="settings-row-ctrl">
                <UiSegmentedControl<ThemeMode>
                  value={theme}
                  onValueChange={onThemeChange}
                  aria-label="色彩主题"
                  options={[
                    { value: 'auto', label: '跟随系统' },
                    { value: 'light', label: '石纸浅色' },
                    { value: 'dark', label: '深海暗色' },
                  ]}
                />
              </div>
            </div>
          )}

          {showItem('appearance.presets') && (
            <div className={`settings-row is-stack-sm${hitClass('appearance.presets')}`}>
              <div className="settings-row-info">
                <strong>常用排版预设</strong>
                <small>一键套用字号、行距与每行宽度，省去逐项微调</small>
              </div>
              <div className="settings-preset-strip" role="group" aria-label="常用排版预设">
                {TYPOGRAPHY_PRESETS.map((preset) => {
                  const isActive =
                    layout.proseMeasureCh === preset.measureCh &&
                    fontSize === preset.fontSize &&
                    Math.abs(leading - preset.leading) < 0.02;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      aria-pressed={isActive}
                      className={`settings-preset-btn${isActive ? ' is-active' : ''}`}
                      onClick={() => {
                        setFontSize(preset.fontSize);
                        setLeading(preset.leading);
                        onUpdateLayout({ proseMeasureCh: preset.measureCh });
                        onQueueSettingsPatch({
                          read_font_size: preset.fontSize,
                          read_leading: preset.leading,
                        });
                        toast(`已应用「${preset.label}」排版预设`);
                      }}
                    >
                      <strong>{preset.label}</strong>
                      <span className="mono">{preset.meta}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {showItem('appearance.typography') && (
            <div className={`settings-row is-stack-sm${hitClass('appearance.typography')}`}>
              <div className="settings-row-info">
                <strong>字号、行距与每行宽度</strong>
                <small>按习惯微调字号、行距与每行宽度</small>
              </div>
              <div className="settings-stepper-trio">
                <div className="settings-stepper-cell">
                  <span className="settings-stepper-lbl">字号</span>
                  <Stepper
                    label="正文字号"
                    value={fontSize}
                    min={15}
                    max={24}
                    step={1}
                    format={(v) => `${v} px`}
                    onChange={(v) => {
                      setFontSize(v);
                      onQueueSettingsPatch({ read_font_size: v });
                    }}
                  />
                </div>
                <div className="settings-stepper-cell">
                  <span className="settings-stepper-lbl">行距</span>
                  <Stepper
                    label="正文行距"
                    value={leading}
                    min={1.5}
                    max={2.2}
                    step={0.05}
                    format={(v) => v.toFixed(2)}
                    onChange={(v) => {
                      const next = Number(v.toFixed(2));
                      setLeading(next);
                      onQueueSettingsPatch({ read_leading: next });
                    }}
                  />
                </div>
                <div className="settings-stepper-cell">
                  <span className="settings-stepper-lbl">行宽</span>
                  <Stepper
                    label="每行宽度"
                    value={layout.proseMeasureCh}
                    min={PROSE_MEASURE_MIN}
                    max={PROSE_MEASURE_MAX}
                    step={2}
                    format={(v) => `${v} ch`}
                    onChange={(v) => onUpdateLayout({ proseMeasureCh: v })}
                  />
                </div>
              </div>
            </div>
          )}

          {showItem('appearance.density') && (
            <div className={`settings-row${hitClass('appearance.density')}`}>
              <div className="settings-row-info">
                <strong>界面密度</strong>
                <small>调节列表与工具栏的疏密程度</small>
              </div>
              <div className="settings-row-ctrl">
                <UiSegmentedControl<LayoutDensity>
                  value={layout.density}
                  onValueChange={(d) => onUpdateLayout({ density: d })}
                  aria-label="界面密度"
                  options={[
                    { value: 'compact', label: '紧凑' },
                    { value: 'comfortable', label: '舒适' },
                    { value: 'relaxed', label: '宽松' },
                  ]}
                />
              </div>
            </div>
          )}

          {showItem('appearance.font') && (
            <div className={hitClass('appearance.font')}>
              <FontSettingsSection
                readFontFamily={readFontFamily}
                readFontCustomFamily={readFontCustomFamily}
                customFonts={customFonts}
                fontSize={fontSize}
                leading={leading}
                measureCh={layout.proseMeasureCh}
                onChangeFont={onReadFontFamilyChange}
                onRefreshCustomFonts={handleRefreshFontsFallback}
                showUploads={false}
                onRequestExpandUploads={() => setAppearanceAdvOpen(true)}
                toast={toast}
              />
            </div>
          )}
        </section>
      )}

      {showAdvanced && (
        <details
          className="settings-advanced"
          open={isSearching ? appearanceHasAdvMatch : appearanceAdvOpen}
          onToggle={(e) => {
            if (!isSearching) setAppearanceAdvOpen(e.currentTarget.open);
          }}
        >
          <summary className="settings-advanced-summary">
            <ChevronRight size={15} strokeWidth={1.75} className="settings-advanced-chevron" />
            <span className="settings-advanced-title">高级选项</span>
            <span className="settings-advanced-caption">
              自定义字体、界面整体缩放与顶部文档标签栏
            </span>
          </summary>

          <div className="settings-advanced-body">
            {showItem('appearance.customFonts') && (
              <div className={hitClass('appearance.customFonts')}>
                <CustomFontLibrarySection
                  readFontFamily={readFontFamily}
                  readFontCustomFamily={readFontCustomFamily}
                  customFonts={customFonts}
                  onChangeFont={onReadFontFamilyChange}
                  onRefreshCustomFonts={handleRefreshFontsFallback}
                  toast={toast}
                />
              </div>
            )}

            {showItem('appearance.uiScale') && (
              <div className={`settings-row${hitClass('appearance.uiScale')}`}>
                <div className="settings-row-info">
                  <strong>界面整体缩放</strong>
                  <small>按比例放大或缩小按钮、侧栏与面板尺寸</small>
                </div>
                <Stepper
                  label="界面缩放"
                  value={uiScalePct}
                  min={85}
                  max={140}
                  step={5}
                  format={(v) => `${v}%`}
                  onChange={(v) => {
                    setUiScalePct(v);
                    onQueueSettingsPatch({ ui_font_scale: Number((v / 100).toFixed(2)) });
                  }}
                />
              </div>
            )}

            {showItem('appearance.docTabs') && (
              <div className={`settings-row${hitClass('appearance.docTabs')}`}>
                <div className="settings-row-info">
                  <strong>顶部多文档标签栏</strong>
                  <small>默认关闭，需要同时在多篇文章间来回切换时可开启</small>
                </div>
                <UiSwitch
                  checked={layout.showDocTabs}
                  onCheckedChange={(checked) => onUpdateLayout({ showDocTabs: checked })}
                  aria-label="显示顶部多文档标签栏"
                />
              </div>
            )}
          </div>
        </details>
      )}
    </div>
  );
}
