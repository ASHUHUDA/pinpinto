import { CONTENT_TRANSLATIONS, type SupportedLanguage } from '../shared/ui-translations';

export type SingleDownloadPhase = 'idle' | 'pending' | 'submitted' | 'uncertain' | 'complete' | 'retry';

export type SingleDownloadState = {
    imageId: string;
    phase: SingleDownloadPhase;
    disabled: boolean;
    error: string | null;
    removeImageId: string | null;
};

export type SingleDownloadSettlement = {
    state: 'submitted' | 'uncertain' | 'complete' | 'rejected' | 'interrupted';
    error?: string | null;
};

type SingleDownloadStartResult = {
    success?: boolean;
    submitted?: boolean;
    state?: string;
    error?: string | null;
};

type SingleDownloadEntry = {
    button: HTMLButtonElement;
    state: SingleDownloadState;
};

export function createSingleDownloadState(imageId: string): SingleDownloadState {
    return {
        imageId,
        phase: 'idle',
        disabled: false,
        error: null,
        removeImageId: null
    };
}

export function acceptSingleDownload(state: SingleDownloadState): {
    accepted: boolean;
    state: SingleDownloadState;
} {
    if (state.phase === 'pending' || state.phase === 'submitted' || state.phase === 'uncertain') {
        return { accepted: false, state };
    }
    return {
        accepted: true,
        state: {
            ...state,
            phase: 'pending',
            disabled: true,
            error: null,
            removeImageId: null
        }
    };
}

export function settleSingleDownload(
    state: SingleDownloadState,
    settlement: SingleDownloadSettlement
): SingleDownloadState {
    if (state.phase !== 'pending') return state;
    if (settlement.state === 'uncertain') {
        return { ...state, phase: 'uncertain', disabled: true, error: settlement.error || 'Check the downloader queue before retrying.', removeImageId: null };
    }
    if (settlement.state === 'submitted') {
        return {
            ...state,
            phase: 'submitted',
            disabled: true,
            error: null,
            removeImageId: null
        };
    }
    if (settlement.state === 'complete') {
        return {
            ...state,
            phase: 'complete',
            disabled: false,
            error: null,
            removeImageId: null
        };
    }
    return {
        ...state,
        phase: 'retry',
        disabled: false,
        error: settlement.error || 'Download failed',
        removeImageId: null
    };
}

export class SingleDownloadController {
    private readonly entries = new Map<string, SingleDownloadEntry>();
    private language: SupportedLanguage = 'en';

    setLanguage(language: SupportedLanguage): void {
        if (this.language === language) return;
        this.language = language;
        this.entries.forEach(({ button, state }) => this.render(button, state));
    }

    register(imageId: string, button: HTMLButtonElement): void {
        const existing = this.entries.get(imageId);
        const state = existing?.state ?? createSingleDownloadState(imageId);
        this.entries.set(imageId, { button, state });
        this.render(button, state);
    }

    async start(
        imageId: string,
        button: HTMLButtonElement,
        startDownload: () => Promise<SingleDownloadStartResult>
    ): Promise<boolean> {
        this.register(imageId, button);
        const entry = this.entries.get(imageId)!;
        const accepted = acceptSingleDownload(entry.state);
        if (!accepted.accepted) return false;

        entry.state = accepted.state;
        this.render(entry.button, entry.state);
        try {
            const response = await startDownload();
            if (response?.success === true) {
                if (response.submitted === true || response.state === 'submitted') {
                    this.applySettlement(entry, { state: 'submitted' });
                }
                return true;
            }
            this.applySettlement(entry, {
                state: response?.state === 'uncertain' ? 'uncertain' : 'rejected',
                error: response?.error || 'The browser rejected the download request.'
            });
        } catch (error) {
            this.applySettlement(entry, {
                state: 'rejected',
                error: error instanceof Error ? error.message : String(error)
            });
        }
        return false;
    }

    settle(imageId: string, settlement: SingleDownloadSettlement): SingleDownloadState | null {
        const entry = this.entries.get(imageId);
        if (!entry) return null;
        return this.applySettlement(entry, settlement);
    }

    remove(imageId: string): void {
        this.entries.delete(imageId);
    }

    clear(): void {
        this.entries.clear();
    }

    private applySettlement(
        entry: SingleDownloadEntry,
        settlement: SingleDownloadSettlement
    ): SingleDownloadState {
        entry.state = settleSingleDownload(entry.state, settlement);
        this.render(entry.button, entry.state);
        return entry.state;
    }

    private render(button: HTMLButtonElement, state: SingleDownloadState): void {
        const copy = CONTENT_TRANSLATIONS[this.language];
        const label = button.querySelector('.pinvault-single-download-btn-label');
        button.classList.toggle('success', state.phase === 'complete');
        button.classList.toggle('error', state.phase === 'retry');
        button.classList.toggle('uncertain', state.phase === 'uncertain');
        button.disabled = state.disabled;

        const text = state.phase === 'pending'
            ? copy.downloading
            : state.phase === 'retry'
                ? copy.retry
                : state.phase === 'uncertain'
                    ? copy.uncertain
                : state.phase === 'submitted'
                    ? copy.sentExternal
                : state.phase === 'complete'
                    ? '✅'
                    : copy.download;
        if (label instanceof HTMLElement) label.textContent = text;
        const icon = button.querySelector('svg');
        if (icon) icon.style.display = state.phase === 'complete' ? 'none' : '';

        const detail = state.error ? `: ${state.error}` : '';
        button.title = state.phase === 'uncertain' ? `${text}${detail}` : state.phase === 'retry'
            ? `${copy.failedPrefix}${detail}`
            : state.phase === 'complete'
                ? copy.completeTitle
                : state.phase === 'idle'
                    ? copy.downloadTitle
                    : text;
        button.setAttribute('aria-label', button.title);
    }
}
