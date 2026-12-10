import { RefreshCw, Search, Trash2, Upload } from 'lucide-react';
import { type CSSProperties, useMemo, useRef, useState } from 'react';
import type { CustomFontItem, ReadFontFamily } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import {
  CURATED_SYSTEM_FONTS,
  detectLocalSystemFonts,
  ensureWenKaiLoaded,
  registerCustomFonts,
} from '../../lib/fontLoader.ts';
import { useBiText, useUiLocale } from '../../lib/i18n.ts';
import { ConfirmDialog } from '../../ui/Dialog.tsx';
import { errorMessage, fmtBytes } from '../../ui/Formatters.ts';
import { UiSegmentedControl } from '../../ui/Primitives.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';

export interface FontSettingsSectionProps {
  readFontFamily: ReadFontFamily;
  readFontCustomFamily: string;
  customFonts: CustomFontItem[];
  fontSize: number;
  leading: number;
  measureCh: number;
  onChangeFont: (family: ReadFontFamily, customFamily?: string) => Promise<void>;
  onRefreshCustomFonts: () => Promise<CustomFontItem[]>;
  /** When false, omits the upload library block (rendered inside Appearance Advanced disclosure). */
  showUploads?: boolean;
  /** Optional callback triggered when user selects 'custom' so parent can expand the Advanced upload panel. */
  onRequestExpandUploads?: () => void;
  toast: ToastFn;
}

export interface CustomFontLibrarySectionProps {
  readFontFamily: ReadFontFamily;
  readFontCustomFamily: string;
  customFonts: CustomFontItem[];
  onChangeFont: (family: ReadFontFamily, customFamily?: string) => Promise<void>;
  onRefreshCustomFonts: () => Promise<CustomFontItem[]>;
  toast: ToastFn;
}

const FONT_PRESET_DESCRIPTIONS: Record<ReadFontFamily, { zh: string; en: string }> = {
  serif: { zh: '思源宋体与 Source Serif 4 搭配，适合长文精读', en: 'Source Serif 4 paired with Noto Serif SC for deep reading' },
  sans: { zh: '苹方黑体与现代无衬线搭配，干净利落', en: 'Clean modern sans-serif for crisp scanning' },
  wenkai: { zh: '霞鹜文楷，温润舒适的开源楷书字体', en: 'LXGW WenKai open-source calligraphic serif' },
  system: { zh: '使用电脑里已安装的任意中英文字体', en: 'Use any local font installed on your computer' },
  custom: { zh: '使用自己上传的字体文件（支持 .woff2 / .woff / .ttf / .otf）', en: 'Use your own uploaded font files (.woff2 / .woff / .ttf / .otf)' },
};

export function CustomFontLibrarySection({
  readFontFamily,
  readFontCustomFamily,
  customFonts,
  onChangeFont,
  onRefreshCustomFonts,
  toast,
}: CustomFontLibrarySectionProps) {
  const L = useBiText();
  const [uploading, setUploading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CustomFontItem | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  const handleUploadFile = async (file: File) => {
    if (uploading) return;
    setUploading(true);
    try {
      const uploaded = await api.uploadFont(file);
      registerCustomFonts([uploaded]);
      await onRefreshCustomFonts();
      await onChangeFont('custom', uploaded.family);
      toast(`已上传并应用字体「${uploaded.name}」`);
    } catch (err: unknown) {
      toast(errorMessage(err, '上传字体失败'), true);
    } finally {
      setUploading(false);
    }
  };

  const handleDeleteFont = async (font: CustomFontItem) => {
    if (deletingId) return;
    setDeletingId(font.id);
    try {
      await api.deleteFont(font.id);
      const nextFonts = await onRefreshCustomFonts();
      if (readFontFamily === 'custom' && readFontCustomFamily === font.family) {
        if (nextFonts[0]) {
          await onChangeFont('custom', nextFonts[0].family);
        } else {
          await onChangeFont('serif', '');
        }
      }
      toast(`已删除自定义字体「${font.name}」`);
    } catch (err: unknown) {
      toast(errorMessage(err, '删除字体失败'), true);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="settings-subblock" aria-label={L('自定义字体', 'Custom Fonts')}>
      <div className="settings-row is-compact">
        <div className="settings-row-info">
          <strong>{L('自定义字体', 'Custom Fonts')}</strong>
          <small>
            {L('上传字体文件后保存在本地，支持 .woff2 / .woff / .ttf / .otf', 'Upload local font files (.woff2 / .woff / .ttf / .otf)')}
            {customFonts.length > 0 ? L(` · 已上传 ${customFonts.length} 个`, ` · ${customFonts.length} uploaded`) : ''}
          </small>
        </div>
        <div className="settings-row-ctrl">
          <input
            ref={uploadInputRef}
            type="file"
            accept=".woff2,.woff,.ttf,.otf"
            className="sr-only"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void handleUploadFile(file);
              event.target.value = '';
            }}
          />
          <button
            type="button"
            className="btn btn-sm btn-solid"
            disabled={uploading}
            onClick={() => uploadInputRef.current?.click()}
          >
            <Upload size={13} strokeWidth={1.75} />
            <span>{uploading ? L('上传中…', 'Uploading…') : L('上传字体文件', 'Upload Font')}</span>
          </button>
        </div>
      </div>

      {customFonts.length === 0 ? (
        <p className="settings-muted-note">
          {L('还没有上传自定义字体。点击右侧「上传字体文件」导入后，即可设为阅读正文字体。', 'No custom fonts uploaded yet. Click "Upload Font" to import a font file.')}
        </p>
      ) : (
        <div className="settings-flat-list">
          {customFonts.map((font) => {
            const isApplied =
              readFontFamily === 'custom' && readFontCustomFamily === font.family;
            return (
              <div
                key={font.id}
                className={`settings-flat-item${isApplied ? ' is-active' : ''}`}
              >
                <div className="settings-flat-item-main">
                  <strong>{font.name}</strong>
                  <span className="mono settings-inline-meta">
                    {font.format.toUpperCase()} · {fmtBytes(font.bytes)} · {font.file_name}
                  </span>
                </div>
                <div className="settings-flat-item-actions">
                  <button
                    type="button"
                    className={isApplied ? 'btn btn-sm btn-solid' : 'btn btn-sm'}
                    disabled={isApplied || deletingId === font.id}
                    onClick={() => void onChangeFont('custom', font.family)}
                  >
                    {isApplied ? L('使用中', 'Active') : L('应用', 'Apply')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    disabled={deletingId === font.id}
                    onClick={() => setDeleteTarget(font)}
                    aria-label={L(`删除字体 ${font.name}`, `Delete font ${font.name}`)}
                  >
                    <Trash2 size={12} strokeWidth={1.75} />
                    <span>{L('删除', 'Delete')}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={L('删除自定义字体', 'Delete Custom Font')}
        message={
          deleteTarget ? (
            <>
              {L('确定永久删除自定义字体「', 'Permanently delete custom font "')}<strong>{deleteTarget.name}</strong>{L('」吗？删除后无法恢复，对应字体文件也会一并移除。', '"? This cannot be undone and removes the uploaded file.')}
            </>
          ) : null
        }
        confirmLabel={L('永久删除', 'Delete')}
        danger
        onConfirm={async () => {
          if (deleteTarget) await handleDeleteFont(deleteTarget);
        }}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}

export function FontSettingsSection({
  readFontFamily,
  readFontCustomFamily,
  customFonts,
  fontSize,
  leading,
  measureCh,
  onChangeFont,
  onRefreshCustomFonts,
  showUploads = true,
  onRequestExpandUploads,
  toast,
}: FontSettingsSectionProps) {
  const locale = useUiLocale();
  const isEn = locale === 'en';
  const L = useBiText();
  const [systemDraft, setSystemDraft] = useState(readFontCustomFamily || 'PingFang SC');
  const [localFonts, setLocalFonts] = useState<string[]>([]);
  const [localFilter, setLocalFilter] = useState('');
  const [scanningLocal, setScanningLocal] = useState(false);
  const [localHint, setLocalHint] = useState<string | null>(null);

  const filteredLocalFonts = useMemo(() => {
    const clean = localFilter.trim().toLowerCase();
    if (!clean) return localFonts.slice(0, 60);
    return localFonts.filter((name) => name.toLowerCase().includes(clean)).slice(0, 60);
  }, [localFilter, localFonts]);

  const activeFontSummary = useMemo(() => {
    if (readFontFamily === 'serif') return isEn ? 'Serif' : '衬线体';
    if (readFontFamily === 'sans') return isEn ? 'Sans' : '无衬线';
    if (readFontFamily === 'wenkai') return isEn ? 'WenKai' : '霞鹜文楷';
    if (readFontFamily === 'system') {
      return isEn
        ? `System · ${readFontCustomFamily || 'Default Sans'}`
        : `系统字体 · ${readFontCustomFamily || '默认无衬线'}`;
    }
    return isEn
      ? `Custom · ${readFontCustomFamily || customFonts[0]?.name || 'None'}`
      : `自定义字体 · ${readFontCustomFamily || customFonts[0]?.name || '未上传'}`;
  }, [customFonts, isEn, readFontCustomFamily, readFontFamily]);

  const handleSelectPreset = async (preset: ReadFontFamily) => {
    if (preset === 'wenkai') {
      ensureWenKaiLoaded();
      await onChangeFont('wenkai');
      return;
    }
    if (preset === 'system') {
      const target = readFontCustomFamily.trim() || systemDraft.trim() || 'PingFang SC';
      setSystemDraft(target);
      await onChangeFont('system', target);
      return;
    }
    if (preset === 'custom') {
      onRequestExpandUploads?.();
      const preferred =
        customFonts.find((item) => item.family === readFontCustomFamily)?.family ??
        customFonts[0]?.family ??
        '';
      await onChangeFont('custom', preferred);
      return;
    }
    await onChangeFont(preset);
  };

  const handleScanLocalFonts = async () => {
    if (scanningLocal) return;
    setScanningLocal(true);
    setLocalHint(null);
    try {
      const res = await detectLocalSystemFonts();
      if (res.families.length > 0) {
        setLocalFonts(res.families);
        toast(`已找到 ${res.families.length} 个本机字体`);
      } else if (res.error) {
        setLocalHint(res.error);
      }
    } finally {
      setScanningLocal(false);
    }
  };

  return (
    <div className="settings-font-block" aria-label={L('阅读字体与实时预览', 'Reading Font & Live Preview')}>
      <div className="settings-row">
        <div className="settings-row-info">
          <strong>{L('阅读字体', 'Reading Font')}</strong>
          <small>{isEn ? FONT_PRESET_DESCRIPTIONS[readFontFamily].en : FONT_PRESET_DESCRIPTIONS[readFontFamily].zh}</small>
        </div>
        <div className="settings-row-ctrl">
          <UiSegmentedControl<ReadFontFamily>
            value={readFontFamily}
            onValueChange={(next) => void handleSelectPreset(next)}
            aria-label={L('选择阅读正文字体', 'Select reading font')}
            options={[
              { value: 'serif', label: L('衬线', 'Serif') },
              { value: 'sans', label: L('无衬线', 'Sans') },
              { value: 'wenkai', label: L('霞鹜文楷', 'WenKai') },
              { value: 'system', label: L('系统', 'System') },
              {
                value: 'custom',
                label: customFonts.length > 0 ? `${L('自定义', 'Custom')} (${customFonts.length})` : L('自定义', 'Custom'),
              },
            ]}
          />
        </div>
      </div>

      {readFontFamily === 'system' && (
        <div className="settings-subblock">
          <div className="settings-subblock-head">
            <div>
              <strong>{L('电脑已安装字体', 'Installed System Fonts')}</strong>
              <small>{L('点击下方推荐字体立即预览，或扫描电脑里已安装的字体', 'Pick a curated font below or scan local fonts on your device')}</small>
            </div>
            <button
              type="button"
              className="btn btn-sm"
              disabled={scanningLocal}
              onClick={() => void handleScanLocalFonts()}
            >
              <RefreshCw size={12} strokeWidth={1.75} className={scanningLocal ? 'spin' : ''} />
              <span>{scanningLocal ? L('扫描中…', 'Scanning…') : L('扫描本机字体', 'Scan Local Fonts')}</span>
            </button>
          </div>

          <div className="font-custom-input-row">
            <input
              type="text"
              className="text-in"
              placeholder={L('输入系统字体名称，例如 PingFang SC、Georgia、宋体…', 'Enter font family name, e.g. Georgia, Charter, Inter…')}
              value={systemDraft}
              aria-label={L('输入系统字体名称', 'System font family name')}
              onChange={(event) => setSystemDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && systemDraft.trim()) {
                  event.preventDefault();
                  void onChangeFont('system', systemDraft.trim());
                }
              }}
            />
            <button
              type="button"
              className="btn btn-solid"
              disabled={!systemDraft.trim()}
              onClick={() => void onChangeFont('system', systemDraft.trim())}
            >
              {L('应用字体', 'Apply Font')}
            </button>
          </div>

          <div className="font-chip-grid" aria-label={L('精选系统阅读字体', 'Curated system fonts')}>
            {CURATED_SYSTEM_FONTS.map((item) => {
              const selected =
                readFontFamily === 'system' &&
                readFontCustomFamily.toLowerCase() === item.family.toLowerCase();
              return (
                <button
                  key={item.family}
                  type="button"
                  className={`font-chip${selected ? ' is-active' : ''}`}
                  onClick={() => {
                    setSystemDraft(item.family);
                    void onChangeFont('system', item.family);
                  }}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          {localHint && <p className="settings-muted-note">{localHint}</p>}

          {localFonts.length > 0 && (
            <div className="font-local-results">
              <div className="font-local-search">
                <Search size={13} strokeWidth={1.75} aria-hidden="true" />
                <input
                  type="search"
                  className="text-in"
                  placeholder={L(`在 ${localFonts.length} 个已扫描本机字体中筛选…`, `Filter ${localFonts.length} scanned local fonts…`)}
                  value={localFilter}
                  onChange={(event) => setLocalFilter(event.target.value)}
                />
              </div>
              <div className="font-chip-grid is-dense">
                {filteredLocalFonts.map((family) => {
                  const selected =
                    readFontFamily === 'system' &&
                    readFontCustomFamily.toLowerCase() === family.toLowerCase();
                  return (
                    <button
                      key={family}
                      type="button"
                      className={`font-chip${selected ? ' is-active' : ''}`}
                      onClick={() => {
                        setSystemDraft(family);
                        void onChangeFont('system', family);
                      }}
                    >
                      {family}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {readFontFamily === 'custom' && !showUploads && (
        <p className="settings-muted-note">
          {customFonts.length === 0
            ? L('还没有上传自定义字体，已在下方「高级选项」展开上传区域。', 'No custom fonts yet. Upload controls are expanded in Advanced Options below.')
            : L(
                `当前使用自定义字体「${readFontCustomFamily || customFonts[0]?.name}」，可在下方「高级选项」中切换或继续上传。`,
                `Using custom font "${readFontCustomFamily || customFonts[0]?.name}". Manage uploads in Advanced Options below.`,
              )}
        </p>
      )}

      {showUploads && (
        <CustomFontLibrarySection
          readFontFamily={readFontFamily}
          readFontCustomFamily={readFontCustomFamily}
          customFonts={customFonts}
          onChangeFont={onChangeFont}
          onRefreshCustomFonts={onRefreshCustomFonts}
          toast={toast}
        />
      )}

      <div
        className="sys-preview-paper font-live-preview"
        style={
          {
            '--read-preview-size': `${fontSize}px`,
            '--read-preview-leading': String(leading),
          } as CSSProperties
        }
      >
        <div
          className="font-live-preview-bar"
          style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, marginBottom: 8, fontSize: 12, color: 'var(--ink-3)' }}
        >
          <span>{L('中英文实时预览', 'Live Reading Preview')}</span>
          <span className="mono">
            {activeFontSummary} · {fontSize}px · {L(`行距 ${leading.toFixed(2)}`, `leading ${leading.toFixed(2)}`)} · {L(`宽 ${measureCh} ch`, `${measureCh} ch`)}
          </span>
        </div>
        <div
          className="sys-preview-prose"
          style={{ fontFamily: 'var(--font-reading, var(--font-serif))' }}
        >
          {!isEn && (
            <p>
              安静柔和的石纸底色，让阅读、查词与做笔记自然衔接；每一次停留、标记与摘录，都会沉淀为经久不忘的记忆线索。
            </p>
          )}
          <p>
            Lectio pairs comfortable book typography with smart memory scheduling, keeping{' '}
            <span className="extract-hl">comprehension</span> calm and recall effortless.
          </p>
          {isEn && (
            <p>
              Highlight passages, distill atomic notes, and review cloze cards in one quiet, local-first workspace.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
