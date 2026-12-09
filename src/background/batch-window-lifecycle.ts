import type { BatchTaskSnapshot, BatchRunResult } from '../shared/batch-task';
import type { BatchCoordinatorHost, CommitResponse, DownloadImage } from './batch-coordinator-types';
import { recoverCompletedHostWork } from './batch-host-recovery';
import { BatchTaskManager } from './batch-task-manager';
import type { DownloadTerminalState } from './download-settlement';
import { sendTabMessage } from './tab-messaging';

export async function commitAutoBatchWindow(context: {
    taskManager: BatchTaskManager;
    fail: (jobId: string, error: string, phase?: 'failed' | 'interrupted') => Promise<void>;
    onAcknowledged: (snapshot: BatchTaskSnapshot) => Promise<void>;
}, snapshot: BatchTaskSnapshot): Promise<void> {
    const activeWindow = snapshot.activeWindow;
    if (!activeWindow || snapshot.targetTabId === null) {
        return context.fail(snapshot.jobId, '目标标签页不可用。');
    }
    const response = await sendTabMessage(snapshot.targetTabId, {
        action: 'commitAutoBatchWindow',
        jobId: snapshot.jobId,
        startOffset: activeWindow.startOffset,
        endOffset: activeWindow.endOffset
    }) as CommitResponse | null;
    const valid = response?.success === true
        && response.baseOffset === activeWindow.endOffset
        && Number.isInteger(response.retainedCount)
        && (response.retainedCount as number) >= 0
        && (response.retainedCount as number) <= 2 * snapshot.autoBatchLimit;
    if (!valid) {
        await context.taskManager.mutate(snapshot.jobId, (current) => ({
            activeWindow: current.activeWindow ? {
                ...current.activeWindow,
                contentCommitState: {
                    ...current.activeWindow.contentCommitState,
                    state: 'failed',
                    error: response?.error || 'Compaction acknowledgement was invalid.'
                }
            } : null
        }));
        await context.fail(snapshot.jobId, response?.error || '页面压缩确认无效。');
        return;
    }
    await context.taskManager.mutate(snapshot.jobId, (current) => ({
        activeWindow: current.activeWindow ? {
            ...current.activeWindow,
            contentCommitState: {
                ...current.activeWindow.contentCommitState,
                state: 'acknowledged',
                acknowledgedBaseOffset: response.baseOffset as number,
                retainedCount: response.retainedCount as number
            }
        } : null
    }));
    const acknowledged = context.taskManager.getSnapshot();
    if (acknowledged) await context.onAcknowledged(acknowledged);
}

export async function reconcileBrowserDownloadId(
    host: Pick<BatchCoordinatorHost, 'activeDownloads'>,
    downloadId: number,
    missingIsFailure: boolean,
    settle: (downloadId: number, state: DownloadTerminalState) => Promise<void>
): Promise<void> {
    try {
        const items = await chrome.downloads.search({ id: downloadId });
        const item = items[0];
        if (item?.state === 'complete' || item?.state === 'interrupted') {
            await settle(downloadId, item.state);
        } else if (!item && missingIsFailure) {
            await settle(downloadId, 'missing');
        }
    } catch {
        if (missingIsFailure) await settle(downloadId, 'missing');
    }
    void host;
}

export async function recoverWindowHostWork(context: {
    host: BatchCoordinatorHost;
    requestFallbackDownload: (request: {
        jobId: string;
        image: DownloadImage;
        sourceUrl: string;
        filename: string;
        settings: Record<string, unknown>;
    }) => Promise<{ accepted: boolean; downloadId?: number; error?: string }>;
    recordRunResult: (jobId: string, result: BatchRunResult, settings: Record<string, unknown>) => Promise<void>;
    fail: (jobId: string, error: string, phase?: 'failed' | 'interrupted') => Promise<void>;
}, snapshot: BatchTaskSnapshot): Promise<void> {
    try {
        await recoverCompletedHostWork({
            blobHost: context.host.blobHost,
            requestFallbackDownload: context.requestFallbackDownload,
            recordRunResult: context.recordRunResult
        }, snapshot);
    } catch (error) {
        const hostJobId = snapshot.activeWindow?.hostJobId;
        if (hostJobId) {
            await context.host.blobHost.cancel(hostJobId).catch(() => {});
            await context.host.blobHost.release(hostJobId).catch(() => {});
        }
        await context.fail(snapshot.jobId, error instanceof Error ? error.message : String(error), 'interrupted');
    }
}

export async function cancelBatchBlobJobs(host: Pick<BatchCoordinatorHost, 'blobHost'>, batchJobId: string): Promise<void> {
    const blobJobIds = await host.blobHost.listActiveJobs().catch(() => []);
    await Promise.all(blobJobIds.filter((jobId) => (
        jobId.startsWith(`${batchJobId}:zip:`) || jobId.startsWith(`${batchJobId}:file:`)
    )).map(async (jobId) => {
        await host.blobHost.cancel(jobId).catch(() => {});
        await host.blobHost.release(jobId).catch(() => {});
    }));
}
