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
import { useBiText } from '../../lib/i18n.ts';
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
  labelZh: string;
  labelEn: string;
  metaZh: string;
  metaEn: string;
  measureCh: number;
  fontSize: number;
  leading: number;
}> = [
  { id: 'standard', labelZh: '标准精读', labelEn: 'Standard', metaZh: '18px · 行距 1.72 · 宽 68', metaEn: '18px · 1.72 · 68 ch', measureCh: 68, fontSize: 18, leading: 1.72 },
  { id: 'compact', labelZh: '紧凑阅读', labelEn: 'Compact', metaZh: '17px · 行距 1.65 · 宽 62', metaEn: '17px · 1.65 · 62 ch', measureCh: 62, fontSize: 17, leading: 1.65 },
  { id: 'wide', labelZh: '宽幅舒展', labelEn: 'Wide', metaZh: '19px · 行距 1.78 · 宽 78', metaEn: '19px · 1.78 · 78 ch', measureCh: 78, fontSize: 19, leading: 1.78 },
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
  const L = useBiText();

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
        <section className="settings-group" aria-label={L('基础外观与排版', 'Appearance & Typography')}>
          {showItem('appearance.theme') && (
            <div className={`settings-row${hitClass('appearance.theme')}`}>
              <div className="settings-row-info">
                <strong>{L('色彩主题', 'Color Theme')}</strong>
                <small>{L('石纸浅色与深海暗色，长时间阅读更舒适', 'Warm stone light and deep sea dark for calm long-form reading')}</small>
              </div>
              <div className="settings-row-ctrl">
                <UiSegmentedControl<ThemeMode>
                  value={theme}
                  onValueChange={onThemeChange}
                  aria-label={L('色彩主题', 'Color Theme')}
                  options={[
                    { value: 'auto', label: L('跟随系统', 'System') },
                    { value: 'light', label: L('石纸浅色', 'Stone Light') },
                    { value: 'dark', label: L('深海暗色', 'Deep Dark') },
                  ]}
                />
              </div>
            </div>
          )}

          {showItem('appearance.presets') && (
            <div className={`settings-row is-stack-sm${hitClass('appearance.presets')}`}>
              <div className="settings-row-info">
                <strong>{L('常用排版预设', 'Typography Presets')}</strong>
                <small>{L('一键套用字号、行距与每行宽度，省去逐项微调', 'Apply balanced font size, line height, and line measure in one click')}</small>
              </div>
              <div className="settings-preset-strip" role="group" aria-label={L('常用排版预设', 'Typography Presets')}>
                {TYPOGRAPHY_PRESETS.map((preset) => {
                  const isActive =
                    layout.proseMeasureCh === preset.measureCh &&
                    fontSize === preset.fontSize &&
                    Math.abs(leading - preset.leading) < 0.02;
                  const presetLabel = L(preset.labelZh, preset.labelEn);
                  const presetMeta = L(preset.metaZh, preset.metaEn);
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
                        toast(L(`已应用「${presetLabel}」排版预设`, `Applied "${presetLabel}" typography preset`));
                      }}
                    >
                      <strong>{presetLabel}</strong>
                      <span className="mono">{presetMeta}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {showItem('appearance.typography') && (
            <div className={`settings-row is-stack-sm${hitClass('appearance.typography')}`}>
              <div className="settings-row-info">
                <strong>{L('字号、行距与每行宽度', 'Font Size, Leading & Measure')}</strong>
                <small>{L('按习惯微调字号、行距与每行宽度', 'Fine-tune prose font size, line height, and reading width')}</small>
              </div>
              <div className="settings-stepper-trio">
                <div className="settings-stepper-cell">
                  <span className="settings-stepper-lbl">{L('字号', 'Size')}</span>
                  <Stepper
                    label={L('正文字号', 'Body font size')}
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
                  <span className="settings-stepper-lbl">{L('行距', 'Leading')}</span>
                  <Stepper
                    label={L('正文行距', 'Line height')}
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
                  <span className="settings-stepper-lbl">{L('行宽', 'Measure')}</span>
                  <Stepper
                    label={L('每行宽度', 'Line width')}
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
                <strong>{L('界面密度', 'Interface Density')}</strong>
                <small>{L('调节列表与工具栏的疏密程度', 'Adjust spacing across lists and toolbars')}</small>
              </div>
              <div className="settings-row-ctrl">
                <UiSegmentedControl<LayoutDensity>
                  value={layout.density}
                  onValueChange={(d) => onUpdateLayout({ density: d })}
                  aria-label={L('界面密度', 'Interface Density')}
                  options={[
                    { value: 'compact', label: L('紧凑', 'Compact') },
                    { value: 'comfortable', label: L('舒适', 'Comfortable') },
                    { value: 'relaxed', label: L('宽松', 'Relaxed') },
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
            <span className="settings-advanced-title">{L('高级选项', 'Advanced Options')}</span>
            <span className="settings-advanced-caption">
              {L('自定义字体、界面整体缩放与顶部文档标签栏', 'Custom fonts, UI zoom scale, and top document tabs')}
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
                  <strong>{L('界面整体缩放', 'UI Zoom Scale')}</strong>
                  <small>{L('按比例放大或缩小按钮、侧栏与面板尺寸', 'Scale buttons, sidebars, and panels proportionally')}</small>
                </div>
                <Stepper
                  label={L('界面缩放', 'UI scale')}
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
                  <strong>{L('顶部多文档标签栏', 'Top Document Tab Bar')}</strong>
                  <small>{L('默认关闭，需要同时在多篇文章间来回切换时可开启', 'Off by default; enable when switching rapidly between multiple documents')}</small>
                </div>
                <UiSwitch
                  checked={layout.showDocTabs}
                  onCheckedChange={(checked) => onUpdateLayout({ showDocTabs: checked })}
                  aria-label={L('显示顶部多文档标签栏', 'Show top document tab bar')}
                />
              </div>
            )}
          </div>
        </details>
      )}
    </div>
  );
}
