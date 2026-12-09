export type AutoScrollStopReason = 'manual' | 'exhausted' | null;

type AutoScrollDependencies = {
    onScan: () => void;
    getIndicatorText: () => string;
};

export class AutoScrollController {
    isAutoScrolling = false;
    stopReason: AutoScrollStopReason = null;
    stoppedAt: number | null = null;
    scrollAttempts = 0;
    readonly maxScrollAttempts = 5;

    private lastScrollHeight = 0;
    private loopTimer: number | null = null;
    private periodicScanTimer: number | null = null;
    private postScrollScanTimer: number | null = null;
    private stopScanTimer: number | null = null;

    constructor(private readonly dependencies: AutoScrollDependencies) {}

    start(): void {
        if (this.isAutoScrolling) return;

        this.clearTimers();
        this.isAutoScrolling = true;
        this.lastScrollHeight = document.body.scrollHeight;
        this.scrollAttempts = 0;
        this.stopReason = null;
        this.stoppedAt = null;

        this.showIndicator();
        this.periodicScanTimer = window.setInterval(() => {
            if (this.isAutoScrolling) this.dependencies.onScan();
        }, 2000);
        this.scheduleScrollTick(1100);
    }

    stop(reason: 'manual' | 'exhausted' = 'manual', scheduleFinalScan = true): void {
        this.isAutoScrolling = false;
        this.stopReason = reason;
        this.stoppedAt = Date.now();
        this.clearTimers();
        this.hideIndicator();

        if (scheduleFinalScan) {
            this.stopScanTimer = window.setTimeout(() => {
                this.stopScanTimer = null;
                this.dependencies.onScan();
            }, 350);
        }
    }

    clearPendingStopScan(): void {
        if (this.stopScanTimer !== null) {
            clearTimeout(this.stopScanTimer);
            this.stopScanTimer = null;
        }
    }

    refreshIndicator(): void {
        const indicator = document.getElementById('pinvault-scroll-indicator');
        if (indicator) indicator.textContent = this.dependencies.getIndicatorText();
    }

    private scheduleScrollTick(delayMs: number): void {
        if (!this.isAutoScrolling) return;
        this.loopTimer = window.setTimeout(() => {
            this.loopTimer = null;
            this.runScrollStep();
        }, delayMs);
    }

    private runScrollStep(): void {
        if (!this.isAutoScrolling) return;

        const currentScrollHeight = document.body.scrollHeight;
        const scrollY = window.scrollY;
        const windowHeight = window.innerHeight;

        if (scrollY + windowHeight >= currentScrollHeight - 100) {
            window.scrollBy(0, 500);
            this.loopTimer = window.setTimeout(() => {
                this.loopTimer = null;
                if (!this.isAutoScrolling) return;

                const newScrollHeight = document.body.scrollHeight;
                if (newScrollHeight === this.lastScrollHeight) {
                    this.scrollAttempts++;
                    if (this.scrollAttempts >= this.maxScrollAttempts) {
                        this.stop('exhausted');
                        return;
                    }
                } else {
                    this.scrollAttempts = 0;
                    this.lastScrollHeight = newScrollHeight;
                    this.schedulePostScrollScan(250);
                }
                this.scheduleScrollTick(600);
            }, 1200);
            return;
        }

        const step = Math.max(420, Math.round(windowHeight * 0.7));
        window.scrollBy(0, step);
        this.schedulePostScrollScan(350);
        this.scheduleScrollTick(1400);
    }

    private schedulePostScrollScan(delayMs: number): void {
        if (this.postScrollScanTimer !== null) clearTimeout(this.postScrollScanTimer);
        this.postScrollScanTimer = window.setTimeout(() => {
            this.postScrollScanTimer = null;
            if (this.isAutoScrolling) this.dependencies.onScan();
        }, delayMs);
    }

    private clearTimers(): void {
        if (this.loopTimer !== null) {
            clearTimeout(this.loopTimer);
            this.loopTimer = null;
        }
        if (this.periodicScanTimer !== null) {
            clearInterval(this.periodicScanTimer);
            this.periodicScanTimer = null;
        }
        if (this.postScrollScanTimer !== null) {
            clearTimeout(this.postScrollScanTimer);
            this.postScrollScanTimer = null;
        }
        this.clearPendingStopScan();
    }

    private showIndicator(): void {
        const existing = document.getElementById('pinvault-scroll-indicator');
        if (existing) existing.remove();

        const indicator = document.createElement('div');
        indicator.id = 'pinvault-scroll-indicator';
        indicator.className = 'pinvault-scroll-indicator';
        indicator.textContent = this.dependencies.getIndicatorText();
        document.body.appendChild(indicator);
    }

    private hideIndicator(): void {
        document.getElementById('pinvault-scroll-indicator')?.remove();
    }
}
