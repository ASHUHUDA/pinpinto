const CONTAINER_SELECTORS = [
    '[data-test-id="pin"]',
    '[data-test-id="visual-search-pin"]',
    '.GrowthUnauthPin',
    '.Pin',
    '.pinWrapper'
] as const;

const TITLE_SELECTORS = [
    '[data-test-id="pin-title"]',
    '.Pin-title',
    '.pinTitle',
    'h3',
    'h2',
    '[role="button"] div',
    'a[href*="/pin/"] div'
] as const;

const NON_BOARD_SEGMENTS = new Set([
    'search',
    'pin',
    'ideas',
    'today',
    'explore',
    'settings',
    'business',
    '_'
]);

const OWN_NODE_CLASSES = [
    'pinvault-overlay-controls',
    'pinvault-context-menu-feedback',
    'pinvault-scroll-indicator'
];

export function findImageContainer(img: HTMLElement): HTMLElement | null {
    let container = img.parentElement;

    for (let i = 0; i < 6 && container; i++) {
        if (CONTAINER_SELECTORS.some((selector) => container?.matches?.(selector))) {
            return container;
        }
        container = container.parentElement;
    }

    container = img.parentElement;
    for (let i = 0; i < 4 && container; i++) {
        if (container.clientWidth > 100 && container.clientHeight > 100) {
            return container;
        }
        container = container.parentElement;
    }

    return img.parentElement;
}

export function findOverlayHost(container: HTMLElement): HTMLElement {
    // 首页卡片常见结构是 <a> 包裹图片，若把按钮插在 <a> 内会触发跳转。
    // 这里强制把覆盖层挂到链接外层，避免点击单图按钮时被页面导航事件抢占。
    const linkAncestor = container.closest('a[href]');
    if (linkAncestor?.parentElement) {
        return linkAncestor.parentElement as HTMLElement;
    }
    return container;
}

export function extractImageTitle(container: HTMLElement): string {
    for (const selector of TITLE_SELECTORS) {
        const titleElement = container.querySelector(selector);
        const text = titleElement?.textContent?.trim();
        if (text) return text;
    }
    return 'Pinterest Image';
}

export function extractBoardName(pageUrl = window.location.href, doc: Document = document): string {
    try {
        const segments = new URL(pageUrl).pathname.split('/').filter(Boolean);
        if (segments.length >= 2 && !NON_BOARD_SEGMENTS.has(segments[0].toLowerCase())) {
            return decodeURIComponent(segments[1]);
        }
    } catch {
        // Ignore malformed URLs and fall back to DOM inspection.
    }

    const boardElement = doc.querySelector('[data-test-id="board-name"], .boardName, .Board-name');
    const boardText = boardElement?.textContent?.trim();
    if (boardText) return boardText;

    return 'Pinterest';
}

export function extractOriginalFilename(img: HTMLImageElement): string {
    const url = img.src || img.dataset.src || '';
    const urlParts = url.split('/');
    return urlParts[urlParts.length - 1] || 'image.jpg';
}

export function isOwnInjectedNode(node: Node): boolean {
    if (node.nodeType !== Node.ELEMENT_NODE) return false;
    const el = node as Element;
    return OWN_NODE_CLASSES.some((className) => el.classList?.contains(className));
}
