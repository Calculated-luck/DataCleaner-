/**
 * Quarantine Triage Engine for CleanData.
 * Groups quarantined rows by failure reason, supports safe inline repair,
 * re-admission to cleaned (approved_override), or drop (excluded),
 * with audit logging and exact row-count reconciliation.
 */

import type { ProcessedRow, ColumnSchemaRule, AuditEvent } from '../types/pipeline';
import { validateSingleRowValues } from './pipelineEngine';
import { redactValue } from './rulesEngine';

export interface QuarantineGroup {
  reasonCode: string;
  label: string;
  count: number;
  sourceRows: number[];
  sampleMaskedValues: Array<{ sourceRow: number; column: string; rawValue: string }>;
}

export type TriageDecisionAction = 'readmit' | 'drop' | 'repair_and_readmit';

export interface TriageResult {
  updatedRows: ProcessedRow[];
  auditEvents: AuditEvent[];
  reconciledCounts: {
    total: number;
    cleaned: number;
    quarantined: number;
    excluded: number;
    override: number;
  };
}

export function groupQuarantinedRows(
  processedRows: readonly ProcessedRow[]
): QuarantineGroup[] {
  const map = new Map<string, { count: number; rows: number[]; samples: Array<{ sourceRow: number; column: string; rawValue: string }> }>();

  for (const row of processedRows) {
    if (row.status !== 'quarantined') continue;
    const codes = row.reasonCodes.length > 0 ? row.reasonCodes : ['UNKNOWN_ISSUE'];
    for (const code of codes) {
      const entry = map.get(code) ?? { count: 0, rows: [], samples: [] };
      entry.count += 1;
      if (!entry.rows.includes(row.sourceRow)) {
        entry.rows.push(row.sourceRow);
      }
      for (const issue of row.issues) {
        if (issue.code === code || codes.length === 1) {
          const raw = row.originalValues[issue.column] ?? '';
          if (entry.samples.length < 6) {
            entry.samples.push({
              sourceRow: row.sourceRow,
              column: issue.column,
              rawValue: redactValue(raw, issue.column).value,
            });
          }
        }
      }
      map.set(code, entry);
    }
  }

  const groups: QuarantineGroup[] = [];
  for (const [code, val] of map.entries()) {
    groups.push({
      reasonCode: code,
      label: code.replace(/_/g, ' '),
      count: val.count,
      sourceRows: val.rows,
      sampleMaskedValues: val.samples,
    });
  }

  return groups.sort((a, b) => b.count - a.count);
}

export interface TriageRowUpdateOptions {
  processedRows: readonly ProcessedRow[];
  sourceRow: number;
  action: TriageDecisionAction;
  repairedValues?: Record<string, string>;
  schema?: readonly ColumnSchemaRule[];
  actor?: string;
  nowIso?: string;
}

export function applyQuarantineTriageAction(
  options: TriageRowUpdateOptions
): { result: TriageResult; error?: string } {
  const { processedRows, sourceRow, action, repairedValues, schema = [] } = options;
  const now = options.nowIso ?? new Date().toISOString();
  const actor = options.actor ?? 'human-review';

  const targetIdx = processedRows.findIndex((r) => r.sourceRow === sourceRow);
  if (targetIdx === -1) {
    return {
      result: {
        updatedRows: [...processedRows],
        auditEvents: [],
        reconciledCounts: computeReconciledCounts(processedRows),
      },
      error: `Row #${sourceRow} not found in dataset.`,
    };
  }

  const target = processedRows[targetIdx];
  const updatedRows = [...processedRows];
  const newAuditEvents: AuditEvent[] = [];

  if (action === 'drop') {
    updatedRows[targetIdx] = {
      ...target,
      status: 'excluded',
      humanDecision: {
        action: 'exclude',
        note: 'Confirmed drop from quarantine workbench',
        timestamp: now,
        previousValues: { ...target.cleanedValues },
      },
    };
    newAuditEvents.push({
      id: `AUDIT-TRIAGE-DROP-${Date.now()}-${sourceRow}`,
      timestamp: now,
      sourceRow,
      column: '*',
      ruleId: 'RULE_QUARANTINE_TRIAGE',
      ruleVersion: 'v1.0.0',
      actor: actor as AuditEvent['actor'],
      action: 'HUMAN_EXCLUDE',
      beforeValue: 'quarantined',
      afterValue: 'excluded',
      reason: 'User confirmed drop from quarantine workbench',
      statusAfter: 'excluded',
    });
  } else if (action === 'readmit') {
    updatedRows[targetIdx] = {
      ...target,
      status: 'approved_override',
      humanDecision: {
        action: 'keep_as_is',
        note: 'Re-admitted to cleaned output from quarantine workbench',
        timestamp: now,
        previousValues: { ...target.cleanedValues },
      },
    };
    newAuditEvents.push({
      id: `AUDIT-TRIAGE-READMIT-${Date.now()}-${sourceRow}`,
      timestamp: now,
      sourceRow,
      column: '*',
      ruleId: 'RULE_QUARANTINE_TRIAGE',
      ruleVersion: 'v1.0.0',
      actor: actor as AuditEvent['actor'],
      action: 'HUMAN_KEEP',
      beforeValue: 'quarantined',
      afterValue: 'approved_override',
      reason: 'User re-admitted quarantined row as approved override',
      statusAfter: 'approved_override',
    });
  } else if (action === 'repair_and_readmit') {
    if (!repairedValues) {
      return {
        result: {
          updatedRows: [...processedRows],
          auditEvents: [],
          reconciledCounts: computeReconciledCounts(processedRows),
        },
        error: 'Repaired values are required for repair and re-admission.',
      };
    }

    // Validate repaired row values against schema rules
    const mergedValues = { ...target.cleanedValues, ...repairedValues };
    const headers = Object.keys(mergedValues);
    const issues = validateSingleRowValues(headers, mergedValues, schema as any, {
      version: 'v1.0.0',
      label: '',
      trimWhitespace: true,
      normalizeNullTokens: true,
      normalizeTextCasing: false,
      parseUnambiguousDates: true,
      dateDisambiguation: 'strict_quarantine',
      deduplicateExactRows: false,
      quarantineDuplicateKeys: false,
      primaryKeyColumn: '',
      autoFixOcrDigits: false,
      quarantineOutOfRange: true,
      quarantineMissingRequired: true,
      quarantineMissingOptional: false,
      detectOutliersIqr: false,
    });
    const invalidIssues = issues.filter((i) => i.severity === 'invalid');

    if (invalidIssues.length > 0) {
      const errMsgs = invalidIssues.map((i) => `${i.column}: ${i.message}`).join(' · ');
      return {
        result: {
          updatedRows: [...processedRows],
          auditEvents: [],
          reconciledCounts: computeReconciledCounts(processedRows),
        },
        error: `Repaired row does not meet schema requirements: ${errMsgs}`,
      };
    }

    updatedRows[targetIdx] = {
      ...target,
      status: 'approved_override',
      cleanedValues: mergedValues,
      issues: [],
      reasonCodes: [],
      humanDecision: {
        action: 'correct',
        note: 'Inline repaired and re-admitted from quarantine workbench',
        timestamp: now,
        previousValues: { ...target.cleanedValues },
      },
    };

    for (const [col, val] of Object.entries(repairedValues)) {
      const before = target.cleanedValues[col] ?? target.originalValues[col] ?? '';
      if (before !== val) {
        newAuditEvents.push({
          id: `AUDIT-TRIAGE-REPAIR-${Date.now()}-${sourceRow}-${col}`,
          timestamp: now,
          sourceRow,
          column: col,
          ruleId: 'RULE_QUARANTINE_TRIAGE',
          ruleVersion: 'v1.0.0',
          actor: actor as AuditEvent['actor'],
          action: 'HUMAN_CORRECT',
          beforeValue: redactValue(before, col).value,
          afterValue: redactValue(val, col).value,
          reason: 'Inline repair and re-admission from quarantine workbench',
          statusAfter: 'approved_override',
        });
      }
    }
  }

  return {
    result: {
      updatedRows,
      auditEvents: newAuditEvents,
      reconciledCounts: computeReconciledCounts(updatedRows),
    },
  };
}

export function computeReconciledCounts(rows: readonly ProcessedRow[]) {
  let cleaned = 0;
  let override = 0;
  let quarantined = 0;
  let excluded = 0;

  for (const r of rows) {
    if (r.status === 'cleaned') cleaned++;
    else if (r.status === 'approved_override') override++;
    else if (r.status === 'quarantined') quarantined++;
    else if (r.status === 'excluded') excluded++;
  }

  return {
    total: rows.length,
    cleaned,
    override,
    quarantined,
    excluded,
  };
}
