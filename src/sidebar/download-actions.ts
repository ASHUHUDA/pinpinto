import {
    clearAllImagesOnPage as clearAllImagesOnPageCore,
    fallbackUpdateStatsShared,
    getSharedSettings,
    startDownloadShared,
    toggleAutoBatchDownloadShared,
    toggleAutoScrollShared,
    type SharedDownloadAdapter
} from '../shared/download-actions-core';

type SidebarDownloadController = {
    isBatchingNow: boolean;
    autoScrollStatsTimer: number | null;
    resolveTargetTab: () => Promise<chrome.tabs.Tab | null>;
    ensureContentScriptInjected: (tabId: number) => Promise<boolean>;
    updateStatsDisplay: (total: number, selected: number) => void;
    updateStats: () => Promise<void>;
    saveSetting: (key: string, value: unknown) => Promise<void>;
    setAutoScrollUi: (enabled: boolean) => void;
    setAutoBatchUi: (enabled: boolean) => void;
    startDownload: (options?: { autoBatchMode?: boolean; batchStartIndex?: number; batchEndIndex?: number }) => Promise<boolean>;
    toggleAutoScroll: (enabled: boolean) => Promise<void>;
    startBatchTask: (request: Record<string, unknown>) => Promise<{ accepted: boolean; jobId: string; reason?: string }>;
    cancelBatchTask: () => Promise<boolean>;
    stopBatchAfterCurrent: (continueAutoScroll: boolean) => Promise<boolean>;
    t: (key: string) => string;
};

function createAdapter(controller: SidebarDownloadController): SharedDownloadAdapter {
    return {
        controller,
        resolveTab: () => controller.resolveTargetTab(),
        refreshStats: () => controller.updateStats(),
        messages: {
            openPinterestFirst: controller.t('alert.openPinterestFirst'),
            noSelectedImages: controller.t('alert.noImages'),
            anotherBatchRunning: 'Another batch task is already running.',
            downloadFailedPrefix: `${controller.t('alert.downloadFailed')} `
        }
    };
}

async function saveAutoOptionsDisabled(controller: SidebarDownloadController) {
    await Promise.all([
        controller.saveSetting('autoScroll', false),
        controller.saveSetting('autoBatchDownload', false)
    ]);
}

function setToggleChecked(id: string, checked: boolean) {
    const toggle = document.getElementById(id) as HTMLInputElement | null;
    if (toggle) toggle.checked = checked;
}

function clearAutoScrollTimer(controller: SidebarDownloadController) {
    if (controller.autoScrollStatsTimer) {
        clearInterval(controller.autoScrollStatsTimer);
        controller.autoScrollStatsTimer = null;
    }
}

function setAutoOptionsDisabled(controller: SidebarDownloadController) {
    controller.isBatchingNow = false;
    clearAutoScrollTimer(controller);
    setToggleChecked('autoScrollToggle', false);
    setToggleChecked('autoBatchToggle', false);
}

function setGracefulStopUi(controller: SidebarDownloadController, continueAutoScroll: boolean) {
    clearAutoScrollTimer(controller);
    controller.setAutoScrollUi(continueAutoScroll);
    controller.setAutoBatchUi(false);
}

export async function toggleAutoBatchDownload(controller: SidebarDownloadController, enabled: boolean) {
    await toggleAutoBatchDownloadShared(controller, enabled);
}

export async function clearAllImagesOnPage(_controller: SidebarDownloadController, tabId: number) {
    await clearAllImagesOnPageCore(tabId);
}

export async function fallbackUpdateStats(controller: SidebarDownloadController, tabId: number) {
    await fallbackUpdateStatsShared(controller, tabId);
}

export async function selectAll(controller: SidebarDownloadController) {
    try {
        const tab = await controller.resolveTargetTab();
        if (!tab?.id || !tab.url) return;

        await controller.ensureContentScriptInjected(tab.id);
        await chrome.tabs.sendMessage(tab.id, { action: 'selectAllImages' });
        controller.updateStats();
    } catch (error) {
        console.error('Error selecting all:', error);
    }
}

export async function deselectAll(controller: SidebarDownloadController) {
    try {
        const tab = await controller.resolveTargetTab();
        if (!tab?.id || !tab.url) return;

        await controller.ensureContentScriptInjected(tab.id);
        await clearAllImagesOnPage(controller, tab.id);
        controller.isBatchingNow = false;
        controller.updateStats();
    } catch (error) {
        console.error('Error deselecting all:', error);
    }
}

export async function toggleAutoScroll(
    controller: SidebarDownloadController,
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
        console.error('Error toggling auto-scroll:', error);
    }
}

export async function startDownload(
    controller: SidebarDownloadController,
    options: { autoBatchMode?: boolean; batchStartIndex?: number; batchEndIndex?: number } = {}
) {
    return startDownloadShared(createAdapter(controller), options, {
        showProgress: () => showProgress(controller),
        hideProgress: () => hideProgress(controller),
        updateProgress: (progress, details) => updateProgress(controller, progress, details)
    });
}

export function showProgress(controller: SidebarDownloadController) {
    const progressSection = document.getElementById('progressSection');
    const progressFill = document.getElementById('progressFill') as HTMLProgressElement | null;
    const progressText = document.getElementById('progressText');
    const progressDetails = document.getElementById('progressDetails');

    if (progressSection) progressSection.style.display = 'block';
    if (progressFill) progressFill.value = 0;
    if (progressText) progressText.textContent = '0%';
    if (progressDetails) progressDetails.textContent = controller.t('progress.preparing');
}

export function hideProgress(_controller: SidebarDownloadController) {
    const progressSection = document.getElementById('progressSection');
    if (progressSection) progressSection.style.display = 'none';
}

export function updateProgress(_controller: SidebarDownloadController, progress: number, details: string) {
    const progressFill = document.getElementById('progressFill') as HTMLProgressElement | null;
    const progressText = document.getElementById('progressText');
    const progressDetails = document.getElementById('progressDetails');

    if (progressFill) progressFill.value = Math.max(0, Math.min(100, progress));
    if (progressText) progressText.textContent = `${Math.round(progress)}%`;
    if (progressDetails) progressDetails.textContent = details;
}

export function cancelDownload(controller: SidebarDownloadController) {
    void controller.cancelBatchTask();
    setAutoOptionsDisabled(controller);
    void saveAutoOptionsDisabled(controller);
    hideProgress(controller);
}

export async function getSettings() {
    return getSharedSettings();
}
