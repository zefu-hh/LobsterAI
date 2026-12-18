import { describe, expect, test } from 'vitest';

import { MediaType } from './defaultPolicy';
import {
  createDefaultLocalMediaModels,
  listLocalMediaEntries,
  type LocalMediaModelEntry,
  parseLocalMediaModels,
  resolveLocalMediaEntry,
} from './localModels';

const imageEntry = (overrides: Partial<LocalMediaModelEntry> = {}): LocalMediaModelEntry => ({
  id: 'img',
  label: 'Image',
  provider: 'volcengine-ark',
  mediaType: MediaType.Image,
  modelId: 'doubao-seedream-5-5-260628',
  baseUrl: 'https://ark.example/api/v3',
  apiKey: 'key',
  enabled: true,
  ...overrides,
});

const videoEntry = (overrides: Partial<LocalMediaModelEntry> = {}): LocalMediaModelEntry => ({
  id: 'vid',
  label: 'Video',
  provider: 'volcengine-ark',
  mediaType: MediaType.Video,
  modelId: 'doubao-seedance-1-0-pro-250528',
  baseUrl: 'https://ark.example/api/v3',
  apiKey: 'key',
  enabled: true,
  ...overrides,
});

describe('local media model configuration', () => {
  test('defaults expose image and video models that need a key before use', () => {
    const config = createDefaultLocalMediaModels();
    expect(config.schemaVersion).toBe(1);
    expect(listLocalMediaEntries(config, MediaType.Image).length).toBeGreaterThan(0);
    expect(listLocalMediaEntries(config, MediaType.Video).length).toBeGreaterThan(0);
    expect(resolveLocalMediaEntry(config, MediaType.Image)).toBeUndefined();
  });

  test('an enabled entry with a key becomes usable', () => {
    const config = parseLocalMediaModels({
      schemaVersion: 1,
      imageModelId: 'img',
      models: [imageEntry()],
    });
    expect(resolveLocalMediaEntry(config, MediaType.Image)?.id).toBe('img');
  });

  test('disabled entries and entries without a key are skipped', () => {
    const config = parseLocalMediaModels({
      schemaVersion: 1,
      models: [imageEntry({ id: 'off', enabled: false }), imageEntry({ id: 'nokey', apiKey: '' })],
    });
    expect(resolveLocalMediaEntry(config, MediaType.Image)).toBeUndefined();
  });

  test('an explicit preferred id wins over the stored selection', () => {
    const config = parseLocalMediaModels({
      schemaVersion: 1,
      imageModelId: 'a',
      models: [imageEntry({ id: 'a' }), imageEntry({ id: 'b' })],
    });
    expect(resolveLocalMediaEntry(config, MediaType.Image)?.id).toBe('a');
    expect(resolveLocalMediaEntry(config, MediaType.Image, 'b')?.id).toBe('b');
    expect(resolveLocalMediaEntry(config, MediaType.Image, 'missing')?.id).toBe('a');
  });

  test('image and video selections stay independent', () => {
    const config = parseLocalMediaModels({
      schemaVersion: 1,
      imageModelId: 'vid',
      videoModelId: 'img',
      models: [imageEntry(), videoEntry()],
    });
    expect(resolveLocalMediaEntry(config, MediaType.Image)?.id).toBe('img');
    expect(resolveLocalMediaEntry(config, MediaType.Video)?.id).toBe('vid');
  });

  test('damaged stored values fall back to the defaults', () => {
    for (const value of [null, undefined, 'text', [], { schemaVersion: 2 }, { schemaVersion: 1, models: [] }]) {
      const config = parseLocalMediaModels(value);
      expect(config.schemaVersion).toBe(1);
      expect(config.models.length).toBeGreaterThan(0);
    }
  });

  test('parsing keeps supported extra params and drops the rest', () => {
    const config = parseLocalMediaModels({
      schemaVersion: 1,
      models: [imageEntry({ extraParams: { steps: 4, on: true, bad: null as unknown as string } })],
    });
    expect(config.models[0].extraParams).toEqual({ steps: 4, on: true });
  });
});
