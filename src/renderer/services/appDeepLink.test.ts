import { describe, expect, test } from 'vitest';

import { ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC } from '../../shared/featureFlags';
import { SettingsTabId } from '../components/settings/settingsTabs';
import { MainView } from '../types/navigation';
import { describeAppDeepLinkTarget, isAppDeepLink, parseAppDeepLink, RemoteControlDeepLink } from './appDeepLink';

describe('app deep links', () => {
  test('parses settings tabs and main views', () => {
    expect(parseAppDeepLink('luxai://settings/im')).toEqual({ kind: 'settings', tab: SettingsTabId.Im });
    expect(parseAppDeepLink('luxai://settings/email')).toEqual({ kind: 'settings', tab: SettingsTabId.Email });
    expect(parseAppDeepLink('luxai://settings/dataPrivacy')).toEqual({
      kind: 'settings',
      tab: SettingsTabId.DataPrivacy,
    });
    expect(parseAppDeepLink(' luxai://settings/desktopCompanion/ ')).toEqual({
      kind: 'settings',
      tab: SettingsTabId.DesktopCompanion,
    });
    expect(parseAppDeepLink('luxai://view/scheduledTasks')).toEqual({ kind: 'view', view: 'scheduledTasks' });
    expect(parseAppDeepLink('luxai://view/skills')).toEqual({ kind: 'view', view: 'skills' });
    expect(parseAppDeepLink('luxai://view/cowork?model=kimi-k3.2-flash')).toEqual({
      kind: 'view',
      view: MainView.Cowork,
      modelId: 'kimi-k3.2-flash',
    });
    expect(parseAppDeepLink('luxai://view/cowork/?model=preset%3Abalanced')).toEqual({
      kind: 'view',
      view: MainView.Cowork,
      modelId: 'preset:balanced',
    });
  });

  test('attaches prefillPrompt only when navigating to view/cowork', () => {
    expect(parseAppDeepLink('luxai://view/cowork', {
      prefillPrompt: '  2026年快要结束了，\n请给我写一封信吧。  ',
    })).toEqual({
      kind: 'view',
      view: MainView.Cowork,
      prefillPrompt: '2026年快要结束了，\n请给我写一封信吧。',
    });
    expect(parseAppDeepLink('luxai://view/cowork?model=kimi-k3.2-flash', {
      prefillPrompt: '介绍一下你自己',
    })).toEqual({
      kind: 'view',
      view: MainView.Cowork,
      modelId: 'kimi-k3.2-flash',
      prefillPrompt: '介绍一下你自己',
    });
    expect(parseAppDeepLink('luxai://view/experts', { prefillPrompt: 'ignored' })).toEqual({
      kind: 'view',
      view: MainView.Experts,
    });
    expect(parseAppDeepLink('luxai://settings/model', { prefillPrompt: 'ignored' })).toEqual({
      kind: 'settings',
      tab: SettingsTabId.Model,
    });
    expect(parseAppDeepLink('luxai://view/cowork', { prefillPrompt: '   ' })).toEqual({
      kind: 'view',
      view: MainView.Cowork,
    });
  });

  test('respects the release flag for phone connection and device settings links', () => {
    expect(parseAppDeepLink('luxai://settings/remoteControl')).toEqual(
      ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC ? { kind: RemoteControlDeepLink } : null,
    );
    expect(parseAppDeepLink('luxai://settings/remoteDevices')).toEqual(
      ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC ? { kind: 'settings', tab: SettingsTabId.RemoteDevices } : null,
    );
  });

  test('normalizes retired settings tabs to general while keeping email active', () => {
    expect(parseAppDeepLink('luxai://settings/email')).toEqual({ kind: 'settings', tab: 'email' });
    expect(parseAppDeepLink('luxai://settings/coworkAgentEngine')).toEqual({
      kind: 'settings',
      tab: 'general',
    });
    expect(parseAppDeepLink('luxai://settings/coworkDreaming')).toEqual({
      kind: 'settings',
      tab: 'general',
    });
  });

  test('rejects web urls, auth callbacks and unknown targets', () => {
    expect(parseAppDeepLink('https://lobsterai.youdao.com/#/pricing')).toBeNull();
    expect(parseAppDeepLink('luxai://auth/callback?code=abc')).toBeNull();
    expect(parseAppDeepLink('luxai://settings/billing')).toBeNull();
    expect(parseAppDeepLink('luxai://view/unknown')).toBeNull();
    expect(parseAppDeepLink('luxai://settings/im?x=1')).toBeNull();
    expect(parseAppDeepLink('luxai://view/cowork?')).toBeNull();
    expect(parseAppDeepLink('luxai://view/cowork?model=')).toBeNull();
    expect(parseAppDeepLink('luxai://view/cowork?model=kimi&x=1')).toBeNull();
    expect(parseAppDeepLink('luxai://view/cowork?model=kimi&model=deepseek')).toBeNull();
    expect(parseAppDeepLink('luxai://view/cowork?prompt=hello')).toBeNull();
    expect(parseAppDeepLink('luxai://view/cowork?model=bad+space')).toBeNull();
    expect(parseAppDeepLink('luxai://view/cowork?model=kimi#frag')).toBeNull();
    expect(parseAppDeepLink('luxai://view/skills?model=kimi-k3.2-flash')).toBeNull();
  });

  test('names a destination the way the app labels it', () => {
    const translate = (key: string) => `<${key}>`;
    expect(describeAppDeepLinkTarget({ kind: 'view', view: MainView.Experts }, translate)).toBe('<expertPlaza>');
    expect(describeAppDeepLinkTarget({ kind: 'view', view: MainView.Connectors }, translate)).toBe('<connectors>');
    expect(describeAppDeepLinkTarget({ kind: 'settings', tab: SettingsTabId.DesktopCompanion }, translate))
      .toBe('<settings> · <desktopCompanionTitle>');
    expect(describeAppDeepLinkTarget({ kind: 'settings', tab: SettingsTabId.Email }, translate))
      .toBe('<settings> · <emailTab>');
    expect(describeAppDeepLinkTarget({ kind: 'settings', tab: SettingsTabId.DataPrivacy }, translate))
      .toBe('<settings> · <dataPrivacyTab>');
  });

  test('every main view a link can open has a name', () => {
    const translate = (key: string) => key;
    for (const view of Object.values(MainView)) {
      expect(describeAppDeepLinkTarget({ kind: 'view', view }, translate)).toMatch(/^[A-Za-z]+$/);
    }
  });

  test('recognises the scheme so unknown in-app links are never opened externally', () => {
    expect(isAppDeepLink('luxai://view/future')).toBe(true);
    expect(isAppDeepLink('LuxAI://settings/im')).toBe(true);
    expect(isAppDeepLink('https://example.com')).toBe(false);
  });
});

