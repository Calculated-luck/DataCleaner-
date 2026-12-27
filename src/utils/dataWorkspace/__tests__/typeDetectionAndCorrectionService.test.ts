import { describe, expect, it } from 'vitest';
import {
  detectAndPlanTypeCorrections,
  executePlannedTypeCorrections,
  type DataWorkspaceDatasetRef,
  type ReadAuthContext,
} from '../index';

function auth(tenantId = 'tenant-type'): ReadAuthContext {
  return {
    tenantId,
    actorId: 'analyst-type',
    roles: ['analyst'],
    permissions: ['dataset:read'],
  };
}

describe('Semantic Type Detection & Correction Planning Service', () => {
  it('detects all 11 semantic types accurately and handles mixed types & ambiguous dates without local timezone leaks', async () => {
    const rawRows = [
      {
        sourceRow: 1,
        values: {
          int_col: '10',
          float_col: '10.25',
          price_col: '$25.50',
          flag_col: 'yes',
          date_col: '04/05/2025',
          ts_col: '2025-01-10T08:00:00Z',
          email_col: 'alice@example.com',
          phone_col: '+1-415-555-0101',
          url_col: 'https://example.com/a',
          tier_col: 'gold',
          mixed_col: '100',
          notes_col: 'Customer signed onboarding form alpha.',
        },
      },
      {
        sourceRow: 2,
        values: {
          int_col: '20',
          float_col: '20.5',
          price_col: '100',
          flag_col: 'no',
          date_col: '2025-02-01',
          ts_col: '2025-01-11T09:30:00Z',
          email_col: 'bob@example.com',
          phone_col: '+1-415-555-0102',
          url_col: 'https://example.com/b',
          tier_col: 'silver',
          mixed_col: '$25.50',
          notes_col: 'Escalated onboarding verification ticket beta.',
        },
      },
      {
        sourceRow: 3,
        values: {
          int_col: '30',
          float_col: '30.75',
          price_col: 'pending',
          flag_col: 'true',
          date_col: '12/11/2025',
          ts_col: '2025-01-12T10:45:00Z',
          email_col: 'carol@example.com',
          phone_col: '+1-415-555-0103',
          url_col: 'https://example.com/c',
          tier_col: 'gold',
          mixed_col: 'N/A',
          notes_col: 'Reviewed contract clause gamma and approved.',
        },
      },
      {
        sourceRow: 4,
        values: {
          int_col: '40',
          float_col: '40.1',
          price_col: '$40.00',
          flag_col: 'false',
          date_col: '2025-03-15',
          ts_col: '2025-01-13T11:15:00Z',
          email_col: 'dave@example.com',
          phone_col: '+1-415-555-0104',
          url_col: 'https://example.com/d',
          tier_col: 'silver',
          mixed_col: 'pending',
          notes_col: 'Completed regional billing sync check delta.',
        },
      },
    ];

    const datasetRef: DataWorkspaceDatasetRef = {
      tenantId: 'tenant-type',
      datasetId: 'ds-type-1',
      checksumSha256: 'typesha256',
      headers: [
        'int_col',
        'float_col',
        'price_col',
        'flag_col',
        'date_col',
        'ts_col',
        'email_col',
        'phone_col',
        'url_col',
        'tier_col',
        'mixed_col',
        'notes_col',
      ],
      rawRows,
    };

    const report = await detectAndPlanTypeCorrections(datasetRef, {
      authContext: auth(),
      failurePolicy: 'quarantine',
    });

    const byCol = new Map(report.detections.map((d) => [d.columnName, d]));
    expect(byCol.get('int_col')?.detectedType).toBe('integer');
    expect(byCol.get('float_col')?.detectedType).toBe('float');
    expect(byCol.get('price_col')?.detectedType).toBe('currency');
    expect(byCol.get('flag_col')?.detectedType).toBe('boolean');
    expect(byCol.get('date_col')?.detectedType).toBe('iso_date');
    expect(byCol.get('ts_col')?.detectedType).toBe('iso_datetime');
    expect(byCol.get('email_col')?.detectedType).toBe('email');
    expect(byCol.get('phone_col')?.detectedType).toBe('phone');
    expect(byCol.get('url_col')?.detectedType).toBe('url');
    expect(byCol.get('tier_col')?.detectedType).toBe('enum');
    expect(byCol.get('notes_col')?.detectedType).toBe('string');

    // Mixed column ["100", "$25.50", "N/A", "pending"] calibration
    const mixed = byCol.get('mixed_col')!;
    expect(mixed.detectedType).toBe('currency');
    expect(mixed.conflictCount).toBe(1);
    expect(mixed.confidence).toBeLessThan(0.8);
    expect(mixed.competingCandidates.length).toBeGreaterThanOrEqual(2);
    expect(mixed.conflictingSamples[0].maskedValue).toBe('pending');

    // Ambiguous date uses strict_reject & explicit UTC offset 'Z'
    const datePlan = report.planItems.find((p) => p.columnName === 'date_col')!;
    expect(byCol.get('date_col')?.ambiguousDateDetected).toBe(true);
    expect(datePlan.conversionSpec.dateOrder).toBe('strict_reject');
    expect(datePlan.conversionSpec.defaultSourceOffset).toBe('Z');
    expect(datePlan.validation.isValid).toBe(true);

    // Non-destructive previewHook
    const preview = await datePlan.previewHook();
    expect(preview.sampledRowCount).toBe(4);
    expect(rawRows[0].values.date_col).toBe('04/05/2025'); // untouched
  });

  it('requires explicit approval to execute plans and blocks unapproved execution fail-closed', async () => {
    const datasetRef: DataWorkspaceDatasetRef = {
      tenantId: 'tenant-type',
      checksumSha256: 'execsha256',
      headers: ['amt', 'flag'],
      rawRows: [
        { sourceRow: 1, values: { amt: '$12.50', flag: 'yes' } },
        { sourceRow: 2, values: { amt: 'bad', flag: 'no' } },
      ],
    };

    const plan = await detectAndPlanTypeCorrections(datasetRef, { authContext: auth() });
    const currencyPlan = plan.planItems.filter((p) => p.columnName === 'amt');

    await expect(
      executePlannedTypeCorrections(datasetRef, currencyPlan, {
        authContext: auth(),
        explicitlyApproved: false,
      })
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED_ACCESS' });

    const execRes = await executePlannedTypeCorrections(datasetRef, currencyPlan, {
      authContext: auth(),
      explicitlyApproved: true,
      errorPolicy: 'quarantine',
    });
    expect(execRes.status).toBe('completed');
    expect(execRes.cleanedRows.some((r) => r.values.amt === '12.50')).toBe(true);
    expect(execRes.quarantinedCount).toBe(1);
    expect(datasetRef.rawRows![0].values.amt).toBe('$12.50'); // raw input immutable
  });
});
