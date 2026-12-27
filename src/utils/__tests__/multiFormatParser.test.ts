import { describe, expect, it } from 'vitest';
import {
  flattenJsonObject,
  parseJsonArrayText,
  parseNdjsonText,
  parseTsvText,
} from '../multiFormatParser';
import { parseUploadedFileBuffer } from '../fileParser';

describe('multiFormatParser', () => {
  describe('TSV parsing', () => {
    it('parses tab-delimited rows with quoted tabs, escaped quotes, and embedded newlines', () => {
      const tsv = [
        'id\tname\tnote\tcity',
        '1\tAsha\t"Line 1\nLine 2 with ""quotes""\tand tab"\tIndore',
        '2\tRohan\tSimple note\tBhopal',
        '',
      ].join('\r\n');

      const result = parseTsvText(tsv);
      expect(result.error).toBeUndefined();
      expect(result.headers).toEqual(['id', 'name', 'note', 'city']);
      expect(result.rows).toHaveLength(2);
      expect(result.rows[0].sourceRow).toBe(1);
      expect(result.rows[0].values.note).toBe('Line 1\nLine 2 with "quotes"\tand tab');
      expect(result.rows[1].sourceRow).toBe(2);
      expect(result.rows[1].values.city).toBe('Bhopal');
    });

    it('normalizes blank and duplicate headers identically to CSV/XLSX', () => {
      const tsv = 'city\t\tcity\nPune\t10\tIndore\n';
      const result = parseTsvText(tsv);
      expect(result.headers).toEqual(['city', 'column_2', 'city_2']);
      expect(result.rows[0].values).toEqual({
        city: 'Pune',
        column_2: '10',
        city_2: 'Indore',
      });
    });

    it('reports unclosed quoted field as a fatal structural error', () => {
      const tsv = 'id\tnote\n1\t"unclosed quote\n';
      const result = parseTsvText(tsv);
      expect(result.error).toMatch(/Unclosed quoted field/i);
      expect(result.rows).toHaveLength(0);
    });
  });

  describe('JSON array parsing & flattening', () => {
    it('flattens nested objects deterministically with dot-paths and enforces depth cap', () => {
      const deep = {
        id: 101,
        meta: {
          region: 'West',
          location: {
            city: 'Pune',
            coords: { lat: 18.5, lng: 73.8 },
          },
        },
        tags: ['a', 'b'],
      };

      const shallow = flattenJsonObject(deep, { maxDepth: 1 });
      expect(shallow.truncated).toBe(true);
      expect(shallow.flattened['id']).toBe('101');
      expect(shallow.flattened['meta.region']).toBe('West');
      expect(shallow.flattened['meta.location']).toBe('{"city":"Pune","coords":{"lat":18.5,"lng":73.8}}');
      expect(shallow.flattened['tags']).toBe('["a","b"]');
    });

    it('parses a JSON array of nested objects into deterministic 1-based rows', () => {
      const json = JSON.stringify([
        { id: 1, user: { name: 'Asha', city: 'Indore' } },
        { id: 2, user: { name: 'Vikram', city: 'Pune' }, extra: true },
      ]);

      const result = parseJsonArrayText(json);
      expect(result.error).toBeUndefined();
      expect(result.headers).toEqual(['id', 'user.city', 'user.name', 'extra']);
      expect(result.rows).toHaveLength(2);
      expect(result.rows[0].sourceRow).toBe(1);
      expect(result.rows[0].values['user.city']).toBe('Indore');
      expect(result.rows[0].values['extra']).toBe('');
      expect(result.rows[1].sourceRow).toBe(2);
      expect(result.rows[1].values['extra']).toBe('true');
    });

    it('rejects non-array JSON and invalid JSON syntax', () => {
      expect(parseJsonArrayText('{"a": 1}').error).toMatch(/top-level array/i);
      expect(parseJsonArrayText('{bad json').error).toMatch(/Invalid JSON syntax/i);
      expect(parseJsonArrayText('[]').error).toMatch(/empty/i);
    });
  });

  describe('NDJSON parsing & malformed line reporting', () => {
    it('parses valid lines and reports malformed lines with 1-based line numbers', () => {
      const ndjson = [
        '{"id":1,"city":"Indore"}',
        '{broken json line',
        '{"id":2,"meta":{"city":"Bhopal"}}',
        '[1,2,3]',
        '',
      ].join('\n');

      const result = parseNdjsonText(ndjson);
      expect(result.error).toBeUndefined();
      expect(result.rows).toHaveLength(2);
      expect(result.rows[0].values.city).toBe('Indore');
      expect(result.rows[1].values['meta.city']).toBe('Bhopal');
      expect(result.lineErrors).toHaveLength(2);
      expect(result.lineErrors[0].line).toBe(2);
      expect(result.lineErrors[1].line).toBe(4);
      expect(result.lineErrors[1].message).toMatch(/Expected JSON object/i);
    });

    it('fails cleanly when every line is malformed', () => {
      const ndjson = '{bad1\n{bad2\n';
      const result = parseNdjsonText(ndjson);
      expect(result.error).toMatch(/no valid object records/i);
      expect(result.lineErrors).toHaveLength(2);
    });
  });

  describe('parseUploadedFileBuffer integration', () => {
    it('parses .ndjson buffer with validation checks, SHA-256 hash, and warning metadata', async () => {
      const text = '{"id":1,"city":"Pune"}\n{oops\n{"id":2,"city":"Indore"}\n';
      const bytes = new TextEncoder().encode(text);
      const parsed = await parseUploadedFileBuffer(bytes.buffer, {
        name: 'records.ndjson',
        size: bytes.byteLength,
        type: 'application/x-ndjson',
      });

      expect(parsed.validation.valid).toBe(true);
      expect(parsed.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(parsed.rows).toHaveLength(2);
      expect(parsed.lineErrors).toHaveLength(1);
      expect(parsed.parseWarnings?.[0]).toMatch(/Skipped 1 malformed line/i);
    });
  });
});
