import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ReadFontFamily } from '../shared/types.ts';
import {
  filterLocalFonts,
  FONT_PRESET_DESCRIPTIONS,
  formatActiveFontSummary,
  isSystemFontSelected,
  resolveFontAfterDelete,
  resolvePresetTarget,
} from '../src/features/system/fontSettingsUtils.ts';

const ALL_PRESETS: ReadonlyArray<ReadFontFamily> = ['serif', 'sans', 'wenkai', 'system', 'custom'];

describe('fontSettingsUtils hardening', () => {
  it('defines non-empty zh and en descriptions for all 5 presets', () => {
    assert.deepEqual(Object.keys(FONT_PRESET_DESCRIPTIONS).sort(), [...ALL_PRESETS].sort());
    for (const preset of ALL_PRESETS) {
      assert.ok(FONT_PRESET_DESCRIPTIONS[preset].zh.trim().length > 0);
      assert.ok(FONT_PRESET_DESCRIPTIONS[preset].en.trim().length > 0);
    }
  });

  it('filters local fonts case-insensitively with cap and whitespace trimming', () => {
    const large = Array.from({ length: 120 }, (_, i) => `Font_${String(i).padStart(3, '0')}`);
    assert.equal(filterLocalFonts(large, '').length, 60);
    assert.equal(filterLocalFonts(large, '   ').length, 60);
    assert.equal(filterLocalFonts(large, '', 5).length, 5);
    assert.equal(filterLocalFonts(large, '', 0).length, 0);

    const fonts = ['PingFang SC', 'PINGFANG TC', 'SF Mono', '思源宋体'];
    assert.deepEqual(filterLocalFonts(fonts, '  pingfang '), ['PingFang SC', 'PINGFANG TC']);
    assert.deepEqual(filterLocalFonts(fonts, 'MONO'), ['SF Mono']);
    assert.deepEqual(filterLocalFonts(fonts, '宋体'), ['思源宋体']);
    assert.deepEqual(filterLocalFonts(fonts, 'missing'), []);
  });

  it('formats active font summary across all presets in zh and en', () => {
    const customs = [{ name: 'LXGW WenKai' }];
    assert.equal(formatActiveFontSummary('serif', '', customs, true), 'Serif');
    assert.equal(formatActiveFontSummary('serif', '', customs, false), '衬线体');
    assert.equal(formatActiveFontSummary('sans', '', customs, true), 'Sans');
    assert.equal(formatActiveFontSummary('wenkai', '', customs, false), '霞鹜文楷');
    assert.equal(formatActiveFontSummary('system', 'Georgia', customs, true), 'System · Georgia');
    assert.equal(formatActiveFontSummary('system', '', customs, false), '系统字体 · 默认无衬线');
    assert.equal(formatActiveFontSummary('custom', 'MyFont', customs, true), 'Custom · MyFont');
    assert.equal(formatActiveFontSummary('custom', '', customs, true), 'Custom · LXGW WenKai');
    assert.equal(formatActiveFontSummary('custom', '', [], true), 'Custom · None');
    assert.equal(formatActiveFontSummary('custom', '', [], false), '自定义字体 · 未上传');
  });

  it('resolves preset targets and post-delete fallbacks deterministically', () => {
    const customs = [{ family: 'CustomA' }, { family: 'CustomB' }];
    assert.deepEqual(resolvePresetTarget('serif', 'Menlo', 'Georgia', customs), { family: 'serif' });
    assert.deepEqual(resolvePresetTarget('system', ' Menlo ', 'Georgia', customs), {
      family: 'system',
      customFamily: 'Menlo',
    });
    assert.deepEqual(resolvePresetTarget('system', '  ', ' Georgia ', customs), {
      family: 'system',
      customFamily: 'Georgia',
    });
    assert.deepEqual(resolvePresetTarget('system', '', '', customs), {
      family: 'system',
      customFamily: 'PingFang SC',
    });
    assert.deepEqual(resolvePresetTarget('custom', 'CustomB', '', customs), {
      family: 'custom',
      customFamily: 'CustomB',
    });
    assert.deepEqual(resolvePresetTarget('custom', 'Other', '', customs), {
      family: 'custom',
      customFamily: 'CustomA',
    });
    assert.deepEqual(resolvePresetTarget('custom', '', '', []), {
      family: 'custom',
      customFamily: '',
    });

    assert.equal(resolveFontAfterDelete('serif', 'CustomA', 'CustomA', []), null);
    assert.equal(resolveFontAfterDelete('custom', 'CustomA', 'CustomB', customs), null);
    assert.deepEqual(resolveFontAfterDelete('custom', 'CustomA', 'CustomA', [{ family: 'CustomB' }]), {
      family: 'custom',
      customFamily: 'CustomB',
    });
    assert.deepEqual(resolveFontAfterDelete('custom', 'CustomA', 'CustomA', []), {
      family: 'serif',
      customFamily: '',
    });
  });

  it('checks system font selection case-insensitively only in system mode', () => {
    assert.equal(isSystemFontSelected('system', 'PingFang SC', 'pingfang sc'), true);
    assert.equal(isSystemFontSelected('system', '  Menlo ', 'MENLO'), true);
    assert.equal(isSystemFontSelected('system', 'PingFang SC', 'Helvetica'), false);
    assert.equal(isSystemFontSelected('system', '', 'PingFang SC'), false);
    assert.equal(isSystemFontSelected('serif', 'PingFang SC', 'PingFang SC'), false);
  });
});
