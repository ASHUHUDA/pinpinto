import {
    clearAllImagesOnPage as clearAllImagesOnPageCore,
    fallbackUpdateStatsShared,
    getSharedSettings,
    startDownloadShared,
    toggleAutoBatchDownloadShared,
    toggleAutoScrollShared,
    type SharedDownloadAdapter
} from '../shared/download-actions-core';

type PopupDownloadController = {
    language: 'en' | 'zh';
    isBatchingNow: boolean;
    isAutoScrolling: boolean;
    autoScrollStatsTimer: number | null;
    getActivePinterestTab: () => Promise<chrome.tabs.Tab | null>;
    rememberSidebarTargetTab: (tabId: number | null) => Promise<void>;
    ensureContentScriptInjected: (tabId: number) => Promise<boolean>;
    updateStatsDisplay: (total: number, selected: number) => void;
    saveSetting: (key: string, value: any) => Promise<void>;
    setAutoScrollUi: (enabled: boolean) => void;
    setAutoBatchUi: (enabled: boolean) => void;
    updateImageCounts: () => Promise<void>;
    startDownload: (options?: { autoBatchMode?: boolean; batchStartIndex?: number; batchEndIndex?: number }) => Promise<boolean>;
    toggleAutoScroll: (enabled: boolean) => Promise<void>;
    startBatchTask: (request: Record<string, unknown>) => Promise<{ accepted: boolean; jobId: string; reason?: string }>;
    cancelBatchTask: () => Promise<boolean>;
    stopBatchAfterCurrent: (continueAutoScroll: boolean) => Promise<boolean>;
};

function createAdapter(controller: PopupDownloadController): SharedDownloadAdapter {
    return {
        controller,
        resolveTab: () => controller.getActivePinterestTab(),
        refreshStats: () => controller.updateImageCounts(),
        onOrdinaryAutoScrollStarted: () => {
            controller.isAutoScrolling = true;
        },
        onOrdinaryAutoScrollStopped: () => {
            controller.isAutoScrolling = false;
        },
        messages: {
            openPinterestFirst: controller.language === 'zh' ? '请先打开 Pinterest。' : 'Please open Pinterest first.',
            noSelectedImages: controller.language === 'zh' ? '请先选图。' : 'Please select images first.',
            anotherBatchRunning: controller.language === 'zh' ? '已有批量任务正在运行。' : 'Another batch task is already running.',
            downloadFailedPrefix: controller.language === 'zh' ? '下载失败：' : 'Download failed: '
        }
    };
}

async function saveAutoOptionsDisabled(controller: PopupDownloadController) {
    await Promise.all([
        controller.saveSetting('autoScroll', false),
        controller.saveSetting('autoBatchDownload', false)
    ]);
}

function setAutoBatchUi(enabled: boolean) {
    const toggle = document.getElementById('autoBatchToggle') as HTMLInputElement | null;
    if (toggle) toggle.checked = enabled;
}

function clearAutoScrollTimer(controller: PopupDownloadController) {
    if (controller.autoScrollStatsTimer) {
        clearInterval(controller.autoScrollStatsTimer);
        controller.autoScrollStatsTimer = null;
    }
}

function setAutoOptionsDisabled(controller: PopupDownloadController) {
    controller.isAutoScrolling = false;
    controller.isBatchingNow = false;
    clearAutoScrollTimer(controller);
    controller.setAutoScrollUi(false);
    setAutoBatchUi(false);
}

function setGracefulStopUi(controller: PopupDownloadController, continueAutoScroll: boolean) {
    controller.isAutoScrolling = continueAutoScroll;
    clearAutoScrollTimer(controller);
    controller.setAutoScrollUi(continueAutoScroll);
    controller.setAutoBatchUi(false);
}

export async function toggleAutoBatchDownload(controller: PopupDownloadController, enabled: boolean) {
    await toggleAutoBatchDownloadShared(controller, enabled);
}

export async function clearAllImagesOnPage(_controller: PopupDownloadController, tabId: number) {
    await clearAllImagesOnPageCore(tabId);
}

export async function updateImageCounts(controller: PopupDownloadController) {
    try {
        const tab = await controller.getActivePinterestTab();
        if (!tab?.id || !tab.url) {
            controller.updateStatsDisplay(0, 0);
            return;
        }

        await controller.rememberSidebarTargetTab(tab.id);
        await controller.ensureContentScriptInjected(tab.id);

        const response = await chrome.tabs.sendMessage(tab.id, { action: 'getImageCounts' });
        if (response && response.total !== undefined) {
            controller.updateStatsDisplay(response.total, response.selected?.length || 0);
            return;
        }

        await fallbackUpdateStats(controller, tab.id);
    } catch (error) {
        console.error('Error updating image counts:', error);
        try {
            const tab = await controller.getActivePinterestTab();
            if (tab?.id) {
                await fallbackUpdateStats(controller, tab.id);
            }
        } catch (fallbackError) {
            console.error('Fallback stats update failed:', fallbackError);
        }
    }
}

export async function fallbackUpdateStats(controller: PopupDownloadController, tabId: number) {
    await fallbackUpdateStatsShared(controller, tabId);
}

export async function selectAllImages(controller: PopupDownloadController) {
    try {
        const tab = await controller.getActivePinterestTab();
        if (!tab?.id) return;

        await controller.ensureContentScriptInjected(tab.id);
        await chrome.tabs.sendMessage(tab.id, { action: 'selectAllImages' });
        await controller.updateImageCounts();
    } catch (error) {
        console.error('Error selecting all images:', error);
    }
}

export async function deselectAllImages(controller: PopupDownloadController) {
    try {
        const tab = await controller.getActivePinterestTab();
        if (!tab?.id) return;

        await controller.ensureContentScriptInjected(tab.id);
        await clearAllImagesOnPage(controller, tab.id);
        controller.isBatchingNow = false;
        await controller.updateImageCounts();
    } catch (error) {
        console.error('Error deselecting images:', error);
    }
}

export async function toggleAutoScroll(
    controller: PopupDownloadController,
    enabled: boolean
) {
    try {
        await toggleAutoScrollShared(
            createAdapter(controller),
            enabled,
            () => clearAutoScrollTimer(controller),
            (continueAutoScroll) => setGracefulStopUi(controller, continueAutoScroll)
        );
    } catch (error) {
        console.error('Error toggling auto scroll:', error);
    }
}

export async function startDownload(
    controller: PopupDownloadController,
    options: { autoBatchMode?: boolean; batchStartIndex?: number; batchEndIndex?: number } = {}
) {
    return startDownloadShared(createAdapter(controller), options, {
        showProgress: () => showProgress(controller),
        hideProgress: () => hideProgress(controller),
        updateProgress: (progress, details) => updateProgress(controller, progress, details)
    });
}

export function cancelDownload(controller: PopupDownloadController) {
    void controller.cancelBatchTask();
    setAutoOptionsDisabled(controller);
    void saveAutoOptionsDisabled(controller);
    hideProgress(controller);
}

export function showProgress(controller: PopupDownloadController) {
    const progressSection = document.getElementById('progressSection');
    const progressFill = document.getElementById('progressFill') as HTMLProgressElement | null;
    const progressText = document.getElementById('progressText');
    const progressDetails = document.getElementById('progressDetails');

    if (progressSection) progressSection.style.display = 'block';
    if (progressFill) progressFill.value = 0;
    if (progressText) progressText.textContent = '0%';
    if (progressDetails) progressDetails.textContent = controller.language === 'zh' ? '准备下载...' : 'Preparing download...';
}

export function hideProgress(_controller: PopupDownloadController) {
    const progressSection = document.getElementById('progressSection');
    if (progressSection) progressSection.style.display = 'none';
}

export function updateProgress(_controller: PopupDownloadController, progress: number, details: string) {
    const progressFill = document.getElementById('progressFill') as HTMLProgressElement | null;
    const progressText = document.getElementById('progressText');
    const progressDetails = document.getElementById('progressDetails');

    if (progressFill) progressFill.value = Math.max(0, Math.min(100, progress));
    if (progressText) progressText.textContent = `${Math.round(progress)}%`;
    if (progressDetails) progressDetails.textContent = details;
}

export async function getSettings() {
    return getSharedSettings();
}
