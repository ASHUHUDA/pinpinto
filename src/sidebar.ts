import { isPinterestUrl as isPinterestPageUrl, PINTEREST_MATCH_PATTERNS } from './shared/pinterest';
import { bindSettingsMenuDismiss, closeSettingsMenu as closeSharedSettingsMenu, toggleSettingsMenu as toggleSharedSettingsMenu } from './shared/settings-menu';
import { DEFAULT_LANGUAGE, SIDEBAR_STATIC_TRANSLATIONS, SIDEBAR_STATUS_TRANSLATIONS, SupportedLanguage, normalizeLanguage } from './shared/ui-translations';
import {
    normalizeDownloadAsZip,
    normalizeSingleImageDownloadMethod,
    SHARED_DOWNLOAD_SETTINGS_DEFAULTS
} from './shared/download-settings';
import { normalizeAutoBatchLimit, normalizeAutoBatchTotalBatches } from './shared/download-batching';
import { BatchTaskClient } from './shared/batch-task-client';
import { bindAria2Controls, updateAria2ModeLabels } from './shared/aria2-controls';
import { type BatchTaskSnapshot } from './shared/batch-task';
import {
    SIDEBAR_TARGET_TAB_KEY,
    applyBatchTaskSnapshotToPanel,
    applyLoadedPanelSettings,
    applyStaticTranslations,
    bindButtonPressFeedback,
    bindNumericAutoBatchInput,
    ensureContentScriptInjected,
    setVersionBadge,
    syncAutoBatchLimitInput,
    syncAutoBatchTotalBatchesInput,
    updateStatsDisplayElements
} from './shared/extension-panel-core';
import {
    cancelDownload as cancelSidebarDownload,
    clearAllImagesOnPage,
    deselectAll as deselectSidebarImages,
    fallbackUpdateStats as fallbackSidebarUpdateStats,
    getSettings as getSidebarSettings,
    hideProgress as hideSidebarProgress,
    selectAll as selectAllSidebarImages,
    showProgress as showSidebarProgress,
    startDownload as startSidebarDownload,
    toggleAutoBatchDownload as toggleSidebarAutoBatchDownload,
    toggleAutoScroll as toggleSidebarAutoScroll,
    updateProgress as updateSidebarProgress
} from './sidebar/download-actions';

type ImageCountsResponse = {
    total?: number;
    selected?: unknown[];
};

function isMissingTabReceiverError(error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return message.includes('Receiving end does not exist');
}

class PinVaultProSidebar {
    statsUpdateTimer: number | null = null;
    autoScrollStatsTimer: number | null = null;
    isBatchingNow: boolean = false;
    targetTabId: number | null = null;
    language: SupportedLanguage = DEFAULT_LANGUAGE;
    translations: typeof SIDEBAR_STATUS_TRANSLATIONS = SIDEBAR_STATUS_TRANSLATIONS;
    staticTranslations: typeof SIDEBAR_STATIC_TRANSLATIONS = SIDEBAR_STATIC_TRANSLATIONS;
    batchTaskClient: BatchTaskClient;
    dirtySettings: Set<string> = new Set();

    constructor() {
        this.batchTaskClient = new BatchTaskClient((snapshot) => this.applyBatchTaskSnapshot(snapshot));
        this.init().catch((error) => console.error(error));
    }

    async init() {
        this.setupEventListeners();
        setVersionBadge();
        bindButtonPressFeedback();
        this.applyLanguage();
        const aria2Init = bindAria2Controls(() => this.language);
        await this.loadSettings();
        if (!this.dirtySettings.has('language')) {
            this.applyLanguage();
        }
        await aria2Init;
        await this.checkPinterestStatus();

        this.statsUpdateTimer = window.setInterval(() => {
            void this.updateStats();
        }, 4000);

        setTimeout(() => {
            void this.updateStats();
        }, 1000);
        await this.batchTaskClient.restore();
    }

    setupEventListeners() {
        document.getElementById('selectAllBtn')?.addEventListener('click', () => this.selectAll());
        document.getElementById('deselectAllBtn')?.addEventListener('click', () => this.deselectAll());
        document.getElementById('downloadBtn')?.addEventListener('click', () => this.startDownload());
        document.getElementById('settingsBtn')?.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            this.toggleSettingsMenu();
        });

        document.getElementById('languageToggleBtn')?.addEventListener('click', async () => {
            this.dirtySettings.add('language');
            this.language = this.language === 'en' ? 'zh' : 'en';
            await this.saveSetting('language', this.language);
            this.applyLanguage();
            await this.checkPinterestStatus();
            this.closeSettingsMenu();
        });

        document.getElementById('githubMenuBtn')?.addEventListener('click', () => {
            chrome.tabs.create({ url: 'https://github.com/ASHUHUDA/pinpinto' });
            this.closeSettingsMenu();
        });
        bindSettingsMenuDismiss(() => this.closeSettingsMenu());

        document.getElementById('highQuality')?.addEventListener('change', (e) => {
            void this.saveSetting('highQuality', (e.target as HTMLInputElement).checked);
        });

        document.getElementById('autoScrollToggle')?.addEventListener('change', (e) => {
            this.dirtySettings.add('autoScroll');
            void this.toggleAutoScroll((e.target as HTMLInputElement).checked);
        });

        document.getElementById('autoBatchToggle')?.addEventListener('change', (e) => {
            this.dirtySettings.add('autoBatchDownload');
            this.dirtySettings.add('autoScroll');
            void this.toggleAutoBatchDownload((e.target as HTMLInputElement).checked);
        });
        bindNumericAutoBatchInput('autoBatchLimit', (value) => this.saveAutoBatchLimit(value), () => {
            this.dirtySettings.add('autoBatchLimit');
        });
        bindNumericAutoBatchInput('autoBatchTotalBatches', (value) => this.saveAutoBatchTotalBatches(value), () => {
            this.dirtySettings.add('autoBatchTotalBatches');
        });
        document.getElementById('downloadAsZip')?.addEventListener('change', (e) => {
            void this.saveSetting('downloadAsZip', (e.target as HTMLInputElement).checked);
        });
        document.getElementById('singleImageDownloadMethod')?.addEventListener('change', (e) => {
            void this.saveSetting('singleImageDownloadMethod', normalizeSingleImageDownloadMethod((e.target as HTMLSelectElement).value));
        });

        document.getElementById('cancelDownloadBtn')?.addEventListener('click', () => {
            this.cancelDownload();
        });

        document.getElementById('openPinterestBtn')?.addEventListener('click', () => {
            chrome.tabs.create({ url: 'https://www.pinterest.com' });
        });
    }

    applyLanguage() {
        applyStaticTranslations(this.language, this.staticTranslations);
        updateAria2ModeLabels(this.language);
        const languageLabel = document.getElementById('currentLanguageLabel');
        if (languageLabel) {
            languageLabel.textContent =
                this.staticTranslations[this.language]['menu.currentLanguage'] ||
                (this.language === 'en' ? 'English' : '中文');
        }
    }

    t(key: string) {
        return this.translations[this.language][key] || key;
    }

    toggleSettingsMenu() {
        toggleSharedSettingsMenu();
    }

    closeSettingsMenu() {
        closeSharedSettingsMenu();
    }

    async setTargetTabId(tabId: number | null) {
        if (typeof tabId === 'number') {
            this.targetTabId = tabId;
            await chrome.storage.local.set({ [SIDEBAR_TARGET_TAB_KEY]: tabId });
        }
    }

    async getStoredTargetTabId() {
        const data = await chrome.storage.local.get(SIDEBAR_TARGET_TAB_KEY);
        const value = data[SIDEBAR_TARGET_TAB_KEY];
        return typeof value === 'number' ? value : null;
    }

    async resolveTargetTab() {
        const storedId = await this.getStoredTargetTabId();
        if (storedId !== null) {
            try {
                const storedTab = await chrome.tabs.get(storedId);
                if (storedTab?.id && storedTab.url && this.isPinterestUrl(storedTab.url)) {
                    this.targetTabId = storedTab.id;
                    return storedTab;
                }
            } catch {
                // ignore stale tab id
            }
        }

        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (activeTab?.id && activeTab.url && this.isPinterestUrl(activeTab.url)) {
            await this.setTargetTabId(activeTab.id);
            return activeTab;
        }

        const tabs = await chrome.tabs.query({
            currentWindow: true,
            url: [...PINTEREST_MATCH_PATTERNS]
        });
        const pinterestTab = tabs.find((tab) => typeof tab.id === 'number') || null;

        if (pinterestTab?.id) {
            await this.setTargetTabId(pinterestTab.id);
        }

        return pinterestTab;
    }

    async checkPinterestStatus() {
        try {
            const tab = await this.resolveTargetTab();
            const isPinterest = Boolean(tab?.url && this.isPinterestUrl(tab.url));

            const statusIndicator = document.getElementById('statusIndicator');
            const statusText = document.getElementById('statusText');
            const notPinterest = document.getElementById('notPinterest');

            if (isPinterest) {
                if (statusIndicator) (statusIndicator as HTMLElement).style.background = '#10b981';
                if (statusText) statusText.textContent = this.t('status.connected');
                if (notPinterest) notPinterest.style.display = 'none';
                await this.updateStats();
            } else {
                if (statusIndicator) (statusIndicator as HTMLElement).style.background = '#f59e0b';
                if (statusText) statusText.textContent = this.t('status.notConnected');
                if (notPinterest) notPinterest.style.display = 'block';
                this.resetStats();
            }
        } catch (error) {
            console.error('Error checking Pinterest status:', error);
            const statusIndicator = document.getElementById('statusIndicator');
            const statusText = document.getElementById('statusText');
            if (statusIndicator) (statusIndicator as HTMLElement).style.background = '#ef4444';
            if (statusText) statusText.textContent = this.t('status.error');
        }
    }

    isPinterestUrl(url: string) {
        return isPinterestPageUrl(url);
    }

    async updateStats() {
        try {
            const tab = await this.resolveTargetTab();
            if (!tab?.id || !tab.url || !this.isPinterestUrl(tab.url)) return;

            const statusIndicator = document.getElementById('statusIndicator');
            const statusText = document.getElementById('statusText');
            const notPinterest = document.getElementById('notPinterest');
            if (statusIndicator) (statusIndicator as HTMLElement).style.background = '#10b981';
            if (statusText) statusText.textContent = this.t('status.connected');
            if (notPinterest) notPinterest.style.display = 'none';

            const injected = await this.ensureContentScriptInjected(tab.id);
            const response = injected ? await this.requestImageCounts(tab.id) : null;

            if (response && response.total !== undefined) {
                this.updateStatsDisplay(response.total, response.selected?.length || 0);
            } else {
                await this.fallbackUpdateStats(tab.id);
            }
        } catch (error) {
            if (!isMissingTabReceiverError(error)) {
                console.error('Error updating stats:', error);
            }
            try {
                const tab = await this.resolveTargetTab();
                if (tab?.id && tab?.url && this.isPinterestUrl(tab.url)) {
                    await this.fallbackUpdateStats(tab.id);
                }
            } catch (fallbackError) {
                if (!isMissingTabReceiverError(fallbackError)) {
                    console.error('Fallback stats update failed:', fallbackError);
                }
            }
        }
    }

    async fallbackUpdateStats(tabId: number) { return fallbackSidebarUpdateStats(this, tabId); }

    async requestImageCounts(tabId: number): Promise<ImageCountsResponse | null> {
        try {
            return await chrome.tabs.sendMessage(tabId, { action: 'getImageCounts' });
        } catch (error) {
            if (isMissingTabReceiverError(error)) return null;
            throw error;
        }
    }

    async ensureContentScriptInjected(tabId: number) {
        return ensureContentScriptInjected(tabId);
    }

    async clearAllImagesOnPage(tabId: number) { return clearAllImagesOnPage(this, tabId); }

    updateStatsDisplay(total: number, selected: number) {
        updateStatsDisplayElements(total, selected);
    }

    resetStats() {
        this.updateStatsDisplay(0, 0);
    }

    async selectAll() { return selectAllSidebarImages(this); }
    async deselectAll() { return deselectSidebarImages(this); }
    async toggleAutoScroll(enabled: boolean) { return toggleSidebarAutoScroll(this, enabled); }
    async toggleAutoBatchDownload(enabled: boolean) { return toggleSidebarAutoBatchDownload(this, enabled); }

    async startDownload(options: { autoBatchMode?: boolean; batchStartIndex?: number; batchEndIndex?: number } = {}) { return startSidebarDownload(this, options); }
    showProgress() { return showSidebarProgress(this); }
    hideProgress() { return hideSidebarProgress(this); }
    updateProgress(progress: number, details: string) { return updateSidebarProgress(this, progress, details); }
    cancelDownload() { return cancelSidebarDownload(this); }
    async startBatchTask(request: Record<string, unknown>) { return this.batchTaskClient.start(request); }
    async cancelBatchTask() { return this.batchTaskClient.cancel(); }
    async stopBatchAfterCurrent(continueAutoScroll: boolean) { return this.batchTaskClient.stopAfterCurrent(continueAutoScroll); }

    async loadSettings() {
        try {
            const settings = await chrome.storage.sync.get({
                language: 'en',
                ...SHARED_DOWNLOAD_SETTINGS_DEFAULTS
            });

            applyLoadedPanelSettings({
                language: normalizeLanguage(settings.language),
                highQuality: settings.highQuality !== false,
                autoScroll: settings.autoScroll === true,
                autoBatchDownload: settings.autoBatchDownload === true,
                downloadAsZip: normalizeDownloadAsZip(settings.downloadAsZip),
                singleImageDownloadMethod: normalizeSingleImageDownloadMethod(settings.singleImageDownloadMethod),
                autoBatchLimit: settings.autoBatchLimit,
                autoBatchTotalBatches: settings.autoBatchTotalBatches
            }, this.dirtySettings, {
                setLanguage: (language) => { this.language = language; },
                setAutoBatchUi: (enabled) => this.setAutoBatchUi(enabled),
                setAutoScrollUi: (enabled) => this.setAutoScrollUi(enabled)
            });
        } catch (error) {
            console.error('Error loading settings:', error);
        }
    }

    async saveAutoBatchLimit(value: unknown) {
        const limit = normalizeAutoBatchLimit(value);
        syncAutoBatchLimitInput(limit);
        await this.saveSetting('autoBatchLimit', limit);
    }

    async saveAutoBatchTotalBatches(value: unknown) {
        const totalBatches = normalizeAutoBatchTotalBatches(value);
        syncAutoBatchTotalBatchesInput(totalBatches);
        await this.saveSetting('autoBatchTotalBatches', totalBatches);
    }

    async saveSetting(key: string, value: unknown) {
        this.dirtySettings.add(key);
        try {
            await chrome.storage.sync.set({ [key]: value });
        } catch (error) {
            console.error('Error saving setting:', error);
        }
    }

    setAutoScrollUi(enabled: boolean) {
        const toggle = document.getElementById('autoScrollToggle') as HTMLInputElement | null;
        if (toggle) toggle.checked = enabled;
    }

    setAutoBatchUi(enabled: boolean) {
        const toggle = document.getElementById('autoBatchToggle') as HTMLInputElement | null;
        if (toggle) toggle.checked = enabled;
    }

    async getSettings() { return getSidebarSettings(); }

    applyBatchTaskSnapshot(snapshot: BatchTaskSnapshot) {
        applyBatchTaskSnapshotToPanel(snapshot, {
            stopPendingText: this.staticTranslations[this.language]['state.autoStopPending'],
            showProgress: () => this.showProgress(),
            updateProgress: (progress, details) => this.updateProgress(progress, details),
            setBatching: (active) => { this.isBatchingNow = active; },
            setAutoScrollState: (enabled) => this.setAutoScrollUi(enabled),
            setAutoBatchUi: (enabled) => this.setAutoBatchUi(enabled),
            saveSetting: (key, value) => this.saveSetting(key, value),
            refreshStats: () => this.updateStats()
        });
    }

    handlePageStatsMessage(message: { action?: string; total?: number; selectedCount?: number }, sender: chrome.runtime.MessageSender) {
        if (message?.action !== 'pageStatsChanged' || typeof message.total !== 'number' || typeof message.selectedCount !== 'number') {
            return;
        }
        if (this.targetTabId !== null && sender.tab?.id !== undefined && sender.tab.id !== this.targetTabId) {
            return;
        }
        this.updateStatsDisplay(message.total, message.selectedCount);
    }
}

let sidebar: PinVaultProSidebar;

chrome.runtime.onMessage.addListener((message, sender) => {
    if (!sidebar) return;
    sidebar.batchTaskClient.acceptMessage(message);
    sidebar.handlePageStatsMessage(message, sender);
});

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
        sidebar = new PinVaultProSidebar();
    });
} else {
    sidebar = new PinVaultProSidebar();
}
