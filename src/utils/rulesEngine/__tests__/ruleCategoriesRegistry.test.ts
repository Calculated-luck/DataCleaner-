import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import {
  getCategory,
  getCategoryParamSchema,
  isCategoryCompatibleWithType,
  listCategories,
  loadCategoriesRegistry,
  migrateRegistryEnvelope,
  persistCategoriesRegistry,
  resetRegistryToDefaults,
  RULES_REGISTRY_SCHEMA_VERSION,
} from '../index';

describe('ruleCategoriesRegistry', () => {
  it('returns all 6 categories in deterministic canonical order with parameter schemas', () => {
    const categories = listCategories();
    expect(categories).toHaveLength(6);
    expect(categories.map((c) => c.id)).toEqual([
      'formatting',
      'missing_values',
      'lookup_normalization',
      'type_coercion',
      'constraints',
      'deduplication',
    ]);
    expect(categories.map((c) => c.executionPhase)).toEqual([1, 2, 3, 4, 5, 6]);

    // Returned objects are defensively cloned
    categories[0].name = 'Mutated Copy';
    expect(getCategory('formatting')?.name).toBe('Formatting & Text Cleanup');
  });

  it('provides accurate parameter schema lookup and column type compatibility', () => {
    expect(getCategory('unknown_category')).toBeNull();
    expect(getCategoryParamSchema('unknown_category')).toEqual([]);

    const formattingSchema = getCategoryParamSchema('formatting');
    expect(formattingSchema.some((p) => p.name === 'trimWhitespace' && p.type === 'boolean')).toBe(true);
    expect(formattingSchema.some((p) => p.name === 'casingMode' && p.type === 'enum')).toBe(true);

    expect(isCategoryCompatibleWithType('type_coercion', 'integer')).toBe(true);
    expect(isCategoryCompatibleWithType('type_coercion', 'email')).toBe(false);
    expect(isCategoryCompatibleWithType('lookup_normalization', 'string')).toBe(true);
    expect(isCategoryCompatibleWithType('lookup_normalization', 'integer')).toBe(false);
  });

  it('migrates partial or outdated registry envelopes safely to current schema version', () => {
    const migratedNull = migrateRegistryEnvelope(null);
    expect(migratedNull.migrated).toBe(true);
    expect(migratedNull.schemaVersion).toBe(RULES_REGISTRY_SCHEMA_VERSION);
    expect(migratedNull.categories).toHaveLength(6);

    const partial = migrateRegistryEnvelope({
      schemaVersion: 0,
      payload: [
        {
          id: 'formatting',
          defaultSeverity: 'info',
          order: 1,
        },
      ],
    });
    expect(partial.migrated).toBe(true);
    expect(partial.schemaVersion).toBe(RULES_REGISTRY_SCHEMA_VERSION);
    expect(partial.categories).toHaveLength(6);
    const fmt = partial.categories.find((c) => c.id === 'formatting');
    expect(fmt?.defaultSeverity).toBe('info');
    expect(fmt?.parameterSchemas.length).toBeGreaterThan(0);
  });

  it('persists, reloads, and resets registry cleanly in IndexedDB via fake-indexeddb', async () => {
    const idb = new IDBFactory();
    const dbName = `rules-reg-test-${Date.now()}`;

    const initial = listCategories();
    initial[0].defaultSeverity = 'info';

    const envelope = await persistCategoriesRegistry(initial, { indexedDB: idb, dbName });
    expect(envelope.schemaVersion).toBe(RULES_REGISTRY_SCHEMA_VERSION);
    expect(envelope.checksumSha256).toMatch(/^[0-9a-f]{64}$/);

    const reloaded = await loadCategoriesRegistry({ indexedDB: idb, dbName });
    expect(reloaded.find((c) => c.id === 'formatting')?.defaultSeverity).toBe('info');

    const reset = await resetRegistryToDefaults({ indexedDB: idb, dbName });
    expect(reset.find((c) => c.id === 'formatting')?.defaultSeverity).toBe('warning');
  });

  it('falls back safely when IndexedDB is unavailable', async () => {
    const envelope = await persistCategoriesRegistry(listCategories(), { indexedDB: null });
    expect(envelope.payload).toHaveLength(6);

    const loaded = await loadCategoriesRegistry({ indexedDB: null });
    expect(loaded).toHaveLength(6);

    const reset = await resetRegistryToDefaults({ indexedDB: null });
    expect(reset).toHaveLength(6);
  });
});
