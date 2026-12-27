import type {
  CleaningRuleConfig,
  ColumnSchemaRule,
  PreservedDataset,
} from '../types/pipeline';
import type {
  PipelineProgressEvent,
  PipelineProgressStage,
  PipelineWorkerRequest,
  PipelineWorkerResponse,
  PipelineWorkerRunResult,
} from '../workers/pipeline.worker';
import {
  type ParsedWorkbookInfo,
  parseUploadedFileBuffer,
} from './fileParser';
import {
  buildDefaultRuleConfig,
  inferSchemaRules,
  runCleaningPipeline,
} from './pipelineEngine';

export type {
  PipelineProgressEvent,
  PipelineProgressStage,
  PipelineWorkerRunResult,
};

export class PipelineCancelledError extends Error {
  public readonly cancelled = true;
  constructor(message = 'Processing cancelled by user.') {
    super(message);
    this.name = 'PipelineCancelledError';
  }
}

export function isPipelineCancelledError(err: unknown): err is PipelineCancelledError {
  return err instanceof PipelineCancelledError || Boolean(err && typeof err === 'object' && (err as { cancelled?: unknown }).cancelled === true);
}

export interface WorkerLike {
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
  terminate: () => void;
  addEventListener: (type: 'message' | 'error', listener: (event: any) => void) => void;
  removeEventListener: (type: 'message' | 'error', listener: (event: any) => void) => void;
}

export interface PipelineWorkerClientOptions {
  /** Override Worker construction for unit testing */
  workerFactory?: () => WorkerLike;
  /** Force main-thread fallback (useful for tests or debugging) */
  forceMainThreadFallback?: boolean;
}

export interface ParseTaskOptions {
  requestedSheet?: string;
  onProgress?: (event: PipelineProgressEvent) => void;
}

export interface RunPipelineTaskOptions {
  schema?: ColumnSchemaRule[];
  rules?: CleaningRuleConfig;
  onProgress?: (event: PipelineProgressEvent) => void;
}

interface PendingTask {
  runId: string;
  startedAt: number;
  lastProgress: PipelineProgressEvent;
  onProgress?: (event: PipelineProgressEvent) => void;
  resolve: (value: any) => void;
  reject: (err: unknown) => void;
  cleanup: () => void;
  isFallback?: boolean;
  cancelled?: boolean;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function nextRunId(): string {
  return `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function yieldTick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function defaultWorkerFactory(): WorkerLike {
  const worker = new Worker(new URL('../workers/pipeline.worker.ts', import.meta.url), {
    type: 'module',
  });
  return {
    postMessage(message: unknown, transfer?: Transferable[]) {
      if (transfer && transfer.length > 0) {
        worker.postMessage(message, transfer);
      } else {
        worker.postMessage(message);
      }
    },
    terminate() {
      worker.terminate();
    },
    addEventListener(type, listener) {
      worker.addEventListener(type, listener as EventListener);
    },
    removeEventListener(type, listener) {
      worker.removeEventListener(type, listener as EventListener);
    },
  };
}

export class PipelineWorkerClient {
  private worker: WorkerLike | null = null;
  private workerUnavailable = false;
  private pending: PendingTask | null = null;
  private readonly workerFactory: () => WorkerLike;
  private readonly forceFallback: boolean;
  private lastKnownMode: 'worker' | 'main-thread-fallback' = 'main-thread-fallback';

  constructor(options: PipelineWorkerClientOptions = {}) {
    this.workerFactory = options.workerFactory ?? defaultWorkerFactory;
    this.forceFallback = Boolean(options.forceMainThreadFallback);

    if (
      this.forceFallback ||
      (!options.workerFactory && typeof Worker === 'undefined')
    ) {
      this.workerUnavailable = true;
      this.lastKnownMode = 'main-thread-fallback';
    } else {
      this.lastKnownMode = 'worker';
    }
  }

  public get executionMode(): 'worker' | 'main-thread-fallback' {
    return this.workerUnavailable ? 'main-thread-fallback' : this.lastKnownMode;
  }

  public isRunning(): boolean {
    return this.pending !== null;
  }

  private ensureWorker(): WorkerLike | null {
    if (this.workerUnavailable || this.forceFallback) {
      this.lastKnownMode = 'main-thread-fallback';
      return null;
    }
    if (this.worker) {
      this.lastKnownMode = 'worker';
      return this.worker;
    }
    try {
      const w = this.workerFactory();
      this.worker = w;
      this.lastKnownMode = 'worker';
      return w;
    } catch {
      this.workerUnavailable = true;
      this.lastKnownMode = 'main-thread-fallback';
      return null;
    }
  }

  /**
   * Immediately terminates the active worker run, emits a `cancelled` progress event,
   * and cleanly re-initializes a fresh worker instance for subsequent runs.
   * Never mutates previous preserved or cleaned state.
   */
  public cancelActiveRun(): boolean {
    const active = this.pending;
    if (!active) return false;

    active.cancelled = true;
    active.cleanup();
    this.pending = null;

    const cancelledEvent: PipelineProgressEvent = {
      runId: active.runId,
      stage: 'cancelled',
      percent: active.lastProgress.percent,
      processedRows: active.lastProgress.processedRows,
      totalRows: active.lastProgress.totalRows,
      elapsedMs: Math.max(0, Math.round(nowMs() - active.startedAt)),
      message: 'Processing cancelled. Previous dataset remains intact.',
    };
    active.onProgress?.(cancelledEvent);

    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // ignore termination error
      }
      this.worker = null;
      // Cleanly re-initialize so the next upload starts instantly
      this.ensureWorker();
    }

    active.reject(new PipelineCancelledError());
    return true;
  }

  public dispose(): void {
    if (this.pending) {
      this.cancelActiveRun();
    }
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // ignore
      }
      this.worker = null;
    }
  }

  private emitFallbackProgress(
    task: PendingTask,
    stage: PipelineProgressStage,
    percent: number,
    processedRows: number,
    totalRows: number,
    message?: string
  ) {
    if (task.cancelled) return;
    const evt: PipelineProgressEvent = {
      runId: task.runId,
      stage,
      percent: Math.max(0, Math.min(100, Math.round(percent))),
      processedRows,
      totalRows,
      elapsedMs: Math.max(0, Math.round(nowMs() - task.startedAt)),
      message,
    };
    task.lastProgress = evt;
    task.onProgress?.(evt);
  }

  private sendToWorker<T>(
    worker: WorkerLike,
    request: PipelineWorkerRequest,
    expectedResultType: 'parse_result' | 'pipeline_result',
    onProgress?: (event: PipelineProgressEvent) => void,
    transfer?: Transferable[]
  ): Promise<T> {
    if (this.pending) {
      this.cancelActiveRun();
    }

    const startedAt = nowMs();
    const initialEvent: PipelineProgressEvent = {
      runId: request.runId,
      stage: request.type === 'parse' ? 'validating' : 'profiling',
      percent: request.type === 'parse' ? 5 : 65,
      processedRows: 0,
      totalRows: 0,
      elapsedMs: 0,
    };

    return new Promise<T>((resolve, reject) => {
      const onMessage = (event: MessageEvent<PipelineWorkerResponse>) => {
        const msg = event.data;
        if (!msg || typeof msg !== 'object') return;

        if (msg.type === 'progress' && msg.payload.runId === request.runId) {
          if (this.pending?.runId === request.runId) {
            this.pending.lastProgress = msg.payload;
          }
          onProgress?.(msg.payload);
          return;
        }

        if (msg.type === expectedResultType && msg.runId === request.runId) {
          cleanup();
          this.pending = null;
          resolve(msg.payload as T);
          return;
        }

        if (msg.type === 'error' && msg.runId === request.runId) {
          cleanup();
          this.pending = null;
          reject(new Error(msg.message));
        }
      };

      const onError = (err: ErrorEvent) => {
        cleanup();
        this.pending = null;
        reject(new Error(err?.message || 'Background worker encountered an unexpected error.'));
      };

      const cleanup = () => {
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
      };

      this.pending = {
        runId: request.runId,
        startedAt,
        lastProgress: initialEvent,
        onProgress,
        resolve,
        reject,
        cleanup,
      };

      worker.addEventListener('message', onMessage);
      worker.addEventListener('error', onError);

      try {
        if (transfer && transfer.length > 0) {
          worker.postMessage(request, transfer);
        } else {
          worker.postMessage(request);
        }
      } catch (err) {
        cleanup();
        this.pending = null;
        reject(err);
      }
    });
  }

  public async parseFileBuffer(
    buffer: ArrayBuffer,
    meta: { name: string; size: number; type: string },
    options: ParseTaskOptions = {}
  ): Promise<ParsedWorkbookInfo> {
    const runId = nextRunId();
    const worker = this.ensureWorker();

    if (worker) {
      // Clone before transferring so caller's original reference stays intact if needed
      const transferableBuffer = buffer.slice(0);
      return this.sendToWorker<ParsedWorkbookInfo>(
        worker,
        {
          type: 'parse',
          runId,
          buffer: transferableBuffer,
          name: meta.name,
          size: meta.size,
          mimeType: meta.type,
          requestedSheet: options.requestedSheet,
        },
        'parse_result',
        options.onProgress,
        [transferableBuffer]
      );
    }

    // Transparent Main-Thread Fallback
    if (this.pending) {
      this.cancelActiveRun();
    }

    const startedAt = nowMs();
    return new Promise<ParsedWorkbookInfo>((resolve, reject) => {
      const task: PendingTask = {
        runId,
        startedAt,
        lastProgress: {
          runId,
          stage: 'validating',
          percent: 5,
          processedRows: 0,
          totalRows: 0,
          elapsedMs: 0,
        },
        onProgress: options.onProgress,
        resolve,
        reject,
        cleanup: () => {
          task.cancelled = true;
        },
        isFallback: true,
      };
      this.pending = task;

      void (async () => {
        try {
          this.emitFallbackProgress(task, 'validating', 8, 0, 0, `Validating ${meta.name}…`);
          await yieldTick();
          if (task.cancelled) return;

          this.emitFallbackProgress(task, 'parsing', 20, 0, 0, `Parsing ${meta.name}…`);
          const parsed = await parseUploadedFileBuffer(buffer, meta, {
            requestedSheet: options.requestedSheet,
            onProgress: (processedRows, totalRows) => {
              const ratio = totalRows > 0 ? processedRows / totalRows : 1;
              this.emitFallbackProgress(
                task,
                'parsing',
                20 + ratio * 35,
                processedRows,
                totalRows,
                `Parsed ${processedRows.toLocaleString()} rows…`
              );
            },
          });

          if (task.cancelled) return;
          this.pending = null;
          resolve(parsed);
        } catch (err) {
          if (task.cancelled) return;
          this.pending = null;
          const message = err instanceof Error ? err.message : 'Failed to parse file.';
          this.emitFallbackProgress(task, 'error', 0, 0, 0, message);
          reject(err);
        }
      })();
    });
  }

  public async runPipeline(
    dataset: PreservedDataset,
    options: RunPipelineTaskOptions = {}
  ): Promise<PipelineWorkerRunResult> {
    const runId = nextRunId();
    const worker = this.ensureWorker();

    if (worker) {
      return this.sendToWorker<PipelineWorkerRunResult>(
        worker,
        {
          type: 'run_pipeline',
          runId,
          dataset,
          schema: options.schema,
          rules: options.rules,
        },
        'pipeline_result',
        options.onProgress
      );
    }

    // Transparent Main-Thread Fallback
    if (this.pending) {
      this.cancelActiveRun();
    }

    const startedAt = nowMs();
    const totalRows = dataset.rows.length;

    return new Promise<PipelineWorkerRunResult>((resolve, reject) => {
      const task: PendingTask = {
        runId,
        startedAt,
        lastProgress: {
          runId,
          stage: 'profiling',
          percent: 65,
          processedRows: 0,
          totalRows,
          elapsedMs: 0,
        },
        onProgress: options.onProgress,
        resolve,
        reject,
        cleanup: () => {
          task.cancelled = true;
        },
        isFallback: true,
      };
      this.pending = task;

      void (async () => {
        try {
          this.emitFallbackProgress(
            task,
            'profiling',
            68,
            0,
            totalRows,
            `Profiling ${totalRows.toLocaleString()} rows…`
          );
          await yieldTick();
          if (task.cancelled) return;

          const schema = options.schema ?? inferSchemaRules(dataset.headers, dataset.rows);
          const rules = options.rules ?? buildDefaultRuleConfig(schema);

          this.emitFallbackProgress(
            task,
            'cleaning',
            82,
            Math.floor(totalRows * 0.5),
            totalRows,
            `Applying cleaning rules (${rules.version})…`
          );
          await yieldTick();
          if (task.cancelled) return;

          const output = await runCleaningPipeline(dataset, schema, rules);
          if (task.cancelled) return;

          this.emitFallbackProgress(
            task,
            'done',
            100,
            totalRows,
            totalRows,
            `Completed ${totalRows.toLocaleString()} rows.`
          );
          this.pending = null;
          resolve({ schema, rules, output });
        } catch (err) {
          if (task.cancelled) return;
          this.pending = null;
          const message = err instanceof Error ? err.message : 'Pipeline execution failed.';
          this.emitFallbackProgress(task, 'error', 0, 0, totalRows, message);
          reject(err);
        }
      })();
    });
  }
}

let sharedClient: PipelineWorkerClient | null = null;

export function getPipelineWorkerClient(): PipelineWorkerClient {
  if (!sharedClient) {
    sharedClient = new PipelineWorkerClient();
  }
  return sharedClient;
}
