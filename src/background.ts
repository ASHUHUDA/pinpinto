// Background script for PinPinto Extension
import { PINTEREST_MATCH_PATTERNS, isPinterestUrl as isPinterestPageUrl } from './shared/pinterest';
import { BatchCoordinator, type TrackedDownloadInfo } from './background/batch-coordinator';
import type { AutoBatchWindowRequest, DownloadImage, StartBatchRequest } from './background/batch-coordinator-types';
import { createBlobJobHost } from './background/blob-host';
import type { BlobJobHost } from './background/blob-runner';
import { OFFSCREEN_MESSAGE_TARGET } from './background/offscreen-protocol';
import { SingleDownloadRegistry } from './background/single-download-registry';
import { cleanupOrphanSingleBlobJobs } from './background/batch-recovery';
import { BackgroundRuntimeState } from './background/runtime-state';
import { handleAria2SettingsMessage, isAria2SettingsAction } from './background/aria2-config';
import {
    SingleImageDownloadService,
    type SingleImageData,
    type SingleImageDownloadResult,
    type SingleImageSettings
} from './background/single-image-download';
import {
    getDownloadCandidateUrls as getDownloadCandidateUrlsHelper,
    getHighQualityUrl as getHighQualityUrlHelper,
    normalizeImageUrlForDeduplication as normalizeImageUrlForDeduplicationHelper
} from './background/image-url';
import {
    buildIndexedFilename as buildIndexedFilenameHelper,
    extractFilenameFromUrl as extractFilenameFromUrlHelper,
    formatLocalTimestamp as formatLocalTimestampHelper
} from './background/filename';
import { normalizeLanguage } from './shared/ui-translations';

type BackgroundRequest = Record<string, unknown> & {
    action?: unknown;
    target?: unknown;
    url?: unknown;
    urls?: unknown;
    imageData?: SingleImageData;
    settings?: SingleImageSettings;
    images?: DownloadImage[];
    jobId?: string;
    continueAutoScroll?: boolean;
    downloadId?: number;
};

class PinVaultProBackground {
    // This cache is rebuilt from chrome.storage.session task records during startup.
    activeDownloads: Map<number, TrackedDownloadInfo>;
    maxConcurrentDownloads: number;
    blobHost: BlobJobHost;
    batchCoordinator: BatchCoordinator;
    singleDownloads: SingleDownloadRegistry;
    singleImageDownloads: SingleImageDownloadService;
    runtimeState: BackgroundRuntimeState;

    constructor() {
        this.activeDownloads = new Map();
        this.maxConcurrentDownloads = 3;
        this.runtimeState = new BackgroundRuntimeState();
        const blobHost = createBlobJobHost();
        this.blobHost = blobHost;
        this.singleDownloads = new SingleDownloadRegistry({
            notify: async (record, state, error) => {
                if (record.targetTabId === null || !record.imageId) return;
                await chrome.tabs.sendMessage(record.targetTabId, {
                    action: 'settleSingleDownload',
                    imageId: record.imageId,
                    state,
                    error
                });
            },
            onRemoved: async (record) => {
                this.activeDownloads.delete(record.downloadId);
                if (record.blobLeaseJobId) {
                    await blobHost.release(record.blobLeaseJobId).catch(() => {});
                }
            }
        });
        this.batchCoordinator = new BatchCoordinator({
            blobHost,
            activeDownloads: this.activeDownloads,
            maxConcurrentDownloads: this.maxConcurrentDownloads,
            normalizeImageUrlForDeduplication: (image, settings) => this.normalizeImageUrlForDeduplication(image, settings),
            getDownloadCandidateUrls: (rawUrl, highQualityEnabled) => this.getDownloadCandidateUrls(rawUrl, highQualityEnabled),
            buildIndexedFilename: (sequence, timestamp, url, originalFilename) => this.buildIndexedFilename(sequence, timestamp, url, originalFilename),
            extractFilenameFromUrl: (url) => this.extractFilenameFromUrl(url),
            formatLocalTimestamp: () => this.formatLocalTimestamp(),
            rememberRequestedFilename: (url, filename) => this.rememberRequestedFilename(url, filename),
            discardRequestedFilename: (url) => this.discardRequestedFilename(url),
            broadcast: (message) => this.sendMessageToAllExtensionPages(message)
        });
        this.singleImageDownloads = new SingleImageDownloadService({
            blobHost,
            registerBrowserDownload: async (registration) => {
                this.activeDownloads.set(registration.downloadId, {
                    imageData: registration.imageData,
                    settings: registration.settings,
                    startTime: Date.now(),
                    status: 'downloading',
                    isBatch: false,
                    blobLeaseJobId: registration.blobLeaseJobId,
                    targetTabId: registration.targetTabId,
                    imageId: registration.imageId,
                    requestedFilename: registration.requestedFilename
                });
                await this.singleDownloads.register({
                    downloadId: registration.downloadId,
                    targetTabId: registration.targetTabId,
                    imageId: registration.imageId,
                    requestedFilename: registration.requestedFilename,
                    blobLeaseJobId: registration.blobLeaseJobId
                });
            },
            removeTrackedDownload: (downloadId) => {
                this.activeDownloads.delete(downloadId);
            },
            rememberRequestedFilename: (url, filename) => this.rememberRequestedFilename(url, filename),
            discardRequestedFilename: (url) => this.discardRequestedFilename(url)
        });
        void this.cleanupOrphanSingleDownloads().catch((error) => {
            console.warn('Failed to reconcile single-image Blob jobs:', error);
        });

        this.init();
    }

    private async cleanupOrphanSingleDownloads(): Promise<void> {
        const activeSingleRecords = await this.singleDownloads.getRecords();
        for (const record of activeSingleRecords) {
            this.activeDownloads.set(record.downloadId, {
                imageData: { id: record.imageId ?? undefined, url: 'restored-single' }, settings: {},
                startTime: record.createdAt, status: 'downloading', isBatch: false,
                blobLeaseJobId: record.blobLeaseJobId, targetTabId: record.targetTabId,
                imageId: record.imageId, requestedFilename: record.requestedFilename
            });
        }
        const activeLeaseJobIds = activeSingleRecords
            .map((record) => record.blobLeaseJobId)
            .filter((jobId): jobId is string => typeof jobId === 'string' && jobId.length > 0);
        await cleanupOrphanSingleBlobJobs(this.blobHost, activeLeaseJobIds);
    }

    init() {
        this.setupEventListeners();
        this.setupContextMenu();
        this.setupDownloadHandlers();
        this.setupSidePanel();
        void this.cleanupLegacySettings();
    }

    async cleanupLegacySettings() {
        try {
            const legacySettings = await chrome.storage.sync.get('privacyMode');
            if (Object.prototype.hasOwnProperty.call(legacySettings, 'privacyMode')) {
                await chrome.storage.sync.remove('privacyMode');
                console.log('Removed legacy setting: privacyMode');
            }
        } catch (error) {
            console.warn('Failed to clean legacy settings:', error);
        }
    }

    setupEventListeners() {
        chrome.runtime.onInstalled.addListener((details) => {
            void this.handleInstallation(details);
        });

        chrome.runtime.onMessage.addListener((request: BackgroundRequest, sender, sendResponse) => {
            if (request?.target === OFFSCREEN_MESSAGE_TARGET) return false;
            void this.handleMessage(request, sender, sendResponse);
            return true;
        });

        chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
            this.handleTabUpdate(tabId, changeInfo, tab);
        });
        chrome.tabs.onRemoved.addListener((tabId) => {
            void this.batchCoordinator.handleTargetTabClosed(tabId);
            void this.singleDownloads.removeForTab(tabId);
        });
    }

    setupContextMenu() {
        chrome.contextMenus.removeAll(() => {
            chrome.contextMenus.create({
                id: 'pinvault-download-image',
                title: 'Collect with PinPinto',
                contexts: ['image'],
                documentUrlPatterns: [...PINTEREST_MATCH_PATTERNS]
            });
        });

        chrome.contextMenus.onClicked.addListener((info, tab) => {
            void this.handleContextMenuClick(info, tab);
        });
    }

    setupDownloadHandlers() {
        chrome.downloads.onChanged.addListener((downloadDelta) => {
            void this.handleDownloadChange(downloadDelta).catch((error) => {
                console.error('Error handling download change:', error);
            });
        });

        chrome.downloads.onDeterminingFilename.addListener((downloadItem, suggest) => {
            void this.handleDownloadFilename(downloadItem, suggest).catch((error) => {
                console.error('Error determining download filename:', error);
                suggest();
            });
            // The filename lookup waits for chrome.storage.session before suggesting.
            return true;
        });
    }

    setupSidePanel() {
        if (chrome.sidePanel) {
            try {
                chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
            } catch (error) {
                console.log('Side panel API not fully available:', error);
            }
        }
    }

    async handleInstallation(details: chrome.runtime.InstalledDetails) {
        if (details.reason === 'install') {
            const defaults = {
                language: 'en',
                filenameFormat: 'title_date',
                highQuality: true,
                autoScroll: false,
                downloadAsZip: true,
                singleImageDownloadMethod: 'aria2',
                batchDownloadMethod: 'browser',
                maxConcurrentDownloads: 3,
                downloadPath: ''
            };
            const changedDuringInstall = new Set<string>();
            const trackSyncChange = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
                if (areaName !== 'sync') return;
                for (const key of Object.keys(changes)) {
                    changedDuringInstall.add(key);
                }
            };
            const storageOnChanged = chrome.storage?.onChanged;
            if (typeof storageOnChanged?.addListener === 'function') {
                storageOnChanged.addListener(trackSyncChange);
            }
            try {
                const existing = await chrome.storage.sync.get(Object.keys(defaults));
                const missing: Record<string, unknown> = {};
                for (const [key, value] of Object.entries(defaults)) {
                    if (!Object.prototype.hasOwnProperty.call(existing, key) && !changedDuringInstall.has(key)) {
                        missing[key] = value;
                    }
                }
                if (Object.keys(missing).length > 0) {
                    await chrome.storage.sync.set(missing);
                }
            } finally {
                if (typeof storageOnChanged?.removeListener === 'function') {
                    storageOnChanged.removeListener(trackSyncChange);
                }
            }

            console.log('PinPinto installed successfully!');
        } else if (details.reason === 'update') {
            this.handleUpdate(details.previousVersion);
        }
    }

    handleUpdate(previousVersion?: string) {
        console.log(`Updated from version ${previousVersion ?? 'unknown'}`);
    }

    async handleMessage(
        request: BackgroundRequest,
        sender: chrome.runtime.MessageSender,
        sendResponse: (response?: unknown) => void
    ) {
        try {
            if (typeof __PINPINTO_E2E__ !== 'undefined'
                && __PINPINTO_E2E__
                && request.action === 'pinpintoE2EBlobProbe') {
                const jobId = `e2e-probe-${Date.now()}`;
                const urls = (Array.isArray(request.urls) ? request.urls : [request.url])
                    .filter((url): url is string => typeof url === 'string' && url.length > 0);
                await this.blobHost.start({
                    jobId,
                    maxConcurrency: 6,
                    entries: urls.map((url, index) => ({
                        imageId: `e2e-probe-${index + 1}`,
                        sequence: index + 1,
                        sourceUrl: url,
                        candidateUrls: [url],
                        filename: `probe-${index + 1}.svg`
                    }))
                });
                const result = await this.blobHost.result(jobId);
                await this.blobHost.release(jobId);
                sendResponse({ success: true, result });
                return;
            }

            if (isAria2SettingsAction(request.action)) {
                sendResponse(await handleAria2SettingsMessage(request, sender));
                return;
            }
            switch (request.action) {
                case 'ping':
                    sendResponse({ status: 'ready', timestamp: Date.now() });
                    break;

                case 'downloadImage': {
                    const result = await this.downloadSingleImage(
                        request.imageData ?? {},
                        request.settings ?? {},
                        sender.tab?.id,
                        request.imageData?.id
                    );
                    if (result.success && result.method === 'external') {
                        await this.singleDownloads.ignoreUntrackedDownload(result.downloadId);
                        await this.runtimeState.rememberExternalDownload(result.downloadId);
                        const { downloadId: _downloadId, ...response } = result;
                        sendResponse(response);
                    } else {
                        sendResponse(result);
                    }
                    break;
                }

                case 'downloadImages':
                    sendResponse(await this.batchCoordinator.start(request as StartBatchRequest, sender.tab?.id));
                    break;

                case 'getBatchTaskState': {
                    const snapshot = await this.batchCoordinator.getSnapshot();
                    sendResponse({
                        snapshot,
                        matchesTargetTab: sender.tab?.id === undefined || snapshot?.targetTabId === sender.tab.id
                    });
                    break;
                }

                case 'autoBatchWindowReady':
                    sendResponse({ accepted: await this.batchCoordinator.acceptAutoBatchWindow(request as AutoBatchWindowRequest, sender.tab?.id) });
                    break;

                case 'finishAutoBatchSession':
                    sendResponse({ success: await this.batchCoordinator.finishAutoSession(request.jobId, sender.tab?.id) });
                    break;

                case 'stopAutoBatchAfterCurrent':
                    sendResponse({
                        success: await this.batchCoordinator.stopAutoBatchAfterCurrent(
                            request.jobId,
                            request.continueAutoScroll === true
                        )
                    });
                    break;

                case 'cancelDownload':
                    if (typeof request.downloadId === 'number') {
                        await this.cancelDownload(request.downloadId);
                    } else {
                        // Preserve single-image downloads when legacy callers request a generic cancel.
                        // Batch-stop UI should only terminate the active ZIP job, not unrelated downloads.
                        await this.batchCoordinator.cancel(request.jobId);
                    }
                    sendResponse({ success: true });
                    break;

                case 'cancelCurrentBatch':
                    sendResponse({ success: await this.batchCoordinator.cancel(request.jobId) });
                    break;

                case 'pageStatsChanged':
                    sendResponse({ received: true });
                    break;

                default:
                    console.warn('Background: Unknown action:', request.action);
                    sendResponse({ error: 'Unknown action' });
            }
        } catch (error) {
            console.error('Error handling message:', error);
            const errorMessage = error instanceof Error ? error.message : String(error);
            sendResponse({ error: errorMessage });
        }
    }

    handleTabUpdate(tabId: number, changeInfo: { status?: string }, tab: chrome.tabs.Tab) {
        if (changeInfo.status === 'complete' && tab.url && this.isPinterestUrl(tab.url)) {
            const contentScriptFile = this.getPrimaryContentScriptFile();
            if (!contentScriptFile) {
                console.warn('Background: No content script path found in manifest.');
                return;
            }

            chrome.scripting.executeScript({
                target: { tabId },
                func: () => window.pinVaultContentLoaded || false
            }).then((results) => {
                if (!results[0]?.result) {
                    chrome.scripting.executeScript({
                        target: { tabId },
                        files: [contentScriptFile]
                    }).catch((error: Error) => {
                        console.log('Content script injection skipped:', error.message);
                    });
                }
            }).catch(() => {
                chrome.scripting.executeScript({
                    target: { tabId },
                    files: [contentScriptFile]
                }).catch((err: Error) => {
                    console.log('Content script injection failed:', err.message);
                });
            });
        }
    }

    getPrimaryContentScriptFile(): string | null {
        const contentScripts = chrome.runtime.getManifest().content_scripts;
        const firstEntry = contentScripts && contentScripts[0];
        const firstScript = firstEntry?.js?.[0];
        return typeof firstScript === 'string' && firstScript.length > 0 ? firstScript : null;
    }

    async handleContextMenuClick(info: chrome.contextMenus.OnClickData, tab?: chrome.tabs.Tab) {
        let language: 'en' | 'zh' = 'en';
        const sendFeedback = async (kind: 'success' | 'error', enMessage: string, zhMessage?: string) => {
            if (typeof tab?.id !== 'number') return;
            const message = language === 'zh' && zhMessage ? zhMessage : enMessage;
            await chrome.tabs.sendMessage(tab.id, {
                action: 'contextMenuFeedback',
                kind,
                message
            }).catch(() => {});
        };

        try {
            const settings = await chrome.storage.sync.get({
                language: 'en',
                filenameFormat: 'title_date',
                highQuality: true,
                singleImageDownloadMethod: 'aria2'
            });
            language = normalizeLanguage(settings.language);

            const imageUrl = info.srcUrl;
            if (!imageUrl || !this.isPinterestImageUrl(imageUrl)) {
                return;
            }

            const imageData: SingleImageData = {
                url: settings.highQuality === false ? imageUrl : this.getHighQualityUrl(imageUrl),
                title: this.extractTitleFromUrl(imageUrl) || 'Pinterest Image',
                board: 'Pinterest',
                originalFilename: this.extractFilenameFromUrl(imageUrl)
            };

            const result = await this.downloadSingleImage(imageData, settings, tab?.id ?? null);
            if (result.success && result.method === 'external') {
                await this.singleDownloads.ignoreUntrackedDownload(result.downloadId);
                await this.runtimeState.rememberExternalDownload(result.downloadId);
            }

            if (result.success) {
                await sendFeedback('success', 'PinPinto download started.', 'PinPinto 已开始下载。');
            } else {
                await sendFeedback('error', 'PinPinto download failed. Check your settings and try again.', 'PinPinto 下载失败，请检查设置后重试。');
            }
        } catch (error) {
            console.error('Error handling context menu click:', error);
            await sendFeedback('error', 'PinPinto download failed. Check your settings and try again.', 'PinPinto 下载失败，请检查设置后重试。');
        }
    }

    async downloadSingleImage(
        imageData: SingleImageData,
        settings: SingleImageSettings,
        targetTabId: number | null = null,
        imageId: string | null = null
    ): Promise<SingleImageDownloadResult> {
        return this.singleImageDownloads.start({ imageData, settings, targetTabId: targetTabId ?? null, imageId: imageId ?? null });
    }

    normalizeImageUrlForDeduplication(image: DownloadImage, settings: Record<string, unknown>): string {
        return normalizeImageUrlForDeduplicationHelper(image, settings, (url) => this.getHighQualityUrl(url));
    }

    getDownloadCandidateUrls(rawUrl: string, highQualityEnabled: boolean): string[] {
        return getDownloadCandidateUrlsHelper(rawUrl, highQualityEnabled, (url) => this.getHighQualityUrl(url));
    }

    async cancelDownload(downloadId: number) {
        try {
            await chrome.downloads.cancel(downloadId);
            this.activeDownloads.delete(downloadId);
        } catch (error) {
            console.error('Error canceling download:', error);
            throw error;
        }
    }

    async sendMessageToAllExtensionPages(message: Record<string, unknown>) {
        try {
            if (typeof chrome.runtime?.sendMessage === 'function') {
                await Promise.resolve(chrome.runtime.sendMessage(message)).catch(() => {
                    // Ignore when no popup or sidebar view is currently open.
                });
            }
        } catch (error) {
            console.log('Error sending message to extension pages:', error);
        }
    }

    async handleDownloadChange(downloadDelta: chrome.downloads.DownloadDelta) {
        await this.runtimeState.waitUntilReady();
        const downloadId = downloadDelta.id;
        const downloadInfo = this.activeDownloads.get(downloadId);
        const state = downloadDelta.state?.current;

        if (
            (state === 'complete' || state === 'interrupted')
            && await this.runtimeState.consumeExternalDownload(downloadId)
        ) {
            return;
        }

        const batchHandled = this.batchCoordinator.handleDownloadChange(downloadDelta, downloadInfo);
        if (state !== 'complete' && state !== 'interrupted') return;
        if (!batchHandled && !downloadInfo?.isBatch) {
            void this.singleDownloads.handleTerminal(
                downloadId,
                state,
                downloadDelta.error?.current || (state === 'interrupted' ? 'Download interrupted' : undefined)
            );
        }
    }

    async handleDownloadFilename(
        downloadItem: chrome.downloads.DownloadItem,
        suggest: (suggestion?: chrome.downloads.FilenameSuggestion) => void
    ) {
        await this.runtimeState.waitUntilReady();
        const extensionId = typeof chrome.runtime?.id === 'string' ? chrome.runtime.id : '';
        if (downloadItem.byExtensionId && extensionId && downloadItem.byExtensionId !== extensionId) {
            suggest();
            return;
        }
        const downloadInfo = this.activeDownloads.get(downloadItem.id);
        const ownedByExtension = Boolean(downloadInfo) || (Boolean(extensionId) && downloadItem.byExtensionId === extensionId);

        if (downloadInfo?.requestedFilename) {
            await this.runtimeState.discardRequestedFilename(downloadItem.url);
            suggest({
                filename: downloadInfo.requestedFilename,
                conflictAction: 'uniquify'
            });
            return;
        }

        const pendingFilename = await this.runtimeState.takeRequestedFilename(downloadItem.url, ownedByExtension);
        if (pendingFilename) {
            suggest({
                filename: pendingFilename,
                conflictAction: 'uniquify'
            });
        } else if (downloadInfo && typeof downloadInfo.settings.customPath === 'string' && downloadInfo.settings.customPath) {
            suggest({
                filename: downloadInfo.settings.customPath + '/' + downloadItem.filename,
                conflictAction: 'uniquify'
            });
        } else {
            suggest();
        }
    }

    formatLocalTimestamp(date = new Date()): string {
        return formatLocalTimestampHelper(date);
    }

    buildIndexedFilename(sequence: number, timestamp: string, url: string, originalFilename?: string): string {
        return buildIndexedFilenameHelper(sequence, timestamp, url, originalFilename);
    }

    async rememberRequestedFilename(url: string, filename: string) {
        await this.runtimeState.rememberRequestedFilename(url, filename);
    }

    async discardRequestedFilename(url: string) {
        await this.runtimeState.discardRequestedFilename(url);
    }

    getHighQualityUrl(url: string): string {
        if (url.includes('pinimg.com')) {
            return getHighQualityUrlHelper(url);
        }
        return url;
    }

    isPinterestUrl(url: string): boolean {
        return isPinterestPageUrl(url);
    }

    isPinterestImageUrl(url: string): boolean {
        return url.includes('pinimg.com') || url.includes('pinterest.com');
    }

    extractTitleFromUrl(url: string): string {
        const urlParts = url.split('/');
        const filename = urlParts[urlParts.length - 1] ?? '';
        return (filename.split('.')[0] ?? '').replace(/[_\-]/g, ' ');
    }

    extractFilenameFromUrl(url: string): string {
        return extractFilenameFromUrlHelper(url);
    }
}

// Initialize background script
new PinVaultProBackground();
