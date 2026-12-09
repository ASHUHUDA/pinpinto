import { normalizeAutoBatchLimit, normalizeAutoBatchTotalBatches } from './download-batching';
import { isTerminalBatchPhase, type BatchTaskSnapshot } from './batch-task';
import type { SupportedLanguage } from './ui-translations';

export const SIDEBAR_TARGET_TAB_KEY = 'pinVaultSidebarTargetTabId';

export function isMissingTabReceiverError(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error);
    return message.includes('Receiving end does not exist');
}

export function getPrimaryContentScriptFile(): string | null {
    const contentScripts = chrome.runtime.getManifest().content_scripts;
    const firstEntry = contentScripts && contentScripts[0];
    const firstScript = firstEntry?.js?.[0];
    return typeof firstScript === 'string' && firstScript.length > 0 ? firstScript : null;
}

export async function ensureContentScriptInjected(tabId: number): Promise<boolean> {
    try {
        const response = await chrome.tabs.sendMessage(tabId, { action: 'ping' });
        if (response?.status === 'ready') return true;
    } catch {
        // Ignore and inject content script below.
    }

    try {
        const contentScriptFile = getPrimaryContentScriptFile();
        if (!contentScriptFile) {
            console.error('Content script path not found in manifest.');
            return false;
        }

        await chrome.scripting.executeScript({
            target: { tabId },
            files: [contentScriptFile]
        });
        await new Promise((resolve) => setTimeout(resolve, 500));
        return true;
    } catch (error) {
        console.error('Error injecting content script:', error);
        return false;
    }
}

export function bindButtonPressFeedback(): void {
    document.querySelectorAll<HTMLButtonElement>('button').forEach((button) => {
        button.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
                button.classList.add('is-pressing');
            }
        });

        button.addEventListener('keyup', (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
                button.classList.remove('is-pressing');
            }
        });

        button.addEventListener('blur', () => {
            button.classList.remove('is-pressing');
        });
    });
}

export function setVersionBadge(): void {
    const version = chrome.runtime.getManifest().version;
    document.querySelectorAll<HTMLElement>('.badge-version').forEach((badge) => {
        badge.textContent = `v${version}`;
    });
}

export function applyStaticTranslations(
    language: SupportedLanguage,
    translations: Record<SupportedLanguage, Record<string, string>>
): void {
    document.documentElement.lang = language === 'zh' ? 'zh-CN' : 'en';
    document.querySelectorAll<HTMLElement>('[data-i18n]').forEach((element) => {
        const key = element.dataset.i18n;
        if (!key) return;
        element.textContent = translations[language][key] || key;
    });
}

export function syncAutoBatchLimitInput(value: unknown): number {
    const limit = normalizeAutoBatchLimit(value);
    const input = document.getElementById('autoBatchLimit') as HTMLInputElement | null;
    if (input) input.value = String(limit);
    return limit;
}

export function syncAutoBatchTotalBatchesInput(value: unknown): number {
    const totalBatches = normalizeAutoBatchTotalBatches(value);
    const input = document.getElementById('autoBatchTotalBatches') as HTMLInputElement | null;
    if (input) input.value = totalBatches > 0 ? String(totalBatches) : '';
    return totalBatches;
}

export function bindNumericAutoBatchInput(
    id: string,
    onCommit: (value: string) => void | Promise<void>,
    onInput?: () => void
): void {
    const input = document.getElementById(id) as HTMLInputElement | null;
    if (!input) return;
    input.addEventListener('input', () => {
        onInput?.();
        input.value = input.value.replace(/\D/g, '').slice(0, 4);
    });
    input.addEventListener('change', () => {
        void onCommit(input.value);
    });
    input.addEventListener('blur', () => {
        void onCommit(input.value);
    });
}

export function updateStatsDisplayElements(total: number, selected: number): void {
    const totalImagesEl = document.getElementById('totalImages');
    const selectedCountEl = document.getElementById('selectedCount');
    const downloadCountEl = document.getElementById('downloadCount');
    const downloadBtn = document.getElementById('downloadBtn') as HTMLButtonElement | null;

    if (totalImagesEl) totalImagesEl.textContent = String(total);
    if (selectedCountEl) selectedCountEl.textContent = String(selected);
    if (downloadCountEl) downloadCountEl.textContent = `(${selected})`;
    if (downloadBtn) downloadBtn.disabled = selected === 0;
}

export function applyBatchTaskSnapshotToPanel(
    snapshot: BatchTaskSnapshot,
    panel: {
        stopPendingText: string;
        showProgress: () => void;
        updateProgress: (progress: number, details: string) => void;
        setBatching: (active: boolean) => void;
        setAutoScrollState: (enabled: boolean) => void;
        setAutoBatchUi: (enabled: boolean) => void;
        saveSetting: (key: string, value: unknown) => Promise<void>;
        refreshStats: () => Promise<void>;
    }
): void {
    const terminal = isTerminalBatchPhase(snapshot.phase);
    const stopping = snapshot.mode === 'auto' && snapshot.autoStopRequested === true;
    const details = stopping && !terminal ? panel.stopPendingText : snapshot.details;
    panel.showProgress();
    panel.updateProgress(snapshot.progress, details);
    panel.setBatching(!terminal);
    if (stopping && !terminal) {
        panel.setAutoScrollState(snapshot.continueAutoScrollAfterStop);
        panel.setAutoBatchUi(false);
    }
    if (terminal) {
        const continueAutoScroll = snapshot.phase === 'completed'
            && stopping
            && snapshot.continueAutoScrollAfterStop;
        panel.setAutoScrollState(continueAutoScroll);
        panel.setAutoBatchUi(false);
        void panel.saveSetting('autoScroll', continueAutoScroll);
        void panel.saveSetting('autoBatchDownload', false);
        void panel.refreshStats();
    }
}

export function applyLoadedPanelSettings(
    settings: {
        language: SupportedLanguage;
        highQuality: boolean;
        autoScroll: boolean;
        autoBatchDownload: boolean;
        downloadAsZip: boolean;
        singleImageDownloadMethod: string;
        autoBatchLimit: unknown;
        autoBatchTotalBatches: unknown;
    },
    dirtySettings: Set<string>,
    handlers: {
        setLanguage: (language: SupportedLanguage) => void;
        setAutoBatchUi: (enabled: boolean) => void;
        setAutoScrollUi: (enabled: boolean) => void;
    }
): void {
    if (!dirtySettings.has('language')) {
        handlers.setLanguage(settings.language);
    }
    if (!dirtySettings.has('highQuality')) {
        const highQualityEl = document.getElementById('highQuality') as HTMLInputElement | null;
        if (highQualityEl) highQualityEl.checked = settings.highQuality;
    }
    if (!dirtySettings.has('downloadAsZip')) {
        const downloadAsZipEl = document.getElementById('downloadAsZip') as HTMLInputElement | null;
        if (downloadAsZipEl) downloadAsZipEl.checked = settings.downloadAsZip;
    }
    if (!dirtySettings.has('singleImageDownloadMethod')) {
        const methodEl = document.getElementById('singleImageDownloadMethod') as HTMLSelectElement | null;
        if (methodEl) methodEl.value = settings.singleImageDownloadMethod;
    }
    if (!dirtySettings.has('autoBatchDownload')) {
        handlers.setAutoBatchUi(settings.autoBatchDownload);
    }
    if (!dirtySettings.has('autoBatchLimit')) {
        syncAutoBatchLimitInput(settings.autoBatchLimit);
    }
    if (!dirtySettings.has('autoBatchTotalBatches')) {
        syncAutoBatchTotalBatchesInput(settings.autoBatchTotalBatches);
    }
    if (!dirtySettings.has('autoScroll')) {
        handlers.setAutoScrollUi(settings.autoScroll);
    }
}
