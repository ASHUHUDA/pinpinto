import { normalizeAutoBatchLimit, normalizeAutoBatchTotalBatches } from './download-batching';
import { SHARED_DOWNLOAD_SETTINGS_DEFAULTS } from './download-settings';

export type BatchStartResponse = { accepted: boolean; jobId: string; reason?: string };

export type SharedDownloadController = {
    isBatchingNow: boolean;
    autoScrollStatsTimer: number | null;
    ensureContentScriptInjected: (tabId: number) => Promise<boolean>;
    updateStatsDisplay: (total: number, selected: number) => void;
    saveSetting: (key: string, value: unknown) => Promise<void>;
    setAutoScrollUi: (enabled: boolean) => void;
    setAutoBatchUi: (enabled: boolean) => void;
    startDownload: (options?: { autoBatchMode?: boolean; batchStartIndex?: number; batchEndIndex?: number }) => Promise<boolean>;
    toggleAutoScroll: (enabled: boolean) => Promise<void>;
    startBatchTask: (request: Record<string, unknown>) => Promise<BatchStartResponse>;
    cancelBatchTask: () => Promise<boolean>;
    stopBatchAfterCurrent: (continueAutoScroll: boolean) => Promise<boolean>;
};

export type SharedDownloadAdapter = {
    controller: SharedDownloadController;
    resolveTab: () => Promise<chrome.tabs.Tab | null>;
    refreshStats: () => Promise<void>;
    onTabResolved?: (tab: chrome.tabs.Tab) => Promise<void>;
    onOrdinaryAutoScrollStarted?: () => void;
    onOrdinaryAutoScrollStopped?: () => void;
    messages: {
        openPinterestFirst: string;
        noSelectedImages: string;
        anotherBatchRunning: string;
        downloadFailedPrefix: string;
    };
};

export async function clearAllImagesOnPage(tabId: number): Promise<void> {
    try {
        await chrome.tabs.sendMessage(tabId, { action: 'clearAllImages' });
    } catch {
        // Ignore and continue with best effort.
    }
}

export async function getSharedSettings() {
    try {
        return await chrome.storage.sync.get(SHARED_DOWNLOAD_SETTINGS_DEFAULTS);
    } catch (error) {
        console.error('Error getting settings:', error);
        return { ...SHARED_DOWNLOAD_SETTINGS_DEFAULTS };
    }
}

export async function getCurrentAutoBatchLimit(
    saveSetting: (key: string, value: unknown) => Promise<void>,
    storedValue: unknown
): Promise<number> {
    const input = document.getElementById('autoBatchLimit') as HTMLInputElement | null;
    const limit = normalizeAutoBatchLimit(input?.value ?? storedValue);
    if (input) input.value = String(limit);
    if (normalizeAutoBatchLimit(storedValue) !== limit) {
        await saveSetting('autoBatchLimit', limit);
    }
    return limit;
}

export async function getCurrentAutoBatchTotalBatches(
    saveSetting: (key: string, value: unknown) => Promise<void>,
    storedValue: unknown
): Promise<number> {
    const input = document.getElementById('autoBatchTotalBatches') as HTMLInputElement | null;
    const totalBatches = normalizeAutoBatchTotalBatches(input?.value ?? storedValue);
    if (input) input.value = totalBatches > 0 ? String(totalBatches) : '';
    if (normalizeAutoBatchTotalBatches(storedValue) !== totalBatches) {
        await saveSetting('autoBatchTotalBatches', totalBatches);
    }
    return totalBatches;
}

export async function fallbackUpdateStatsShared(
    controller: Pick<SharedDownloadController, 'updateStatsDisplay'>,
    tabId: number
): Promise<void> {
    const results = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
            if (window.pinVaultContent) {
                window.pinVaultContent.scanForImages();
                return {
                    total: window.pinVaultContent.session.imageElements.size,
                    selected: window.pinVaultContent.session.selectedImages.size
                };
            }

            const images = document.querySelectorAll('img[src*="pinimg.com"], img[data-src*="pinimg.com"]');
            const selected = document.querySelectorAll('img[data-pinvault-selected="true"]');
            return {
                total: images.length,
                selected: selected.length
            };
        }
    });

    const firstResult = results?.[0]?.result;
    if (firstResult) {
        controller.updateStatsDisplay(firstResult.total, firstResult.selected);
    }
}

export async function toggleAutoBatchDownloadShared(
    controller: Pick<
        SharedDownloadController,
        'saveSetting' | 'setAutoScrollUi' | 'setAutoBatchUi' | 'toggleAutoScroll' | 'stopBatchAfterCurrent'
    >,
    enabled: boolean
): Promise<void> {
    if (enabled) {
        await controller.saveSetting('autoScroll', true);
        await controller.saveSetting('autoBatchDownload', true);
        controller.setAutoScrollUi(true);
        controller.setAutoBatchUi(true);
        await controller.toggleAutoScroll(true);
        return;
    }

    await controller.saveSetting('autoBatchDownload', false);
    await controller.saveSetting('autoScroll', true);
    controller.setAutoBatchUi(false);
    controller.setAutoScrollUi(true);
    await controller.stopBatchAfterCurrent(true);
}

export async function toggleAutoScrollShared(
    adapter: SharedDownloadAdapter,
    enabled: boolean,
    clearAutoScrollTimer: () => void,
    setGracefulStopUi: (continueAutoScroll: boolean) => void
): Promise<void> {
    const { controller } = adapter;
    const settings = await getSharedSettings();

    if (!enabled) {
        const shouldStopBatchTask = controller.isBatchingNow || settings.autoBatchDownload === true;
        if (shouldStopBatchTask) {
            await controller.saveSetting('autoScroll', false);
            await controller.saveSetting('autoBatchDownload', false);
            setGracefulStopUi(false);
            await controller.stopBatchAfterCurrent(false);
            return;
        }

        const tab = await adapter.resolveTab();
        if (tab?.id && tab.url) {
            await controller.ensureContentScriptInjected(tab.id);
            await chrome.tabs.sendMessage(tab.id, { action: 'stopAutoScroll' });
        }

        adapter.onOrdinaryAutoScrollStopped?.();
        clearAutoScrollTimer();
        controller.setAutoScrollUi(false);
        controller.setAutoBatchUi(false);
        await controller.saveSetting('autoScroll', false);
        setTimeout(() => void adapter.refreshStats(), 500);
        return;
    }

    const tab = await adapter.resolveTab();
    if (!tab?.id || !tab.url) return;

    await controller.ensureContentScriptInjected(tab.id);

    if (settings.autoBatchDownload === true) {
        controller.isBatchingNow = true;
        const started = await controller.startDownload({ autoBatchMode: true });
        if (!started) controller.isBatchingNow = false;
        controller.setAutoScrollUi?.(started);
        await controller.saveSetting('autoScroll', started);
        return;
    }

    await chrome.tabs.sendMessage(tab.id, { action: 'startAutoScroll' });
    adapter.onOrdinaryAutoScrollStarted?.();
    clearAutoScrollTimer();
    controller.isBatchingNow = false;

    controller.autoScrollStatsTimer = window.setInterval(async () => {
        if (controller.isBatchingNow) return;
        const targetTab = await adapter.resolveTab();
        if (!targetTab?.id) return;
        await controller.ensureContentScriptInjected(targetTab.id);
        await adapter.refreshStats();
    }, 1000);

    controller.setAutoScrollUi(enabled);
    await controller.saveSetting('autoScroll', enabled);
}

export async function startDownloadShared(
    adapter: SharedDownloadAdapter,
    options: { autoBatchMode?: boolean },
    ui: {
        showProgress: () => void;
        hideProgress: () => void;
        updateProgress: (progress: number, details: string) => void;
    }
): Promise<boolean> {
    const autoBatchMode = options.autoBatchMode === true;
    const { controller } = adapter;

    try {
        const tab = await adapter.resolveTab();
        if (!tab?.id || !tab.url) {
            if (!autoBatchMode) alert(adapter.messages.openPinterestFirst);
            return false;
        }

        await adapter.refreshStats();
        const settings = await getSharedSettings();

        if (autoBatchMode) {
            ui.showProgress();
            const autoBatchLimit = await getCurrentAutoBatchLimit(
                (key, value) => controller.saveSetting(key, value),
                settings.autoBatchLimit
            );
            const autoBatchTotalBatches = await getCurrentAutoBatchTotalBatches(
                (key, value) => controller.saveSetting(key, value),
                settings.autoBatchTotalBatches
            );
            const autoSettings = { ...settings, autoBatchLimit, autoBatchTotalBatches };
            const response = await controller.startBatchTask({
                mode: 'auto',
                targetTabId: tab.id,
                settings: autoSettings,
                autoBatchLimit,
                autoBatchTotalBatches
            });
            if (!response.accepted) {
                ui.updateProgress(100, adapter.messages.anotherBatchRunning);
                controller.isBatchingNow = false;
                return false;
            }
            return true;
        }

        let selectedImages: unknown[] = [];
        try {
            await controller.ensureContentScriptInjected(tab.id);
            const response = await chrome.tabs.sendMessage(tab.id, {
                action: 'getSelectedImages',
                settings
            });
            if (response?.images?.length) {
                selectedImages = response.images;
            }
        } catch {
            // Ignore and use script execution fallback.
        }

        if (selectedImages.length === 0) {
            selectedImages = await extractFallbackSelectedImages(tab.id);
        }

        if (selectedImages.length === 0) {
            alert(adapter.messages.noSelectedImages);
            return false;
        }

        ui.showProgress();
        const response = await controller.startBatchTask({
            mode: 'manual',
            targetTabId: tab.id,
            images: selectedImages,
            downloadAsZip: settings.downloadAsZip,
            settings
        });
        if (!response.accepted) {
            ui.updateProgress(100, adapter.messages.anotherBatchRunning);
            return false;
        }
        return true;
    } catch (error) {
        console.error('Error starting download:', error);
        const errorText = `${adapter.messages.downloadFailedPrefix}${error instanceof Error ? error.message : String(error)}`;
        ui.updateProgress(100, errorText);
        if (!autoBatchMode) {
            alert(errorText);
            ui.hideProgress();
        } else {
            controller.isBatchingNow = false;
        }
        return false;
    }
}

async function extractFallbackSelectedImages(tabId: number): Promise<unknown[]> {
    const results = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
            const selected = document.querySelectorAll('img[data-pinvault-selected="true"]');
            const imageData: Array<{
                id: string;
                url: string;
                title: string;
                board: string;
                domain: string;
                originalFilename: string | undefined;
            }> = [];

            selected.forEach((img, index) => {
                const image = img as HTMLImageElement;
                if (image.src && image.src.includes('pinimg.com')) {
                    imageData.push({
                        id: `img_${Date.now()}_${index}`,
                        url: image.src,
                        title: image.alt || image.title || `Pinterest 图片 ${index + 1}`,
                        board: document.title || 'Pinterest',
                        domain: window.location.hostname,
                        originalFilename: image.src.split('/').pop()
                    });
                }
            });

            return imageData;
        }
    });

    return results?.[0]?.result ?? [];
}
