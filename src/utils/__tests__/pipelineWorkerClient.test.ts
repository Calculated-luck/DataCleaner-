import { describe, expect, it } from 'vitest';
import {
  isPipelineCancelledError,
  type PipelineProgressEvent,
  PipelineWorkerClient,
  type WorkerLike,
} from '../pipelineWorkerClient';
import { parseSampleCsv } from '../fileParser';

class MockWorker implements WorkerLike {
  public terminated = false;
  public postedMessages: unknown[] = [];
  private listeners: Record<'message' | 'error', Array<(ev: any) => void>> = {
    message: [],
    error: [],
  };

  constructor(private readonly behavior?: (msg: any, worker: MockWorker) => void) {}

  addEventListener(type: 'message' | 'error', listener: (event: any) => void) {
    this.listeners[type].push(listener);
  }

  removeEventListener(type: 'message' | 'error', listener: (event: any) => void) {
    this.listeners[type] = this.listeners[type].filter((l) => l !== listener);
  }

  postMessage(message: unknown) {
    this.postedMessages.push(message);
    this.behavior?.(message, this);
  }

  emitMessage(data: unknown) {
    for (const listener of [...this.listeners.message]) {
      listener({ data });
    }
  }

  terminate() {
    this.terminated = true;
  }
}

describe('PipelineWorkerClient', () => {
  it('streams structured progress events from a worker and resolves parsed output', async () => {
    const csvText = 'id,city\n1,Indore\n2,Pune\n';
    const bytes = new TextEncoder().encode(csvText);

    const mockWorker = new MockWorker((msg, w) => {
      if (msg.type === 'parse') {
        setTimeout(() => {
          w.emitMessage({
            type: 'progress',
            payload: {
              runId: msg.runId,
              stage: 'validating',
              percent: 10,
              processedRows: 0,
              totalRows: 2,
              elapsedMs: 2,
            },
          });
          w.emitMessage({
            type: 'progress',
            payload: {
              runId: msg.runId,
              stage: 'parsing',
              percent: 45,
              processedRows: 2,
              totalRows: 2,
              elapsedMs: 8,
            },
          });
          w.emitMessage({
            type: 'parse_result',
            runId: msg.runId,
            payload: {
              fileName: msg.name,
              extension: 'csv',
              sizeBytes: msg.size,
              sha256: 'a'.repeat(64),
              sheetNames: ['Sheet1'],
              selectedSheet: 'Sheet1',
              headers: ['id', 'city'],
              rows: [
                { sourceRow: 1, values: { id: '1', city: 'Indore' } },
                { sourceRow: 2, values: { id: '2', city: 'Pune' } },
              ],
              rawCsvText: csvText,
              validation: {
                valid: true,
                fileName: msg.name,
                fileExtension: 'csv',
                fileSizeBytes: msg.size,
                sheetName: 'Sheet1',
                availableSheets: ['Sheet1'],
                encodingNote: 'UTF-8 clean',
                checks: [],
              },
            },
          });
        }, 5);
      }
    });

    const client = new PipelineWorkerClient({ workerFactory: () => mockWorker });
    expect(client.executionMode).toBe('worker');

    const stages: string[] = [];
    const parsed = await client.parseFileBuffer(
      bytes.buffer,
      { name: 'sample.csv', size: bytes.byteLength, type: 'text/csv' },
      { onProgress: (evt) => stages.push(evt.stage) }
    );

    expect(parsed.rows).toHaveLength(2);
    expect(stages).toEqual(['validating', 'parsing']);
  });

  it('terminates the active worker on cancelActiveRun() and cleanly re-initializes for subsequent runs', async () => {
    const createdWorkers: MockWorker[] = [];
    const client = new PipelineWorkerClient({
      workerFactory: () => {
        const w = new MockWorker((msg, self) => {
          if (msg.type === 'parse' && msg.name === 'fast.csv') {
            setTimeout(() => {
              self.emitMessage({
                type: 'parse_result',
                runId: msg.runId,
                payload: {
                  fileName: 'fast.csv',
                  extension: 'csv',
                  sizeBytes: msg.size,
                  sha256: 'b'.repeat(64),
                  sheetNames: ['Sheet1'],
                  selectedSheet: 'Sheet1',
                  headers: ['id'],
                  rows: [{ sourceRow: 1, values: { id: '1' } }],
                  rawCsvText: 'id\n1\n',
                  validation: {
                    valid: true,
                    fileName: 'fast.csv',
                    fileExtension: 'csv',
                    fileSizeBytes: msg.size,
                    sheetName: 'Sheet1',
                    availableSheets: ['Sheet1'],
                    encodingNote: 'UTF-8',
                    checks: [],
                  },
                },
              });
            }, 5);
          }
        });
        createdWorkers.push(w);
        return w;
      },
    });

    const progress: PipelineProgressEvent[] = [];
    const bytes = new TextEncoder().encode('id\n1\n');
    const slowPromise = client.parseFileBuffer(
      bytes.buffer,
      { name: 'slow.csv', size: bytes.byteLength, type: 'text/csv' },
      { onProgress: (e) => progress.push(e) }
    );

    expect(client.isRunning()).toBe(true);
    const didCancel = client.cancelActiveRun();
    expect(didCancel).toBe(true);
    expect(createdWorkers[0].terminated).toBe(true);
    // Cleanly re-initialized a second worker instance immediately
    expect(createdWorkers.length).toBe(2);
    expect(createdWorkers[1].terminated).toBe(false);
    expect(progress.some((p) => p.stage === 'cancelled')).toBe(true);

    await expect(slowPromise).rejects.toSatisfy(isPipelineCancelledError);

    // Subsequent run succeeds on the fresh worker
    const nextRes = await client.parseFileBuffer(bytes.buffer, {
      name: 'fast.csv',
      size: bytes.byteLength,
      type: 'text/csv',
    });
    expect(nextRes.fileName).toBe('fast.csv');
    expect(nextRes.rows).toHaveLength(1);
  });

  it('transparently falls back to main thread when Worker is unavailable and runs full parse + pipeline', async () => {
    const client = new PipelineWorkerClient({ forceMainThreadFallback: true });
    expect(client.executionMode).toBe('main-thread-fallback');

    const csvText = 'id,city\n1,Indore\n2,  pune  \n';
    const bytes = new TextEncoder().encode(csvText);

    const parseStages: string[] = [];
    const parsed = await client.parseFileBuffer(
      bytes.buffer,
      { name: 'fallback.csv', size: bytes.byteLength, type: 'text/csv' },
      { onProgress: (e) => parseStages.push(e.stage) }
    );
    expect(parsed.validation.valid).toBe(true);
    expect(parsed.rows).toHaveLength(2);
    expect(parseStages).toContain('validating');
    expect(parseStages).toContain('parsing');

    const ds = await parseSampleCsv(csvText, 'fallback.csv', 'Fallback test');
    const pipeStages: string[] = [];
    const result = await client.runPipeline(ds, {
      onProgress: (e) => pipeStages.push(e.stage),
    });

    expect(result.output.processedRows).toHaveLength(2);
    expect(pipeStages).toContain('profiling');
    expect(pipeStages).toContain('cleaning');
    expect(pipeStages[pipeStages.length - 1]).toBe('done');
  });
});
