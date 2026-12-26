import { describe, expect, it } from 'vitest';
import { createEventLog } from './eventLog';

describe('eventLog', () => {
  it('records structured allowed events with bounded ring buffer eviction', () => {
    const log = createEventLog(3);

    log.record('validation_rejection', {
      reasonCode: 'INVALID_MIME',
      extension: 'csv',
      mimeType: 'application/pdf',
      sizeBytes: 120,
    });
    log.record('preservation_duration', {
      durationMs: 42,
      sizeBytes: 120,
      deduplicated: false,
      outcome: 'saved',
    });
    log.record('checksum_failure', {
      stage: 'reconciliation',
      sizeBytes: 120,
      expectedPrefix: 'abcd1234',
      actualPrefix: 'ef567890',
    });
    log.record('retry_count', {
      retryCount: 2,
      outcome: 'succeeded',
      ruleVersion: 'v1.0.0',
    });

    const events = log.getEvents();
    expect(events).toHaveLength(3);
    expect(events.map((e) => e.type)).toEqual([
      'preservation_duration',
      'checksum_failure',
      'retry_count',
    ]);
    expect(events[0].fields.durationMs).toBe(42);
    expect(events[2].fields.retryCount).toBe(2);
  });

  it('never logs file contents, file names, or personal data keys', () => {
    const log = createEventLog(10);

    const entry = log.record('validation_rejection', {
      reasonCode: 'DISGUISED_NAME',
      extension: 'csv',
      fileName: 'secret_payroll.csv',
      originalName: 'alice_smith.exe.csv',
      content: 'ssn,email\n123-45-6789,alice@example.com',
      email: 'alice@example.com',
      phone: '+91 9876543210',
      raw: 'raw row values',
    });

    expect(entry.fields).toEqual({
      reasonCode: 'DISGUISED_NAME',
      extension: 'csv',
    });
    const serialized = JSON.stringify(entry);
    expect(serialized).not.toContain('secret_payroll');
    expect(serialized).not.toContain('alice@example.com');
    expect(serialized).not.toContain('9876543210');
    expect(serialized).not.toContain('123-45-6789');
  });

  it('redacts emails, file names, paths, phones, and long values inside allowed string fields', () => {
    const log = createEventLog(10);

    const ev1 = log.record('validation_rejection', {
      reasonCode: 'alice@example.com',
      extension: 'sales.csv',
      mimeType: 'text/csv',
    });
    expect(ev1.fields.reasonCode).toBe('[redacted]');
    expect(ev1.fields.extension).toBe('[redacted]');
    expect(ev1.fields.mimeType).toBe('text/csv');

    const ev2 = log.record('retry_count', {
      outcome: '/Users/alice/secret',
      ruleVersion: 'v1.0.0',
    });
    expect(ev2.fields.outcome).toBe('[redacted]');
    expect(ev2.fields.ruleVersion).toBe('v1.0.0');
  });

  it('returns defensive copies so external mutation cannot alter stored events', () => {
    const log = createEventLog(5);
    log.record('retry_count', { retryCount: 1, outcome: 'ok' });

    const copy = log.getEvents();
    copy[0].fields.retryCount = 999;

    expect(log.getEvents()[0].fields.retryCount).toBe(1);
    log.clear();
    expect(log.getSize()).toBe(0);
  });
});
