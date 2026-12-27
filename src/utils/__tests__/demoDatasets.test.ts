import { describe, expect, it } from 'vitest';
import {
  createDemoDatasetFile,
  DEMO_DATASETS,
  getDemoDatasetById,
  isDemoDatasetFileName,
} from '../demoDatasets';

describe('demoDatasets', () => {
  it('provides exactly two deterministic synthetic demo datasets', () => {
    expect(DEMO_DATASETS).toHaveLength(2);
    const ecommerce = getDemoDatasetById('ecommerce-orders');
    const hr = getDemoDatasetById('customer-hr-roster');
    expect(ecommerce?.title).toBe('E-Commerce Orders (Messy)');
    expect(hr?.title).toBe('Customer & HR Roster (Synthetic PII)');
    expect(ecommerce?.badgeText).toBe('Synthetic Demo Data');
    expect(hr?.badgeText).toBe('Synthetic Demo Data');
  });

  it('includes dirty patterns and at least two formula-injection payloads in E-Commerce Orders', () => {
    const ecommerce = getDemoDatasetById('ecommerce-orders')!;
    const csv = ecommerce.csv;

    // Duplicate order IDs
    const ord1002Matches = csv.match(/ORD-1002/g) ?? [];
    expect(ord1002Matches.length).toBeGreaterThanOrEqual(2);

    // Mixed currencies
    expect(csv).toContain('$');
    expect(csv).toContain('INR');
    expect(csv).toContain('€');

    // Mixed DMY / MDY dates
    expect(csv).toContain('13/02/2026');
    expect(csv).toContain('02/19/2026');

    // Whitespace noise & missing/null fields
    expect(csv).toContain('  New  York  ');
    expect(csv).toContain('N/A');
    expect(csv).toContain('NULL');

    // Statistical outliers
    expect(csv).toContain('99999');
    expect(csv).toContain('850000');

    // At least two spreadsheet formula-injection payloads
    expect(csv).toContain('=SUM(');
    expect(csv).toContain('+cmd|');
  });

  it('includes clearly fake PII, null tokens, aliases, and out-of-range numbers in Customer & HR Roster', () => {
    const hr = getDemoDatasetById('customer-hr-roster')!;
    const csv = hr.csv;

    // Clearly synthetic emails & 555-01xx phones
    expect(csv).toContain('@example.com');
    expect(csv).toContain('@example.org');
    expect(csv).toContain('555-0101');

    // Mixed casing
    expect(csv).toContain('aLeX rIvErA');
    expect(csv).toContain('ACTIVE');
    expect(csv).toContain('active');

    // Null tokens
    expect(csv).toContain('N/A');
    expect(csv).toContain(',-,');
    expect(csv).toContain('unknown');

    // Lookup aliases
    expect(csv).toContain('NYC');
    expect(csv).toContain('New York');
    expect(csv).toContain('SF');
    expect(csv).toContain('San Francisco');

    // Out-of-range numeric values
    expect(csv).toContain(',245,');
    expect(csv).toContain(',-3,');
    expect(csv).toContain(',-45000,');
  });

  it('creates deterministic File objects recognized by isDemoDatasetFileName', async () => {
    const fileA = createDemoDatasetFile('ecommerce-orders');
    const fileB = createDemoDatasetFile('ecommerce-orders');
    expect(fileA.name).toBe(fileB.name);
    expect(fileA.type).toContain('text/csv');
    expect(fileA.size).toBe(fileB.size);
    expect(await fileA.text()).toBe(await fileB.text());

    expect(isDemoDatasetFileName(fileA.name)).toBe(true);
    expect(isDemoDatasetFileName('DEMO_CUSTOMER_HR_ROSTER_SYNTHETIC.CSV')).toBe(true);
    expect(isDemoDatasetFileName('my_real_upload.csv')).toBe(false);
    expect(isDemoDatasetFileName(null)).toBe(false);
  });
});
