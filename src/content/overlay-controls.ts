import { CONTENT_TRANSLATIONS, type SupportedLanguage } from '../shared/ui-translations';

type OverlayControlCallbacks = {
    onToggleSelection: () => void;
    onDownloadSingle: (button: HTMLButtonElement) => Promise<void>;
    language?: SupportedLanguage;
};

type OverlayControlElements = {
    controls: HTMLDivElement;
    selectOverlay: HTMLDivElement;
};

export function createOverlayControls(
    imageId: string,
    callbacks: OverlayControlCallbacks
): OverlayControlElements {
    const lang = callbacks.language ?? 'en';
    const copy = CONTENT_TRANSLATIONS[lang];
    const consumeEvent = (event: Event) => {
        event.preventDefault();
        event.stopPropagation();
        if ('stopImmediatePropagation' in event && typeof event.stopImmediatePropagation === 'function') {
            event.stopImmediatePropagation();
        }
    };

    const controls = document.createElement('div');
    controls.className = 'pinvault-overlay-controls';

    const topRightGroup = document.createElement('div');
    topRightGroup.className = 'pinvault-overlay-group';

    const overlay = document.createElement('div');
    overlay.className = 'pinvault-overlay';
    overlay.dataset.imageId = imageId;
    overlay.setAttribute('role', 'checkbox');
    overlay.setAttribute('aria-checked', 'false');
    overlay.setAttribute('aria-label', copy.selectImage);
    overlay.setAttribute('tabindex', '0');

    const checkbox = document.createElement('span');
    checkbox.className = 'pinvault-checkbox';
    checkbox.textContent = '[ ]';
    overlay.appendChild(checkbox);

    overlay.addEventListener('click', (e) => {
        consumeEvent(e);
        callbacks.onToggleSelection();
    });
    overlay.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            consumeEvent(e);
            callbacks.onToggleSelection();
        }
    });

    const singleDownloadBtn = document.createElement('button');
    singleDownloadBtn.className = 'pinvault-single-download-btn';
    singleDownloadBtn.type = 'button';
    singleDownloadBtn.title = copy.downloadTitle;
    singleDownloadBtn.setAttribute('aria-label', copy.downloadTitle);
    singleDownloadBtn.innerHTML = `
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <path d="M12 3v10" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
                    <path d="M8 10.5L12 14.5L16 10.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                    <path d="M4 18h16" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
                </svg>
                <span class="pinvault-single-download-btn-label">${copy.download}</span>
            `;

    // Pinterest card on homepage binds click handlers aggressively.
    // Consume pointer chain on the button so outer card doesn't steal the interaction.
    ['pointerdown', 'mousedown', 'touchstart', 'mouseup', 'touchend'].forEach((type) => {
        singleDownloadBtn.addEventListener(type, consumeEvent, { capture: true });
    });

    singleDownloadBtn.addEventListener('click', async (e) => {
        consumeEvent(e);
        await callbacks.onDownloadSingle(singleDownloadBtn);
    });

    topRightGroup.appendChild(overlay);
    controls.appendChild(topRightGroup);
    controls.appendChild(singleDownloadBtn);

    return { controls, selectOverlay: overlay };
}
