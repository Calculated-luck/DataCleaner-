import type { PreservedDataset, RawRow } from '../../types/pipeline';
import { computeSha256FromBuffer, computeSha256FromText } from '../hash';
import { createIdempotencyLedger } from './idempotencyLedger';
import type {
  AnomalyRecord,
  DroppedRowRecord,
  DuplicateGroupAudit,
  ImputationRecord,
} from './executors/types';
import { dispatchRuleExecutor, requiresFullSliceExecution } from './executors';
import type {
  QuarantinedExecutionRecord,
  RuleExecutionTelemetry,
  SafeExecutionContext,
  SafeExecutionResult,
  SkippedExecutionRecord,
} from './phase2Types';
import { redactDiagnosticMessage, redactValue } from './piiRedactor';
import { createRuleAuditLogger } from './ruleAuditLogger';
import { buildExecutionPlan, buildScopeKey } from './ruleConfigService';
import { validateRuleSet } from './ruleValidator';
import type { RuleConfig } from './types';

export type SafeDatasetInput =
  | PreservedDataset
  | {
      rows: readonly RawRow[];
      headers?: readonly string[];
      sha256?: string;
      checksumSha256?: string;
      rawCsvText?: string;
      fileName?: string;
    };

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function deepCloneAndFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return Object.freeze(value.map((v) => deepCloneAndFreeze(v))) as unknown as T;
  }
  const obj: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    obj[k] = deepCloneAndFreeze(v);
  }
  return Object.freeze(obj) as T;
}

function cloneRows(rows: readonly RawRow[]): RawRow[] {
  return rows.map((r) => ({
    sourceRow: r.sourceRow,
    values: r?.values && typeof r.values === 'object' ? { ...r.values } : {},
  }));
}

function estimateRowsBytes(rows: readonly RawRow[]): number {
  let bytes = 0;
  for (const r of rows) {
    bytes += 32;
    if (r?.values) {
      for (const [k, v] of Object.entries(r.values)) {
        bytes += (k.length + String(v ?? '').length) * 2 + 16;
      }
    }
  }
  return bytes;
}

function extractDatasetChecksum(datasetRef: SafeDatasetInput): string {
  const explicit =
    'checksumSha256' in datasetRef && typeof datasetRef.checksumSha256 === 'string'
      ? datasetRef.checksumSha256.trim()
      : '';
  if (explicit) return explicit;
  return typeof datasetRef?.sha256 === 'string' ? datasetRef.sha256.trim() : '';
}

/**
 * Controlled, atomic Safe Rule Execution Engine for CleanData.
 *
 * Safety & Determinism Invariants:
 * 1. Verifies dataset/preserved original SHA-256 checksums before and after execution.
 * 2. Deep-clones and freezes input rows to guarantee zero mutation of preserved data.
 * 3. Executes strictly pre-validated, enabled rules in topological + priority order.
 * 4. Enforces idempotency, batching, memory estimates, row caps, timeouts, and AbortSignal.
 * 5. Commits outputs atomically and rolls back staged buffers cleanly on any failure.
 */
export async function executeRulesSafely(
  datasetRef: SafeDatasetInput,
  runContext: SafeExecutionContext
): Promise<SafeExecutionResult> {
  const startedMs = nowMs();
  const nowIsoFn = runContext.nowIso ?? (() => new Date().toISOString());
  const errorPolicy = runContext.errorPolicy ?? 'quarantine';
  const skipScope = runContext.skipScope ?? 'row';
  const persistence = runContext.persistence ?? {};
  const auditLogger =
    runContext.auditLogger ??
    createRuleAuditLogger({
      indexedDB: persistence.indexedDB,
      logger: persistence.logger,
      redactionPolicy: runContext.redactionPolicy,
      nowIso: nowIsoFn,
    });
  const ledger =
    runContext.ledger ??
    createIdempotencyLedger({
      indexedDB: persistence.indexedDB,
      dbName: persistence.dbName,
      nowIso: nowIsoFn,
    });

  const auditEventIds: string[] = [];
  const rawRows = Array.isArray(datasetRef?.rows) ? datasetRef.rows : [];
  const maxRows = Math.max(0, Math.floor(runContext.maxRows ?? rawRows.length));
  const batchSize = Math.max(1, Math.floor(runContext.batchSize ?? 100));
  const timeoutMs = Math.max(0, runContext.timeoutMs ?? 10_000);
  const perRuleTimeoutMs = Math.max(0, runContext.perRuleTimeoutMs ?? timeoutMs);
  const maxQuarantineRows = Math.max(1, Math.floor(runContext.maxQuarantineRows ?? 5000));
  const maxEstimatedBytes = Math.max(1024, Math.floor(runContext.maxEstimatedBytes ?? 32 * 1024 * 1024));

  const suppliedChecksum = extractDatasetChecksum(datasetRef);
  const initialPreservedHash = runContext.preservedFileBytes
    ? await computeSha256FromBuffer(runContext.preservedFileBytes)
    : '';
  const effectiveChecksum =
    suppliedChecksum ||
    initialPreservedHash ||
    (await computeSha256FromText(JSON.stringify(rawRows)));

  const ruleSetVersion = runContext.ruleSetVersion?.trim() || 'v1.0.0';
  const targetScope = runContext.scope;
  const targetScopeKey = targetScope ? buildScopeKey(targetScope) : undefined;

  // 1. Pre-flight preserved file checksum verification
  let preservedFileVerified = true;
  if (runContext.preservedFileBytes && suppliedChecksum) {
    preservedFileVerified =
      initialPreservedHash.toLowerCase() === suppliedChecksum.toLowerCase();
  } else if (
    typeof datasetRef.rawCsvText === 'string' &&
    datasetRef.rawCsvText.length > 0 &&
    /^[0-9a-f]{64}$/i.test(suppliedChecksum)
  ) {
    const csvDigest = await computeSha256FromText(datasetRef.rawCsvText);
    preservedFileVerified = csvDigest.toLowerCase() === suppliedChecksum.toLowerCase();
  }

  // 2. Filter strictly to enabled rules for active scope & run pre-flight validateRuleSet
  const enabledRules: RuleConfig[] = runContext.rules.filter((r) => {
    if (!r.enabled) return false;
    if (targetScopeKey) {
      return buildScopeKey(r.scope) === targetScopeKey;
    }
    return true;
  });

  const validationSummary = validateRuleSet(enabledRules, runContext.schemaContext);
  const idempotencyKey = await ledger.deriveIdempotencyKey({
    checksumSha256: effectiveChecksum,
    ruleSetVersion,
    ruleConfigs: enabledRules,
    scope: targetScope,
    errorPolicy,
    skipScope,
  });
  const runId = `exec-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

  if (!preservedFileVerified) {
    const ev = await auditLogger.recordAuditEvent({
      eventType: 'run_rollback',
      scope: targetScope,
      runId,
      idempotencyKey,
      severity: 'error',
      message: 'Pre-flight checksum verification failed for preserved original dataset.',
    });
    auditEventIds.push(ev.auditId);
    return {
      runId,
      idempotencyKey,
      replayed: false,
      ruleSetVersion,
      checksumSha256: effectiveChecksum,
      preservedFileVerified: false,
      errorPolicy,
      status: 'failed',
      rolledBack: true,
      totalInputRows: rawRows.length,
      evaluatedRows: 0,
      cleanedRowsCount: 0,
      quarantinedCount: 0,
      skippedCount: 0,
      totalModifiedCells: 0,
      totalDurationMs: Math.round((nowMs() - startedMs) * 100) / 100,
      cleanedRows: [],
      quarantinedRecords: [],
      skippedRecords: [],
      telemetry: [],
      validationSummary,
      auditEventIds,
      errorMessageRedacted: 'Preserved original file checksum verification failed.',
    };
  }

  if (!validationSummary.canExecute) {
    const ev = await auditLogger.recordAuditEvent({
      eventType: 'validation_rejection',
      scope: targetScope,
      runId,
      idempotencyKey,
      severity: 'error',
      message: `Execution blocked: ${validationSummary.errors.length} validation error(s) in enabled rules.`,
      metadata: {
        errorCount: validationSummary.errors.length,
        warningCount: validationSummary.warnings.length,
      },
    });
    auditEventIds.push(ev.auditId);
    return {
      runId,
      idempotencyKey,
      replayed: false,
      ruleSetVersion,
      checksumSha256: effectiveChecksum,
      preservedFileVerified,
      errorPolicy,
      status: 'validation_rejected',
      rolledBack: false,
      totalInputRows: rawRows.length,
      evaluatedRows: 0,
      cleanedRowsCount: 0,
      quarantinedCount: 0,
      skippedCount: 0,
      totalModifiedCells: 0,
      totalDurationMs: Math.round((nowMs() - startedMs) * 100) / 100,
      cleanedRows: [],
      quarantinedRecords: [],
      skippedRecords: [],
      telemetry: [],
      validationSummary,
      auditEventIds,
      errorMessageRedacted: `Pre-run validation failed with ${validationSummary.errors.length} error(s).`,
    };
  }

  // 3. Acquire idempotency slot
  const slot = await ledger.acquireRunSlot({
    idempotencyKey,
    runId,
    checksumSha256: effectiveChecksum,
    ruleSetVersion,
    scopeKey: targetScopeKey ?? buildScopeKey(targetScope),
    errorPolicy,
    lockTtlMs: runContext.lockTtlMs,
  });

  if (slot.action === 'replay' && slot.entry.summary) {
    const ev = await auditLogger.recordAuditEvent({
      eventType: 'idempotent_replay',
      scope: targetScope,
      runId: slot.entry.runId,
      idempotencyKey,
      severity: 'info',
      message: `Replayed cached execution summary for idempotencyKey "${idempotencyKey}".`,
      metadata: { attemptCount: slot.entry.attemptCount },
    });
    auditEventIds.push(ev.auditId);
    return {
      ...slot.entry.summary,
      replayed: true,
      auditEventIds: [...slot.entry.summary.auditEventIds, ev.auditId],
    };
  }

  if (slot.action === 'conflict_in_progress') {
    throw new Error(
      `Concurrent execution already in progress for idempotencyKey "${idempotencyKey}".`
    );
  }

  // 4. Freeze input slice & compile deterministic execution plan
  const slicedInput = rawRows.slice(0, maxRows);
  const frozenInputRows = deepCloneAndFreeze(slicedInput);
  const plan = buildExecutionPlan(enabledRules, targetScope);

  let activeRows = cloneRows(frozenInputRows);
  const quarantinedRecords: QuarantinedExecutionRecord[] = [];
  const skippedRecords: SkippedExecutionRecord[] = [];
  const telemetry: RuleExecutionTelemetry[] = [];
  const allImputations: ImputationRecord[] = [];
  const allDroppedRows: DroppedRowRecord[] = [];
  const allDuplicateGroups: DuplicateGroupAudit[] = [];
  const allAnomalies: AnomalyRecord[] = [];
  let totalModifiedCells = 0;

  const failAndRollback = async (
    status: 'aborted' | 'failed' | 'timed_out',
    reason: string
  ): Promise<SafeExecutionResult> => {
    const scrubbedReason = redactDiagnosticMessage(reason, runContext.redactionPolicy).message;
    await ledger.rollbackStagedRun({
      idempotencyKey,
      reasonRedacted: scrubbedReason,
      terminalStatus: status === 'failed' ? 'failed' : 'rolled_back',
    });
    const ev = await auditLogger.recordAuditEvent({
      eventType: 'run_rollback',
      scope: targetScope,
      runId,
      idempotencyKey,
      severity: 'error',
      message: scrubbedReason,
      metadata: {
        status,
        quarantinedCount: quarantinedRecords.length,
        skippedCount: skippedRecords.length,
      },
    });
    auditEventIds.push(ev.auditId);

    return {
      runId,
      idempotencyKey,
      replayed: false,
      ruleSetVersion,
      checksumSha256: effectiveChecksum,
      preservedFileVerified,
      errorPolicy,
      status,
      rolledBack: true,
      totalInputRows: rawRows.length,
      evaluatedRows: frozenInputRows.length,
      cleanedRowsCount: 0,
      quarantinedCount: quarantinedRecords.length,
      skippedCount: skippedRecords.length,
      totalModifiedCells,
      totalDurationMs: Math.round((nowMs() - startedMs) * 100) / 100,
      executionPlan: plan,
      cleanedRows: [],
      quarantinedRecords,
      skippedRecords,
      telemetry,
      validationSummary,
      auditEventIds,
      errorMessageRedacted: scrubbedReason,
    };
  };

  // 5. Execute rules with batching, timeouts, memory guards, and AbortSignal
  for (const rule of plan.orderedRules) {
    const ruleStartMs = nowMs();

    if (runContext.abortSignal?.aborted) {
      telemetry.push({
        ruleId: rule.ruleId,
        category: rule.category,
        status: 'aborted',
        matchedRows: 0,
        matchedCells: 0,
        modifiedCells: 0,
        quarantinedRows: 0,
        skippedRows: 0,
        erroredRows: 0,
        durationMs: 0,
        batchesProcessed: 0,
        peakEstimatedBytes: estimateRowsBytes(activeRows),
        errorSummaryRedacted: 'Execution aborted via AbortSignal.',
      });
      return failAndRollback('aborted', `Execution aborted before rule "${rule.ruleId}".`);
    }

    if (timeoutMs === 0 || nowMs() - startedMs >= timeoutMs) {
      telemetry.push({
        ruleId: rule.ruleId,
        category: rule.category,
        status: 'timed_out',
        matchedRows: 0,
        matchedCells: 0,
        modifiedCells: 0,
        quarantinedRows: 0,
        skippedRows: 0,
        erroredRows: 0,
        durationMs: 0,
        batchesProcessed: 0,
        peakEstimatedBytes: estimateRowsBytes(activeRows),
        errorSummaryRedacted: `Pipeline timeout budget (${timeoutMs}ms) exceeded.`,
      });
      return failAndRollback('timed_out', `Pipeline timeout exceeded (${timeoutMs}ms) before rule "${rule.ruleId}".`);
    }

    const rowsBeforeRule = cloneRows(activeRows);
    const effectiveBatchSize = requiresFullSliceExecution(rule)
      ? Math.max(1, activeRows.length)
      : batchSize;

    let ruleMatchedRows = 0;
    let ruleMatchedCells = 0;
    let ruleModifiedCells = 0;
    let ruleQuarantinedRows = 0;
    let ruleSkippedRows = 0;
    let ruleErroredRows = 0;
    let batchesProcessed = 0;
    let peakEstimatedBytes = estimateRowsBytes(activeRows);
    let ruleFirstErrorRedacted: string | undefined;
    let ruleSkippedWhole = false;

    const nextActiveRows: RawRow[] = [];
    const ruleImputations: ImputationRecord[] = [];
    const ruleDroppedRows: DroppedRowRecord[] = [];
    const ruleDuplicateGroups: DuplicateGroupAudit[] = [];
    const ruleAnomalies: AnomalyRecord[] = [];

    for (let offset = 0; offset < activeRows.length; offset += effectiveBatchSize) {
      if (runContext.abortSignal?.aborted) {
        telemetry.push({
          ruleId: rule.ruleId,
          category: rule.category,
          status: 'aborted',
          matchedRows: ruleMatchedRows,
          matchedCells: ruleMatchedCells,
          modifiedCells: ruleModifiedCells,
          quarantinedRows: ruleQuarantinedRows,
          skippedRows: ruleSkippedRows,
          erroredRows: ruleErroredRows,
          durationMs: Math.round((nowMs() - ruleStartMs) * 100) / 100,
          batchesProcessed,
          peakEstimatedBytes,
          errorSummaryRedacted: 'Aborted mid-batch via AbortSignal.',
        });
        return failAndRollback('aborted', `Execution aborted during rule "${rule.ruleId}".`);
      }

      const totalElapsed = nowMs() - startedMs;
      const ruleElapsed = nowMs() - ruleStartMs;
      if (
        (timeoutMs === 0 || totalElapsed >= timeoutMs) ||
        (perRuleTimeoutMs === 0 || ruleElapsed >= perRuleTimeoutMs)
      ) {
        telemetry.push({
          ruleId: rule.ruleId,
          category: rule.category,
          status: 'timed_out',
          matchedRows: ruleMatchedRows,
          matchedCells: ruleMatchedCells,
          modifiedCells: ruleModifiedCells,
          quarantinedRows: ruleQuarantinedRows,
          skippedRows: ruleSkippedRows,
          erroredRows: ruleErroredRows,
          durationMs: Math.round(ruleElapsed * 100) / 100,
          batchesProcessed,
          peakEstimatedBytes,
          errorSummaryRedacted: 'Rule or pipeline timeout budget exceeded.',
        });
        return failAndRollback('timed_out', `Timeout exceeded during rule "${rule.ruleId}".`);
      }

      const batchSlice = activeRows.slice(offset, offset + effectiveBatchSize);
      const batchBytes = estimateRowsBytes(batchSlice) + estimateRowsBytes(nextActiveRows);
      if (batchBytes > peakEstimatedBytes) peakEstimatedBytes = batchBytes;
      if (batchBytes > maxEstimatedBytes) {
        telemetry.push({
          ruleId: rule.ruleId,
          category: rule.category,
          status: 'failed',
          matchedRows: ruleMatchedRows,
          matchedCells: ruleMatchedCells,
          modifiedCells: ruleModifiedCells,
          quarantinedRows: ruleQuarantinedRows,
          skippedRows: ruleSkippedRows,
          erroredRows: ruleErroredRows,
          durationMs: Math.round((nowMs() - ruleStartMs) * 100) / 100,
          batchesProcessed,
          peakEstimatedBytes,
          errorSummaryRedacted: `Memory guard exceeded (${batchBytes} > ${maxEstimatedBytes} bytes).`,
        });
        return failAndRollback(
          'failed',
          `Estimated working set (${batchBytes} bytes) exceeded maxEstimatedBytes (${maxEstimatedBytes}).`
        );
      }

      const execOut = await dispatchRuleExecutor(rule, batchSlice, {
        runId,
        schemaContext: runContext.schemaContext,
        errorPolicy,
        redactionPolicy: runContext.redactionPolicy,
        redactValue: (val, col) =>
          redactValue(val, col, runContext.redactionPolicy).value,
        abortSignal: runContext.abortSignal,
        nowIso: nowIsoFn,
      });
      const evalRes = execOut.evaluation;
      const nextRows = execOut.nextRows;
      ruleImputations.push(...execOut.imputations);
      ruleDroppedRows.push(...execOut.droppedRows);
      ruleDuplicateGroups.push(...execOut.duplicateGroups);
      ruleAnomalies.push(...execOut.anomalies);
      batchesProcessed += 1;

      const blockedSet = new Set(evalRes.blockedSourceRows);
      const skippedSet = new Set(evalRes.skippedSourceRows);
      const erroredSet = new Set(evalRes.rowErrors.map((e) => e.sourceRow));
      const issueRows = new Set<number>([...blockedSet, ...skippedSet, ...erroredSet]);

      ruleMatchedRows += evalRes.matchedRows;
      ruleMatchedCells += evalRes.cellDiffs.filter((d) => d.status !== 'unchanged').length;

      if (issueRows.size > 0) {
        // Group diagnostics by sourceRow with PII redaction
        const diagByRow = new Map<number, { code: string; msg: string }>();
        for (const diff of evalRes.cellDiffs) {
          if (
            (diff.status === 'blocked' || diff.status === 'skipped' || diff.status === 'errored') &&
            !diagByRow.has(diff.sourceRow)
          ) {
            const scrubbed = redactDiagnosticMessage(
              diff.reason ?? `Rule ${rule.ruleId} flagged row #${diff.sourceRow}.`,
              runContext.redactionPolicy
            ).message;
            diagByRow.set(diff.sourceRow, {
              code: diff.reasonCode ?? 'RULE_VIOLATION',
              msg: scrubbed,
            });
          }
        }
        for (const err of evalRes.rowErrors) {
          if (!diagByRow.has(err.sourceRow)) {
            diagByRow.set(err.sourceRow, {
              code: 'EVALUATION_ERROR',
              msg: redactDiagnosticMessage(err.message, runContext.redactionPolicy).message,
            });
          }
        }

        const firstDiag = Array.from(diagByRow.values())[0];
        if (!ruleFirstErrorRedacted && firstDiag) {
          ruleFirstErrorRedacted = firstDiag.msg;
        }

        // Handle errors / constraint blocks / skips according to errorPolicy
        const hardViolationRows = new Set<number>([...blockedSet, ...erroredSet]);
        if (errorPolicy === 'abort' && hardViolationRows.size > 0) {
          ruleErroredRows += hardViolationRows.size;
          telemetry.push({
            ruleId: rule.ruleId,
            category: rule.category,
            status: 'aborted',
            matchedRows: ruleMatchedRows,
            matchedCells: ruleMatchedCells,
            modifiedCells: ruleModifiedCells,
            quarantinedRows: 0,
            skippedRows: 0,
            erroredRows: ruleErroredRows,
            durationMs: Math.round((nowMs() - ruleStartMs) * 100) / 100,
            batchesProcessed,
            peakEstimatedBytes,
            errorSummaryRedacted: firstDiag?.msg ?? `Rule "${rule.ruleId}" aborted batch.`,
          });
          return failAndRollback(
            'aborted',
            `Policy "abort" triggered by rule "${rule.ruleId}": ${firstDiag?.msg ?? 'constraint/evaluation failure'}`
          );
        }

        if (errorPolicy === 'skip' && skipScope === 'rule' && hardViolationRows.size > 0) {
          ruleSkippedWhole = true;
          ruleSkippedRows = activeRows.length;
          const skipReason = firstDiag?.msg ?? `Rule "${rule.ruleId}" skipped due to failure.`;
          skippedRecords.push({
            ruleId: rule.ruleId,
            scope: 'rule',
            reasonRedacted: skipReason,
          });
          const skipEv = await auditLogger.recordAuditEvent({
            eventType: 'rule_skip',
            scope: targetScope,
            ruleId: rule.ruleId,
            runId,
            idempotencyKey,
            severity: 'warning',
            message: `Skipped entire rule "${rule.ruleId}": ${skipReason}`,
            metadata: { skipScope: 'rule', skippedRows: ruleSkippedRows },
          });
          auditEventIds.push(skipEv.auditId);
          break;
        }
      }

      // Process each row in the batch cleanly
      for (let idx = 0; idx < nextRows.length; idx++) {
        const candidateRow = nextRows[idx];
        const origRow = batchSlice[idx];
        const src = candidateRow.sourceRow;
        const isHardFail = blockedSet.has(src) || erroredSet.has(src);
        const isDedupOrDropSkip = skippedSet.has(src);

        if (isHardFail) {
          ruleErroredRows += erroredSet.has(src) ? 1 : 0;
          const diff = evalRes.cellDiffs.find(
            (d) => d.sourceRow === src && (d.status === 'blocked' || d.status === 'errored')
          );
          const diagMsg = redactDiagnosticMessage(
            diff?.reason ?? `Row #${src} failed rule "${rule.ruleId}".`,
            runContext.redactionPolicy
          ).message;

          if (errorPolicy === 'quarantine') {
            ruleQuarantinedRows += 1;
            quarantinedRecords.push({
              sourceRow: src,
              ruleId: rule.ruleId,
              category: rule.category,
              reasonCode: diff?.reasonCode ?? 'RULE_VIOLATION',
              diagnosticRedacted: diagMsg,
            });
            if (quarantinedRecords.length > maxQuarantineRows) {
              telemetry.push({
                ruleId: rule.ruleId,
                category: rule.category,
                status: 'aborted',
                matchedRows: ruleMatchedRows,
                matchedCells: ruleMatchedCells,
                modifiedCells: ruleModifiedCells,
                quarantinedRows: ruleQuarantinedRows,
                skippedRows: ruleSkippedRows,
                erroredRows: ruleErroredRows,
                durationMs: Math.round((nowMs() - ruleStartMs) * 100) / 100,
                batchesProcessed,
                peakEstimatedBytes,
                errorSummaryRedacted: `Exceeded maxQuarantineRows (${maxQuarantineRows}).`,
              });
              return failAndRollback(
                'aborted',
                `Quarantine limit exceeded (${maxQuarantineRows} rows) during rule "${rule.ruleId}".`
              );
            }
            continue;
          }

          if (errorPolicy === 'skip') {
            ruleSkippedRows += 1;
            skippedRecords.push({
              sourceRow: src,
              ruleId: rule.ruleId,
              scope: 'row',
              reasonRedacted: diagMsg,
            });
            // Skip modifying/failing this row for the rule and continue remaining rules
            nextActiveRows.push(cloneRows([origRow])[0]);
            continue;
          }
        }

        if (isDedupOrDropSkip) {
          ruleSkippedRows += 1;
          skippedRecords.push({
            sourceRow: src,
            ruleId: rule.ruleId,
            scope: 'row',
            reasonRedacted: redactDiagnosticMessage(
              evalRes.cellDiffs.find((d) => d.sourceRow === src && d.status === 'skipped')?.reason ??
                `Row #${src} skipped by "${rule.ruleId}".`,
              runContext.redactionPolicy
            ).message,
          });
          continue;
        }

        // Row succeeded for this rule
        const modInRow = evalRes.cellDiffs.filter(
          (d) => d.sourceRow === src && d.status === 'modified'
        ).length;
        ruleModifiedCells += modInRow;
        nextActiveRows.push(candidateRow);
      }
    }

    if (ruleSkippedWhole) {
      activeRows = rowsBeforeRule;
      telemetry.push({
        ruleId: rule.ruleId,
        category: rule.category,
        status: 'skipped',
        matchedRows: ruleMatchedRows,
        matchedCells: ruleMatchedCells,
        modifiedCells: 0,
        quarantinedRows: 0,
        skippedRows: ruleSkippedRows,
        erroredRows: 1,
        durationMs: Math.round((nowMs() - ruleStartMs) * 100) / 100,
        batchesProcessed,
        peakEstimatedBytes,
        errorSummaryRedacted: ruleFirstErrorRedacted,
      });
      continue;
    }

    activeRows = nextActiveRows;
    totalModifiedCells += ruleModifiedCells;
    allImputations.push(...ruleImputations);
    allDroppedRows.push(...ruleDroppedRows);
    allDuplicateGroups.push(...ruleDuplicateGroups);
    allAnomalies.push(...ruleAnomalies);

    if (ruleQuarantinedRows > 0) {
      const qEv = await auditLogger.recordAuditEvent({
        eventType: 'rule_quarantine',
        scope: targetScope,
        ruleId: rule.ruleId,
        runId,
        idempotencyKey,
        severity: 'warning',
        message: `Quarantined ${ruleQuarantinedRows} row(s) under rule "${rule.ruleId}".`,
        metadata: {
          quarantinedRows: ruleQuarantinedRows,
          anomalyCount: ruleAnomalies.length,
        },
      });
      auditEventIds.push(qEv.auditId);
    }
    if (ruleSkippedRows > 0 && errorPolicy === 'skip') {
      const sEv = await auditLogger.recordAuditEvent({
        eventType: 'rule_skip',
        scope: targetScope,
        ruleId: rule.ruleId,
        runId,
        idempotencyKey,
        severity: 'warning',
        message: `Skipped ${ruleSkippedRows} row(s) under rule "${rule.ruleId}".`,
        metadata: { skipScope: 'row', skippedRows: ruleSkippedRows },
      });
      auditEventIds.push(sEv.auditId);
    }

    telemetry.push({
      ruleId: rule.ruleId,
      category: rule.category,
      status: ruleQuarantinedRows > 0 ? 'succeeded_with_quarantines' : 'succeeded',
      matchedRows: ruleMatchedRows,
      matchedCells: ruleMatchedCells,
      modifiedCells: ruleModifiedCells,
      quarantinedRows: ruleQuarantinedRows,
      skippedRows: ruleSkippedRows,
      erroredRows: ruleErroredRows,
      durationMs: Math.round((nowMs() - ruleStartMs) * 100) / 100,
      batchesProcessed,
      peakEstimatedBytes,
      errorSummaryRedacted: ruleFirstErrorRedacted,
    });
  }

  // 6. Re-verify preserved original checksum post-execution to prove immutability
  if (runContext.preservedFileBytes && suppliedChecksum) {
    const postHash = await computeSha256FromBuffer(runContext.preservedFileBytes);
    preservedFileVerified = postHash.toLowerCase() === suppliedChecksum.toLowerCase();
  }

  // 7. Stage & Atomically Commit via IdempotencyLedger (roll back on any failure)
  const stagedAt = nowIsoFn();
  try {
    await ledger.stageRunOutputs({
      idempotencyKey,
      runId,
      scopeKey: targetScopeKey ?? buildScopeKey(targetScope),
      stagedAt,
      cleanedRows: activeRows,
      quarantinedRecords,
      skippedRecords,
      telemetry,
    });

    const summaryEv = await auditLogger.recordAuditEvent({
      eventType: 'rule_execution_summary',
      scope: targetScope,
      runId,
      idempotencyKey,
      severity: 'info',
      message: `Executed ${plan.orderedRules.length} rule(s) cleanly over ${frozenInputRows.length} row(s).`,
      metadata: {
        ruleCount: plan.orderedRules.length,
        evaluatedRows: frozenInputRows.length,
        cleanedRowsCount: activeRows.length,
        quarantinedCount: quarantinedRecords.length,
        skippedCount: skippedRecords.length,
        modifiedCells: totalModifiedCells,
        imputedCells: allImputations.length,
        droppedRows: allDroppedRows.length,
        duplicateGroupCount: allDuplicateGroups.length,
        anomalyCount: allAnomalies.length,
      },
    });
    auditEventIds.push(summaryEv.auditId);

    const finalResult: SafeExecutionResult = {
      runId,
      idempotencyKey,
      replayed: false,
      ruleSetVersion,
      checksumSha256: effectiveChecksum,
      preservedFileVerified,
      errorPolicy,
      status: 'completed',
      rolledBack: false,
      totalInputRows: rawRows.length,
      evaluatedRows: frozenInputRows.length,
      cleanedRowsCount: activeRows.length,
      quarantinedCount: quarantinedRecords.length,
      skippedCount: skippedRecords.length,
      totalModifiedCells,
      totalDurationMs: Math.round((nowMs() - startedMs) * 100) / 100,
      executionPlan: plan,
      cleanedRows: activeRows,
      quarantinedRecords,
      skippedRecords,
      telemetry,
      validationSummary,
      auditEventIds,
      imputations: allImputations,
      droppedRows: allDroppedRows,
      duplicateGroups: allDuplicateGroups,
      anomalies: allAnomalies,
    };

    await ledger.commitStagedRun({
      idempotencyKey,
      summary: finalResult,
      injectFailure: runContext.injectCommitFailure,
    });

    return finalResult;
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Atomic commit failed.';
    return failAndRollback('failed', `Atomic commit failed cleanly: ${msg}`);
  }
}
