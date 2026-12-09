// Content script for PinPinto Extension
import { createOverlayControls as createImageOverlayControls } from './content/overlay-controls';
import { showContextMenuFeedback } from './content/context-menu-feedback';
import { AutoBatchSessionController, restoreAutoBatchSession } from './content/auto-batch-session';
import { AutoScrollController } from './content/auto-scroller';
import { AutoSelectionController } from './content/auto-selection';
import { classifyPinterestImage } from './content/image-classifier';
import {
    getHighQualityImageUrl,
    getOriginalImageUrl,
    isValidPinterestImage,
    scanPinterestImages
} from './content/image-scanner';
import {
    extractBoardName,
    extractImageTitle,
    extractOriginalFilename,
    findImageContainer,
    findOverlayHost,
    isOwnInjectedNode
} from './content/pin-metadata';
import { ContentSessionStore } from './content/session-store';
import { SingleDownloadController, type SingleDownloadSettlement } from './content/single-download-state';
import { PINPINTO_CONTENT_STYLE_ID, PINPINTO_CONTENT_STYLE_TEXT } from './content/styles';
import { CONTENT_TRANSLATIONS, normalizeLanguage, type SupportedLanguage } from './shared/ui-translations';

export { };
// Prevent multiple instances
if (window.pinVaultContentLoaded) {
    console.log('PinPinto content script already loaded, skipping...');
} else {
    window.pinVaultContentLoaded = true;

    class PinVaultContent {
        session: ContentSessionStore;
        autoScroller: AutoScrollController;
        observer: MutationObserver | null;
        scanTimeout?: number;
        scanSuppressedUntil: number;
        scanInProgress: boolean;
        rescanPending: boolean;
        language: SupportedLanguage;
        lastNotifiedTotal: number;
        lastNotifiedSelected: number;
        contextMenuImage?: HTMLImageElement | null;
        autoBatchSession: AutoBatchSessionController;
        autoSelection: AutoSelectionController;
        singleDownloads: SingleDownloadController;

        constructor() {
            this.session = new ContentSessionStore();
            this.observer = null;
            this.scanSuppressedUntil = 0;
            this.scanInProgress = false;
            this.rescanPending = false;
            this.language = 'en';
            this.lastNotifiedTotal = -1;
            this.lastNotifiedSelected = -1;
            this.autoScroller = new AutoScrollController({
                onScan: () => this.scanForImages(),
                getIndicatorText: () => CONTENT_TRANSLATIONS[this.language].scrollRunning
            });
            this.autoSelection = new AutoSelectionController((imageId) => this.session.selectImage(imageId));
            this.singleDownloads = new SingleDownloadController();
            this.autoBatchSession = new AutoBatchSessionController({
                scanForImages: () => this.scanForImages(),
                getTotalImages: () => this.session.imageOrder.length,
                getImagesInRange: (startIndex, endIndex) => this.getImagesInRange(startIndex, endIndex),
                getViewportAnchorIndex: () => this.getViewportAnchorIndex(),
                discardImagesBeforeIndex: (startIndex) => this.discardImagesBeforeIndex(startIndex),
                prepareAutoBatchSession: (startIndex) => this.session.prepareAutoBatchSession(startIndex),
                getAutoEligibleWindow: (cursor, limit, exhausted) => (
                    this.session.getAutoEligibleWindow(cursor, limit, exhausted, window.location.href)
                ),
                commitAutoBatchWindow: (input) => this.session.commitAutoBatchWindow(input),
                startAutoScroll: () => this.startAutoScroll(),
                pauseAutoScroll: () => this.stopAutoScroll('manual', true),
                stopAutoScroll: () => this.stopAutoScroll('manual'),
                getAutoScrollStopReason: () => this.autoScroller.stopReason,
                sendMessage: (message) => chrome.runtime.sendMessage(message)
            });

            // Make sure we're available on window immediately
            window.pinVaultContent = this;

            this.init();
        }

        get isAutoScrolling(): boolean {
            return this.autoScroller.isAutoScrolling;
        }

        init() {
            try {
                this.injectStyles();
                this.setupLanguageSync();
                this.setupMessageListener();
                this.scanForImages();
                this.setupMutationObserver();
                this.setupContextMenu();
                void restoreAutoBatchSession(this.autoBatchSession);
            } catch (error) {
                console.error('PinPinto content script initialization error:', error);
            }
        }

        setupLanguageSync() {
            const storageSync = chrome.storage?.sync;
            if (typeof storageSync?.get === 'function') {
                void storageSync.get({ language: 'en' }).then((settings) => {
                    this.applyLanguage(normalizeLanguage(settings?.language));
                }).catch(() => {});
            }
            const onChanged = chrome.storage?.onChanged;
            if (typeof onChanged?.addListener === 'function') {
                onChanged.addListener((changes, areaName) => {
                    if (areaName !== 'sync' || !changes.language) return;
                    this.applyLanguage(normalizeLanguage(changes.language.newValue));
                });
            }
        }

        applyLanguage(language: SupportedLanguage) {
            if (this.language === language) return;
            this.language = language;
            this.singleDownloads.setLanguage(language);
            this.autoScroller.refreshIndicator();
            const label = CONTENT_TRANSLATIONS[language].selectImage;
            this.session.imageElements.forEach((record) => {
                record.overlay.setAttribute('aria-label', label);
            });
        }

        notifyPageStatsChanged(force = false) {
            const total = this.session.imageElements.size;
            const selectedCount = this.session.selectedImages.size;
            if (!force && total === this.lastNotifiedTotal && selectedCount === this.lastNotifiedSelected) {
                return;
            }
            this.lastNotifiedTotal = total;
            this.lastNotifiedSelected = selectedCount;
            if (typeof chrome.runtime?.sendMessage === 'function') {
                void Promise.resolve(chrome.runtime.sendMessage({
                    action: 'pageStatsChanged',
                    total,
                    selectedCount
                })).catch(() => {});
            }
        }

        injectStyles() {
            if (document.getElementById(PINPINTO_CONTENT_STYLE_ID)) return;

            const style = document.createElement('style');
            style.id = PINPINTO_CONTENT_STYLE_ID;
            style.textContent = PINPINTO_CONTENT_STYLE_TEXT;
            document.head.appendChild(style);
        }

        setupMessageListener() {
            chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
                try {
                    switch (request.action) {
                        case 'ping':
                            sendResponse({ status: 'ready' });
                            break;

                        case 'getImageCounts': {
                            // Rescan before returning counts to ensure we have latest data
                            this.scanForImages();
                            const selectedIds = Array.from(this.session.selectedImages);
                            sendResponse({
                                total: this.session.imageElements.size,
                                selected: selectedIds
                            });
                            break;
                        }

                        case 'selectAllImages':
                            this.selectAllImages();
                            sendResponse({ success: true });
                            break;

                        case 'deselectAllImages':
                            this.deselectAllImages();
                            sendResponse({ success: true });
                            break;

                        case 'startAutoScroll':
                            this.startAutoScroll();
                            sendResponse({ success: true });
                            break;

                        case 'stopAutoScroll':
                            this.stopAutoScroll();
                            sendResponse({ success: true });
                            break;

                        case 'startAutoBatchSession':
                            void this.autoBatchSession.start({
                                jobId: request.jobId,
                                limit: request.limit,
                                settings: request.settings || {}
                            }).then(() => sendResponse({ success: true }));
                            break;

                        case 'resumeAutoBatchSession':
                            void this.autoBatchSession.resume({
                                jobId: request.jobId,
                                nextCursor: request.nextCursor,
                                limit: request.limit,
                                settings: request.settings || {}
                            }).then(() => sendResponse({ success: true }));
                            break;

                        case 'contextMenuFeedback':
                            showContextMenuFeedback(request.kind, request.message);
                            sendResponse({ success: true });
                            break;

                        case 'finishAutoBatchSession':
                            this.autoBatchSession.finish(request.jobId, {
                                continueAutoScroll: request.continueAutoScroll === true
                            });
                            sendResponse({ success: true });
                            break;

                        case 'cancelAutoBatchSession':
                            this.autoBatchSession.cancel(request.jobId);
                            sendResponse({ success: true });
                            break;

                        case 'getAutoScrollStatus':
                            sendResponse({
                                isAutoScrolling: this.autoScroller.isAutoScrolling,
                                stopReason: this.autoScroller.stopReason,
                                stoppedAt: this.autoScroller.stoppedAt,
                                scrollAttempts: this.autoScroller.scrollAttempts,
                                maxScrollAttempts: this.autoScroller.maxScrollAttempts
                            });
                            break;

                        case 'getSelectedImages': {
                            const images = this.getSelectedImagesData(request.settings);
                            sendResponse({ images });
                            break;
                        }

                        case 'getImagesInRange':
                            sendResponse({
                                images: this.getImagesInRange(request.startIndex, request.endIndex)
                            });
                            break;

                        case 'getViewportAnchor':
                            sendResponse({
                                anchorIndex: this.getViewportAnchorIndex()
                            });
                            break;

                        case 'discardImagesBeforeIndex':
                            sendResponse({
                                success: true,
                                ...this.discardImagesBeforeIndex(request.startIndex)
                            });
                            break;

                        case 'commitAutoBatchWindow':
                            sendResponse(this.autoBatchSession.commitWindow({
                                jobId: request.jobId,
                                startOffset: request.startOffset,
                                endOffset: request.endOffset
                            }));
                            break;

                        case 'settleSingleDownload':
                            sendResponse(this.settleSingleDownload(
                                request.imageId,
                                { state: request.state, error: request.error }
                            ));
                            break;

                        case 'clearAllImages':
                            this.clearAllImages();
                            sendResponse({ success: true });
                            break;

                        case 'markImageStatus':
                            this.markImageStatus(request.imageId, request.status, request.error);
                            sendResponse({ success: true });
                            break;

                        default:
                            sendResponse({ error: 'Unknown action' });
                    }
                } catch (error) {
                    console.error('Error handling message:', error);
                    sendResponse({ error: error instanceof Error ? error.message : String(error) });
                }

                return true; // Keep message channel open for async response
            });
        }

        scanForImages() {
            if (Date.now() < this.scanSuppressedUntil) return;
            if (this.scanInProgress) {
                this.rescanPending = true;
                return;
            }
            this.scanInProgress = true;
            const beforeCount = this.session.imageElements.size;
            scanPinterestImages(document, (image) => this.processImage(image), () => {
                this.scanInProgress = false;
                const afterCount = this.session.imageElements.size;
                const newImages = afterCount - beforeCount;

                // Dispatch custom event to notify about image count update after all batches finish.
                window.dispatchEvent(new CustomEvent('pinvaultImagesUpdated', {
                    detail: { total: afterCount, new: newImages }
                }));
                this.notifyPageStatsChanged();

                if (this.rescanPending) {
                    this.rescanPending = false;
                    this.scanForImages();
                }
            });
        }

        processImage(img: HTMLImageElement) {
            // Skip if already processed or not a valid Pinterest image
            if (img.dataset.pinvaultProcessed || !this.isValidPinterestImage(img)) {
                return;
            }

            const sourceKey = this.getImageSourceKey(img);
            if (this.session.isIgnoredSource(sourceKey)) {
                img.dataset.pinvaultProcessed = 'ignored';
                return;
            }

            img.dataset.pinvaultProcessed = 'true';

            // Generate unique ID for the image
            const imageId = this.session.createImageId(img);

            // Find the container element
            const container = this.findImageContainer(img);
            if (!container) return;
            const overlayHost = this.findOverlayHost(container);
            if (!overlayHost) return;

            // Make container relative positioned when needed without redundant style reads.
            if (!overlayHost.classList.contains('pinvault-image-container')) {
                if (!overlayHost.style.position && getComputedStyle(overlayHost).position === 'static') {
                    overlayHost.style.position = 'relative';
                }
                overlayHost.classList.add('pinvault-image-container');
            }

            // Create overlay
            const { controls, selectOverlay } = this.createOverlayControls(imageId);
            overlayHost.appendChild(controls);

            // Store image data
            const source = classifyPinterestImage(window.location.href, img);
            this.session.addImage({
                id: imageId,
                element: img,
                container: overlayHost,
                controls,
                overlay: selectOverlay,
                url: this.getOriginalImageUrl(img),
                title: this.extractImageTitle(container),
                board: this.extractBoardName(),
                domain: window.location.hostname,
                originalFilename: this.extractOriginalFilename(img),
                sourceKey,
                source
            });
            this.autoSelection.registerImage(imageId, source !== 'recommendation');
        }

        isValidPinterestImage(img: HTMLImageElement) {
            return isValidPinterestImage(img);
        }

        getImageSourceKey(img: HTMLImageElement) {
            return this.getHighQualityUrl(img);
        }

        findImageContainer(img: HTMLElement) {
            return findImageContainer(img);
        }

        findOverlayHost(container: HTMLElement) {
            return findOverlayHost(container);
        }

        createOverlayControls(imageId: string) {
            const controls = createImageOverlayControls(imageId, {
                onToggleSelection: () => this.toggleImageSelection(imageId),
                onDownloadSingle: (button) => this.downloadSingleImage(imageId, button),
                language: this.language
            });
            const button = controls.controls.querySelector('.pinvault-single-download-btn');
            if (button instanceof HTMLButtonElement) this.singleDownloads.register(imageId, button);
            return controls;
        }

        async downloadSingleImage(imageId: string, singleDownloadBtn: HTMLButtonElement) {
            const imageData = this.session.imageElements.get(imageId);
            if (!imageData) return;
            await this.singleDownloads.start(imageId, singleDownloadBtn, async () => {
                const settings = await chrome.storage.sync.get({
                    highQuality: true,
                    singleImageDownloadMethod: 'aria2'
                });
                return chrome.runtime.sendMessage({
                    action: 'downloadImage',
                    imageData: {
                        id: imageId,
                        url: imageData.url,
                        title: imageData.title,
                        board: imageData.board,
                        domain: imageData.domain,
                        originalFilename: imageData.originalFilename
                    },
                    settings
                }).catch((error) => {
                    if (settings.singleImageDownloadMethod === 'aria2') return {
                        success: false, state: 'uncertain',
                        error: CONTENT_TRANSLATIONS[this.language].aria2LostReply
                    };
                    throw error;
                });
            });
        }

        getHighQualityUrl(img: HTMLImageElement) {
            return getHighQualityImageUrl(img);
        }

        getOriginalImageUrl(img: HTMLImageElement) {
            return getOriginalImageUrl(img);
        }

        extractImageTitle(container: HTMLElement) {
            return extractImageTitle(container);
        }

        extractBoardName() {
            return extractBoardName(window.location.href, document);
        }

        extractOriginalFilename(img: HTMLImageElement) {
            return extractOriginalFilename(img);
        }

        toggleImageSelection(imageId: string) {
            this.session.toggleImageSelection(imageId);
            this.notifyPageStatsChanged();
        }

        selectAllImages() {
            this.session.selectAllImages();
            this.notifyPageStatsChanged();
        }

        deselectAllImages() {
            this.session.deselectAllImages();
            this.notifyPageStatsChanged();
        }

        clearAllImages() {
            this.scanSuppressedUntil = Date.now() + 3000;
            this.rescanPending = false;
            if (this.scanTimeout) {
                clearTimeout(this.scanTimeout);
                this.scanTimeout = undefined;
            }
            this.autoScroller.clearPendingStopScan();
            this.autoBatchSession.reset();
            this.autoSelection.reset();
            this.singleDownloads.clear();
            this.session.clearAllImages();

            window.dispatchEvent(new CustomEvent('pinvaultImagesUpdated', {
                detail: { total: 0, new: 0 }
            }));
            this.notifyPageStatsChanged(true);
        }

        startAutoScroll() {
            this.autoSelection.enable();
            this.autoScroller.start();
        }

        stopAutoScroll(reason: 'manual' | 'exhausted' = 'manual', preserveAutoSelection = false) {
            if (!preserveAutoSelection) this.autoSelection.disable();
            this.autoScroller.stop(reason);
        }

        setupMutationObserver() {
            this.observer = new MutationObserver((mutations) => {
                if (Date.now() < this.scanSuppressedUntil) return;
                let hasNewImages = false;

                for (const mutation of mutations) {
                    for (const node of mutation.addedNodes) {
                        if (node.nodeType !== Node.ELEMENT_NODE || isOwnInjectedNode(node)) continue;
                        const el = node as Element;
                        if (el.tagName === 'IMG' || el.querySelector?.('img')) {
                            hasNewImages = true;
                            break;
                        }
                    }
                    if (hasNewImages) break;
                }

                if (hasNewImages) {
                    clearTimeout(this.scanTimeout);
                    this.scanTimeout = window.setTimeout(() => {
                        this.scanForImages();
                    }, 350);
                }
            });

            this.observer.observe(document.body, {
                childList: true,
                subtree: true
            });
        }

        setupContextMenu() {
            document.addEventListener('contextmenu', (e) => {
                const target = e.target as HTMLElement;
                const img = target.closest('img');
                if (img && this.isValidPinterestImage(img)) {
                    this.contextMenuImage = img;
                }
            });
        }

        getSelectedImagesData(_settings?: unknown) {
            return this.session.getSelectedImagesData();
        }

        getImagesInRange(startIndex = 0, endIndex = this.session.imageOrder.length) {
            this.scanForImages();
            return this.session.getImagesInRange(startIndex, endIndex);
        }

        getViewportAnchorIndex() {
            this.scanForImages();
            return this.session.getViewportAnchorIndex();
        }

        discardImagesBeforeIndex(startIndex = 0) {
            return this.session.discardImagesBeforeIndex(startIndex);
        }

        markImageStatus(imageId: string, status: string, error: string | null = null) {
            this.session.markImageStatus(imageId, status, error);
        }

        settleSingleDownload(imageId: string, settlement: SingleDownloadSettlement) {
            if (typeof imageId !== 'string' || !imageId) {
                return { success: false, removed: false, error: 'Missing imageId.' };
            }
            if (!['submitted', 'complete', 'rejected', 'interrupted'].includes(settlement.state)) {
                return { success: false, removed: false, error: 'Invalid settlement state.' };
            }
            const state = this.singleDownloads.settle(imageId, settlement);
            // A single-image button stays on the page after completion so it can be clicked again.
            // Batch individual downloads have no single-button state and retain their legacy cleanup.
            const removed = settlement.state === 'complete' && state === null
                ? this.session.removeDownloadedImage(imageId)
                : false;
            if (removed) {
                window.dispatchEvent(new CustomEvent('pinvaultImagesUpdated', {
                    detail: { total: this.session.imageElements.size, new: 0 }
                }));
                this.notifyPageStatsChanged();
            }
            return {
                success: settlement.state === 'complete' || state !== null,
                removed,
                imageId
            };
        }
    }

    // Initialize content script when DOM is ready
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => {
            window.pinVaultContent = new PinVaultContent();
        });
    } else {
        window.pinVaultContent = new PinVaultContent();
    }

} // End of prevention check

