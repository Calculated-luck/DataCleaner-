import type {
  CleaningRuleConfig,
  ColumnSchemaRule,
  PreservedDataset,
} from '../types/pipeline';
import {
  type ParsedWorkbookInfo,
  parseUploadedFileBuffer,
} from '../utils/fileParser';
import {
  buildDefaultRuleConfig,
  inferSchemaRules,
  type PipelineExecutionOutput,
  runCleaningPipeline,
} from '../utils/pipelineEngine';

export type PipelineProgressStage =
  | 'validating'
  | 'parsing'
  | 'preserving'
  | 'profiling'
  | 'cleaning'
  | 'done'
  | 'cancelled'
  | 'error';

export interface PipelineProgressEvent {
  runId: string;
  stage: PipelineProgressStage;
  percent: number;
  processedRows: number;
  totalRows: number;
  elapsedMs: number;
  message?: string;
}

export type PipelineWorkerRequest =
  | {
      type: 'parse';
      runId: string;
      buffer: ArrayBuffer;
      name: string;
      size: number;
      mimeType: string;
      requestedSheet?: string;
    }
  | {
      type: 'run_pipeline';
      runId: string;
      dataset: PreservedDataset;
      schema?: ColumnSchemaRule[];
      rules?: CleaningRuleConfig;
    };

export interface PipelineWorkerRunResult {
  schema: ColumnSchemaRule[];
  rules: CleaningRuleConfig;
  output: PipelineExecutionOutput;
}

export type PipelineWorkerResponse =
  | {
      type: 'progress';
      payload: PipelineProgressEvent;
    }
  | {
      type: 'parse_result';
      runId: string;
      payload: ParsedWorkbookInfo;
    }
  | {
      type: 'pipeline_result';
      runId: string;
      payload: PipelineWorkerRunResult;
    }
  | {
      type: 'error';
      runId: string;
      message: string;
    };

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function post(message: PipelineWorkerResponse, transfer?: Transferable[]) {
  if (transfer && transfer.length > 0) {
    (self as unknown as Worker).postMessage(message, transfer);
  } else {
    (self as unknown as Worker).postMessage(message);
  }
}

function emitProgress(
  runId: string,
  startedAt: number,
  stage: PipelineProgressStage,
  percent: number,
  processedRows: number,
  totalRows: number,
  message?: string
) {
  post({
    type: 'progress',
    payload: {
      runId,
      stage,
      percent: Math.max(0, Math.min(100, Math.round(percent))),
      processedRows,
      totalRows,
      elapsedMs: Math.max(0, Math.round(nowMs() - startedAt)),
      message,
    },
  });
}

async function handleParse(req: Extract<PipelineWorkerRequest, { type: 'parse' }>) {
  const startedAt = nowMs();
  try {
    emitProgress(req.runId, startedAt, 'validating', 8, 0, 0, `Validating ${req.name}…`);

    emitProgress(req.runId, startedAt, 'parsing', 20, 0, 0, `Parsing ${req.name}…`);
    const parsed = await parseUploadedFileBuffer(
      req.buffer,
      { name: req.name, size: req.size, type: req.mimeType },
      {
        requestedSheet: req.requestedSheet,
        onProgress: (processedRows, totalRows) => {
          const ratio = totalRows > 0 ? processedRows / totalRows : 1;
          emitProgress(
            req.runId,
            startedAt,
            'parsing',
            20 + ratio * 35,
            processedRows,
            totalRows,
            `Parsed ${processedRows.toLocaleString()} rows…`
          );
        },
      }
    );

    const transferable: Transferable[] = [];
    // Copy buffer metadata safely if caller expects workbookBuffer back
    if (parsed.workbookBuffer) {
      transferable.push(parsed.workbookBuffer);
    }

    post(
      {
        type: 'parse_result',
        runId: req.runId,
        payload: parsed,
      },
      transferable
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Worker failed while parsing file.';
    emitProgress(req.runId, startedAt, 'error', 0, 0, 0, message);
    post({ type: 'error', runId: req.runId, message });
  }
}

async function handleRunPipeline(
  req: Extract<PipelineWorkerRequest, { type: 'run_pipeline' }>
) {
  const startedAt = nowMs();
  const totalRows = req.dataset.rows.length;
  try {
    emitProgress(
      req.runId,
      startedAt,
      'profiling',
      68,
      0,
      totalRows,
      `Profiling ${totalRows.toLocaleString()} rows…`
    );

    const schema = req.schema ?? inferSchemaRules(req.dataset.headers, req.dataset.rows);
    const rules = req.rules ?? buildDefaultRuleConfig(schema);

    emitProgress(
      req.runId,
      startedAt,
      'cleaning',
      82,
      Math.floor(totalRows * 0.5),
      totalRows,
      `Applying cleaning rules (${rules.version})…`
    );

    const output = await runCleaningPipeline(req.dataset, schema, rules);

    emitProgress(
      req.runId,
      startedAt,
      'done',
      100,
      totalRows,
      totalRows,
      `Completed ${totalRows.toLocaleString()} rows.`
    );

    post({
      type: 'pipeline_result',
      runId: req.runId,
      payload: {
        schema,
        rules,
        output,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Worker failed during pipeline execution.';
    emitProgress(req.runId, startedAt, 'error', 0, 0, totalRows, message);
    post({ type: 'error', runId: req.runId, message });
  }
}

if (typeof self !== 'undefined' && typeof (self as unknown as Worker).postMessage === 'function') {
  self.addEventListener('message', (event: MessageEvent<PipelineWorkerRequest>) => {
    const req = event.data;
    if (!req || typeof req !== 'object') return;
    if (req.type === 'parse') {
      void handleParse(req);
    } else if (req.type === 'run_pipeline') {
      void handleRunPipeline(req);
    }
  });
}
