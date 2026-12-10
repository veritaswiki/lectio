import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  getVisibleSections,
  normalizeSystemTab,
} from '../src/features/system/settingsSearchIndex.ts';
import { computeSettingsCssVars } from '../src/features/system/useSystemSettingsSync.ts';
import type { AuthStatusPayload } from '../shared/types.ts';

function makeAuthStatus(overrides: Partial<AuthStatusPayload> = {}): AuthStatusPayload {
  return {
    auth_mode: 'off',
    authenticated: false,
    user: null,
    capabilities: { rwkv_enabled: true },
    ...overrides,
  } as AuthStatusPayload;
}

describe('src/features/system SystemView boundary & fail-closed invariants', () => {
  it('computes only finite numeric CSS custom properties from settings patches', () => {
    assert.deepEqual(computeSettingsCssVars({}), []);
    assert.deepEqual(
      computeSettingsCssVars({
        read_font_size: 18,
        read_leading: 1.75,
        ui_font_scale: 1.05,
        target_retention: 0.9,
        daily_reading_budget: 25,
      }),
      [
        ['--read-size', '18px'],
        ['--read-leading', '1.75'],
        ['--ui-scale', '1.05'],
      ],
    );
    assert.deepEqual(
      computeSettingsCssVars({
        read_font_size: Number.NaN,
        read_leading: Number.POSITIVE_INFINITY,
        ui_font_scale: Number.NEGATIVE_INFINITY,
      }),
      [],
    );
  });

  it('hides hosted account and admin sections fail-closed in Local-First and Guest-First modes', () => {
    const localIds = getVisibleSections(null).map((s) => s.id);
    assert.deepEqual(localIds, ['appearance', 'reading', 'engine', 'data']);
    assert.equal(normalizeSystemTab('account', null), 'appearance');
    assert.equal(normalizeSystemTab('admin', null), 'appearance');
    assert.equal(normalizeSystemTab('layout', null), 'reading');
    assert.equal(normalizeSystemTab('modules', null), 'data');

    const guestHosted = makeAuthStatus({
      auth_mode: 'invite',
      authenticated: false,
      user: null,
    });
    assert.deepEqual(
      getVisibleSections(guestHosted).map((s) => s.id),
      ['appearance', 'reading', 'engine', 'data'],
    );
    assert.equal(normalizeSystemTab('account', guestHosted), 'appearance');
    assert.equal(normalizeSystemTab('admin', guestHosted), 'appearance');
  });

  it('exposes account for hosted members and admin only for hosted owner admins', () => {
    assert.deepEqual(
      getVisibleSections(true, false).map((s) => s.id),
      ['appearance', 'reading', 'engine', 'data', 'account'],
    );
    assert.equal(normalizeSystemTab('account', true, false), 'account');
    assert.equal(normalizeSystemTab('admin', true, false), 'appearance');

    assert.deepEqual(
      getVisibleSections(true, true).map((s) => s.id),
      ['appearance', 'reading', 'engine', 'data', 'account', 'admin'],
    );
    assert.equal(normalizeSystemTab('admin', true, true), 'admin');
  });
});
