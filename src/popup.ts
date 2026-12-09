import { isPinterestUrl as isPinterestPageUrl, PINTEREST_MATCH_PATTERNS } from './shared/pinterest';
import { bindSettingsMenuDismiss, closeSettingsMenu as closeSharedSettingsMenu, toggleSettingsMenu as toggleSharedSettingsMenu } from './shared/settings-menu';
import { DEFAULT_LANGUAGE, normalizeLanguage, POPUP_STATIC_TRANSLATIONS, POPUP_STATUS_TRANSLATIONS, SupportedLanguage } from './shared/ui-translations';
import {
    normalizeDownloadAsZip,
    normalizeSingleImageDownloadMethod,
    SHARED_DOWNLOAD_SETTINGS_DEFAULTS,
    type SingleImageDownloadMethod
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
    cancelDownload as cancelPopupDownload,
    clearAllImagesOnPage,
    deselectAllImages as deselectPopupImages,
    fallbackUpdateStats as fallbackPopupUpdateStats,
    getSettings as getPopupSettings,
    hideProgress as hidePopupProgress,
    selectAllImages as selectAllPopupImages,
    showProgress as showPopupProgress,
    startDownload as startPopupDownload,
    toggleAutoBatchDownload as togglePopupAutoBatchDownload,
    toggleAutoScroll as togglePopupAutoScroll,
    updateImageCounts as updatePopupImageCounts,
    updateProgress as updatePopupProgress
} from './popup/download-actions';

type PopupSettings = {
    language: SupportedLanguage;
    highQuality: boolean;
    autoScroll: boolean;
    autoBatchDownload: boolean;
    downloadAsZip: boolean;
    singleImageDownloadMethod: SingleImageDownloadMethod;
    autoBatchLimit: number;
    autoBatchTotalBatches: number;
};

class PinVaultProPopup {
    selectedImages: Set<string>;
    totalImages: number;
    isAutoScrolling: boolean;
    autoScrollStatsTimer: number | null;
    statsUpdateTimer: number | null;
    isBatchingNow: boolean;
    targetTabId: number | null;
    language: SupportedLanguage;
    translations: typeof POPUP_STATUS_TRANSLATIONS;
    staticTranslations: typeof POPUP_STATIC_TRANSLATIONS;
    batchTaskClient: BatchTaskClient;
    dirtySettings: Set<string>;

    constructor() {
        this.selectedImages = new Set();
        this.totalImages = 0;
        this.isAutoScrolling = false;
        this.autoScrollStatsTimer = null;
        this.statsUpdateTimer = null;
        this.isBatchingNow = false;
        this.targetTabId = null;
        this.language = DEFAULT_LANGUAGE;
        this.translations = POPUP_STATUS_TRANSLATIONS;
        this.staticTranslations = POPUP_STATIC_TRANSLATIONS;
        this.dirtySettings = new Set();
        this.batchTaskClient = new BatchTaskClient((snapshot) => this.applyBatchTaskSnapshot(snapshot));

        void this.init();
    }

    async init() {
        this.setupEventListeners();
        setVersionBadge();
        bindButtonPressFeedback();
        this.updateLanguage();
        const aria2Init = bindAria2Controls(() => this.language);
        await this.loadSettings();
        if (!this.dirtySettings.has('language')) {
            this.updateLanguage();
        }
        await aria2Init;
        await this.checkPinterestConnection();
        this.setupPeriodicUpdates();
        await this.batchTaskClient.restore();
    }

    async loadSettings() {
        try {
            const settings = (await chrome.storage.sync.get({
                language: 'en',
                ...SHARED_DOWNLOAD_SETTINGS_DEFAULTS
            })) as PopupSettings;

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

    setupEventListeners() {
        document.getElementById('selectAllBtn')?.addEventListener('click', () => this.selectAllImages());
        document.getElementById('deselectAllBtn')?.addEventListener('click', () => this.deselectAllImages());
        document.getElementById('openSidebarBtn')?.addEventListener('click', () => this.openSidebar());
        document.getElementById('settingsBtn')?.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            this.toggleSettingsMenu();
        });

        document.getElementById('languageToggleBtn')?.addEventListener('click', () => {
            void this.toggleLanguage();
        });

        document.getElementById('githubMenuBtn')?.addEventListener('click', () => {
            this.openGithub();
            this.closeSettingsMenu();
        });
        bindSettingsMenuDismiss(() => this.closeSettingsMenu());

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

        document.getElementById('stopScrollBtn')?.addEventListener('click', () => this.stopAutoScroll());
        document.getElementById('downloadBtn')?.addEventListener('click', () => this.startDownload());
        document.getElementById('cancelDownloadBtn')?.addEventListener('click', () => this.cancelDownload());

        document.getElementById('highQuality')?.addEventListener('change', (e) => {
            void this.saveSetting('highQuality', (e.target as HTMLInputElement).checked);
        });
        document.getElementById('downloadAsZip')?.addEventListener('change', (e) => {
            void this.saveSetting('downloadAsZip', (e.target as HTMLInputElement).checked);
        });
        document.getElementById('singleImageDownloadMethod')?.addEventListener('change', (e) => {
            void this.saveSetting('singleImageDownloadMethod', normalizeSingleImageDownloadMethod((e.target as HTMLSelectElement).value));
        });

        document.getElementById('openPinterestBtn')?.addEventListener('click', () => this.openPinterest());
    }

    updateLanguage() {
        applyStaticTranslations(this.language, this.staticTranslations);
        updateAria2ModeLabels(this.language);
        const statusText = document.getElementById('statusText');
        const connectionStatus = document.getElementById('connectionStatus');
        if (statusText && !connectionStatus?.classList.contains('connected') && !connectionStatus?.classList.contains('not-connected')) {
            statusText.textContent = this.translations[this.language].checkingPinterest;
        }

        const languageLabel = document.getElementById('currentLanguageLabel');
        if (languageLabel) {
            languageLabel.textContent = this.language === 'en' ? 'English' : '中文';
        }
    }

    toggleSettingsMenu() {
        toggleSharedSettingsMenu();
    }

    closeSettingsMenu() {
        closeSharedSettingsMenu();
    }

    async toggleLanguage() {
        this.dirtySettings.add('language');
        this.language = this.language === 'en' ? 'zh' : 'en';
        await this.saveSetting('language', this.language);
        this.updateLanguage();
        await this.checkPinterestConnection();
        this.closeSettingsMenu();
    }

    setupPeriodicUpdates() {
        if (this.statsUpdateTimer) {
            clearInterval(this.statsUpdateTimer);
        }

        this.statsUpdateTimer = window.setInterval(async () => {
            const tab = await this.getActiveTab();
            if (tab?.url && this.isPinterestUrl(tab.url)) {
                await this.updateImageCounts();
            }
        }, 4000);
    }

    async getActiveTab() {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        return tab;
    }

    async getActivePinterestTab() {
        const activeTab = await this.getActiveTab();
        if (activeTab?.id && activeTab.url && this.isPinterestUrl(activeTab.url)) {
            this.targetTabId = activeTab.id;
            return activeTab;
        }

        const { [SIDEBAR_TARGET_TAB_KEY]: storedTabId } = await chrome.storage.local.get(SIDEBAR_TARGET_TAB_KEY);
        if (typeof storedTabId === 'number') {
            try {
                const storedTab = await chrome.tabs.get(storedTabId);
                if (storedTab?.id && storedTab.url && this.isPinterestUrl(storedTab.url)) {
                    this.targetTabId = storedTab.id;
                    return storedTab;
                }
            } catch {
                // ignore missing/closed tab
            }
        }

        const pinterestTabs = await chrome.tabs.query({
            currentWindow: true,
            url: [...PINTEREST_MATCH_PATTERNS]
        });

        const matchedTab = pinterestTabs.find((tab) => tab.id && tab.url && this.isPinterestUrl(tab.url));
        if (matchedTab?.id) {
            this.targetTabId = matchedTab.id;
            await this.rememberSidebarTargetTab(matchedTab.id);
            return matchedTab;
        }

        return null;
    }

    async rememberSidebarTargetTab(tabId: number | null) {
        if (typeof tabId === 'number') {
            this.targetTabId = tabId;
            await chrome.storage.local.set({ [SIDEBAR_TARGET_TAB_KEY]: tabId });
        }
    }

    async checkPinterestConnection() {
        try {
            const tab = await this.getActiveTab();
            if (!tab?.url) {
                this.showNotPinterest();
                return;
            }

            if (this.isPinterestUrl(tab.url)) {
                await this.rememberSidebarTargetTab(tab.id ?? null);
                this.showConnected();
                await this.updateImageCounts();
            } else {
                this.showNotPinterest();
            }
        } catch (error) {
            console.error('Error checking Pinterest connection:', error);
            this.showError();
        }
    }

    isPinterestUrl(url: string) {
        return isPinterestPageUrl(url);
    }

    async ensureContentScriptInjected(tabId: number) {
        return ensureContentScriptInjected(tabId);
    }

    async clearAllImagesOnPage(tabId: number) { return clearAllImagesOnPage(this, tabId); }
    async updateImageCounts() { return updatePopupImageCounts(this); }
    async fallbackUpdateStats(tabId: number) { return fallbackPopupUpdateStats(this, tabId); }

    updateStatsDisplay(total: number, selected: number) {
        this.totalImages = total;
        updateStatsDisplayElements(total, selected);
    }

    async selectAllImages() { return selectAllPopupImages(this); }
    async deselectAllImages() { return deselectPopupImages(this); }
    async toggleAutoScroll(enabled: boolean) { return togglePopupAutoScroll(this, enabled); }
    async toggleAutoBatchDownload(enabled: boolean) { return togglePopupAutoBatchDownload(this, enabled); }

    stopAutoScroll() {
        void this.toggleAutoScroll(false);
    }

    setAutoScrollUi(enabled: boolean) {
        const stopBtn = document.getElementById('stopScrollBtn') as HTMLButtonElement | null;
        const toggle = document.getElementById('autoScrollToggle') as HTMLInputElement | null;
        if (stopBtn) stopBtn.disabled = !enabled;
        if (toggle) toggle.checked = enabled;
    }

    setAutoBatchUi(enabled: boolean) {
        const toggle = document.getElementById('autoBatchToggle') as HTMLInputElement | null;
        if (toggle) toggle.checked = enabled;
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

    async startDownload(options: { autoBatchMode?: boolean; batchStartIndex?: number; batchEndIndex?: number } = {}) { return startPopupDownload(this, options); }
    cancelDownload() { return cancelPopupDownload(this); }
    async startBatchTask(request: Record<string, unknown>) { return this.batchTaskClient.start(request); }
    async cancelBatchTask() { return this.batchTaskClient.cancel(); }
    async stopBatchAfterCurrent(continueAutoScroll: boolean) { return this.batchTaskClient.stopAfterCurrent(continueAutoScroll); }
    showProgress() { return showPopupProgress(this); }
    hideProgress() { return hidePopupProgress(this); }
    updateProgress(progress: number, details: string) { return updatePopupProgress(this, progress, details); }
    async getSettings() { return getPopupSettings(); }

    applyBatchTaskSnapshot(snapshot: BatchTaskSnapshot) {
        applyBatchTaskSnapshotToPanel(snapshot, {
            stopPendingText: this.staticTranslations[this.language]['state.autoStopPending'],
            showProgress: () => this.showProgress(),
            updateProgress: (progress, details) => this.updateProgress(progress, details),
            setBatching: (active) => { this.isBatchingNow = active; },
            setAutoScrollState: (enabled) => {
                this.isAutoScrolling = enabled;
                this.setAutoScrollUi(enabled);
            },
            setAutoBatchUi: (enabled) => this.setAutoBatchUi(enabled),
            saveSetting: (key, value) => this.saveSetting(key, value),
            refreshStats: () => this.updateImageCounts()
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

    async saveSetting(key: string, value: unknown) {
        this.dirtySettings.add(key);
        await chrome.storage.sync.set({ [key]: value });
    }

    openPinterest() {
        chrome.tabs.create({ url: 'https://www.pinterest.com' });
    }

    shouldOpenSidebarTabFallback() {
        return /firefox/i.test(navigator.userAgent);
    }

    getSidePanelUnavailableMessage() {
        return this.language === 'zh'
            ? '当前加载的不是支持桌面侧边栏的 Chrome / Edge 构建。请重新执行 `corepack.cmd pnpm build`，然后重新加载 dist 目录。'
            : 'This build does not expose the desktop side panel. Run `corepack.cmd pnpm build`, then reload the dist folder in Chrome or Edge.';
    }

    openSidebarFallbackTab() {
        chrome.tabs.create({ url: chrome.runtime.getURL('sidebar.html') });
    }

    async openSidebar() {
        try {
            if (chrome.sidePanel) {
                void this.getActivePinterestTab()
                    .then((targetTab) => this.rememberSidebarTargetTab(targetTab?.id ?? null))
                    .catch(() => {});
                await chrome.sidePanel.open({ windowId: chrome.windows.WINDOW_ID_CURRENT } as any);
            } else if (this.shouldOpenSidebarTabFallback()) {
                this.openSidebarFallbackTab();
            } else {
                alert(this.getSidePanelUnavailableMessage());
            }
        } catch (error) {
            console.error('Error opening sidebar:', error);
            if (this.shouldOpenSidebarTabFallback()) {
                this.openSidebarFallbackTab();
                return;
            }
            alert(this.getSidePanelUnavailableMessage());
        }
    }

    openGithub() {
        chrome.tabs.create({ url: 'https://github.com/ASHUHUDA/pinpinto' });
    }

    showConnected() {
        const statusEl = document.getElementById('connectionStatus');
        const indicatorEl = document.getElementById('statusIndicator');
        const textEl = document.getElementById('statusText');
        const mainContentEl = document.getElementById('mainContent');
        const notPinterestEl = document.getElementById('notPinterest');

        if (statusEl) statusEl.className = 'connection-status connected';
        if (indicatorEl) indicatorEl.className = 'status-indicator connected';
        if (textEl) textEl.textContent = this.translations[this.language].connected;
        if (mainContentEl) mainContentEl.style.display = 'block';
        if (notPinterestEl) notPinterestEl.style.display = 'none';
    }

    showNotPinterest() {
        const statusEl = document.getElementById('connectionStatus');
        const indicatorEl = document.getElementById('statusIndicator');
        const textEl = document.getElementById('statusText');
        const mainContentEl = document.getElementById('mainContent');
        const notPinterestEl = document.getElementById('notPinterest');

        if (statusEl) statusEl.className = 'connection-status not-connected';
        if (indicatorEl) indicatorEl.className = 'status-indicator not-connected';
        if (textEl) textEl.textContent = this.translations[this.language].notConnected;
        if (mainContentEl) mainContentEl.style.display = 'none';
        if (notPinterestEl) notPinterestEl.style.display = 'block';
    }

    showError() {
        const statusEl = document.getElementById('connectionStatus');
        const indicatorEl = document.getElementById('statusIndicator');
        const textEl = document.getElementById('statusText');

        if (statusEl) statusEl.className = 'connection-status error';
        if (indicatorEl) indicatorEl.className = 'status-indicator error';
        if (textEl) textEl.textContent = this.language === 'zh' ? '连接状态检查失败。' : 'Connection check failed.';
    }
}

let popupInstance: PinVaultProPopup;
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
        popupInstance = new PinVaultProPopup();
    });
} else {
    popupInstance = new PinVaultProPopup();
}

chrome.runtime.onMessage.addListener((message, sender) => {
    if (!popupInstance) return;
    popupInstance.batchTaskClient.acceptMessage(message);
    popupInstance.handlePageStatsMessage(message, sender);
});
