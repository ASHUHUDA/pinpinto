import { aria2PermissionOrigin, DEFAULT_ARIA2_ENDPOINT, MOTRIX_ARIA2_ENDPOINT, normalizeAria2Endpoint } from './aria2-settings';
import { normalizeBatchDownloadMethod } from './download-settings';
import type { SupportedLanguage } from './ui-translations';

export function updateAria2ModeLabels(language: SupportedLanguage): void {
    const label = document.getElementById('autoBatchLabel');
    if (label) label.textContent = language === 'zh' ? '自动下载（ZIP）' : 'Auto download (ZIP)';
}

export async function bindAria2Controls(getLanguage: () => SupportedLanguage): Promise<void> {
    const method = document.getElementById('batchDownloadMethod') as HTMLSelectElement | null;
    const endpoint = document.getElementById('aria2Endpoint') as HTMLInputElement | null;
    const secret = document.getElementById('aria2Secret') as HTMLInputElement | null;
    const clearSecret = document.getElementById('aria2ClearSecret') as HTMLInputElement | null;
    const button = document.getElementById('aria2TestBtn') as HTMLButtonElement | null;
    const status = document.getElementById('aria2Status');
    if (!method || !endpoint || !secret || !clearSecret || !button || !status) return;
    const report = (en: string, zh: string, markTouched = true) => {
        if (markTouched) statusTouched = true;
        status.textContent = getLanguage() === 'zh' ? zh : en;
    };
    let masked = false;
    let revision = 0;
    let methodDirty = false;
    let endpointDirty = false;
    let secretResolved = false;
    let statusTouched = false;
    const showSavedSecret = (hasSecret: boolean) => {
        masked = hasSecret;
        secretResolved = true;
        secret.value = hasSecret ? '••••••••' : '';
    };
    const updateZip = () => {
        const zip = document.getElementById('downloadAsZip') as HTMLInputElement | null;
        if (zip) zip.disabled = method.value === 'aria2';
        updateAria2ModeLabels(getLanguage());
    };

    // Bind interactive listeners before awaiting IPC/storage so immediate user actions are never dropped or overwritten.
    secret.addEventListener('focus', () => { if (masked) secret.select(); });
    secret.addEventListener('beforeinput', () => {
        // A saved marker is never editable credential text, even if the caret was moved.
        if (masked) { secret.value = ''; masked = false; revision++; }
    });
    secret.addEventListener('input', () => { masked = false; revision++; });
    clearSecret.addEventListener('change', () => { revision++; });
    endpoint.addEventListener('input', () => { endpointDirty = true; });
    endpoint.addEventListener('change', () => { endpointDirty = true; });
    method.addEventListener('change', () => {
        methodDirty = true;
        updateZip();
        void chrome.storage.sync.set({ batchDownloadMethod: normalizeBatchDownloadMethod(method.value) });
    });
    document.getElementById('aria2MotrixBtn')?.addEventListener('click', () => {
        endpoint.value = MOTRIX_ARIA2_ENDPOINT;
        endpointDirty = true;
    });
    button.addEventListener('click', async () => {
        button.disabled = true;
        endpointDirty = true;
        try {
            const url = normalizeAria2Endpoint(endpoint.value);
            const submittedRevision = revision;
            const replacement = masked ? '' : secret.value;
            const clear = clearSecret.checked;
            // Request directly in the click handler, before any await loses user activation.
            const allowed = await chrome.permissions.request({ origins: [aria2PermissionOrigin(url)] });
            if (!allowed) {
                report('Local access was not granted.', '未授予本机访问权限。');
                return;
            }
            report('Testing connection…', '正在测试连接…');
            const result = await chrome.runtime.sendMessage({
                action: 'saveAndTestAria2', endpoint: url, clearSecret: clear,
                ...(!clear && replacement ? { secret: replacement } : {})
            });
            if ((result?.success || result?.configSaved) && revision === submittedRevision) {
                showSavedSecret(result.hasSecret === true);
                clearSecret.checked = false;
            }
            if (result?.success) report(`Connected to aria2 ${result.version}. Settings saved.`, `已连接 aria2 ${result.version}，配置已保存。`);
            else if (result?.configSaved) report(`Settings saved. Connection failed: ${result.error}`, `配置已保存，连接失败：${result.error}`);
            else report(`Save not confirmed: ${result?.error ?? 'Check RPC settings.'}`, `未确认保存：${result?.error ?? '请检查 RPC 设置。'}`);
        } catch {
            report('Use an HTTP(S) localhost/127.0.0.1 RPC URL. Check the downloader and permission.', '请使用 HTTP(S) localhost/127.0.0.1 RPC 地址，并检查下载器与访问权限。');
        } finally {
            button.disabled = false;
        }
    });
    updateZip();

    const loadMethodPromise = Promise.resolve(chrome.storage.sync.get({ batchDownloadMethod: 'browser' }))
        .then((settings) => {
            if (!methodDirty) {
                method.value = normalizeBatchDownloadMethod(settings.batchDownloadMethod);
            }
            updateZip();
        })
        .catch(() => {});

    const loadConfigPromise = Promise.resolve(chrome.runtime.sendMessage({ action: 'getAria2Config' }))
        .then((config) => {
            if (!endpointDirty) {
                endpoint.value = config?.endpoint ?? DEFAULT_ARIA2_ENDPOINT;
            }
            if (!config?.success) {
                if (!statusTouched) {
                    report('Could not load RPC settings. Try again.', '读取 RPC 设置失败，请重试。', false);
                }
            } else if (revision === 0 && !secretResolved) {
                showSavedSecret(config.hasSecret === true);
                if (config.hasSecret && !statusTouched) {
                    report('Secret saved on this device. Masked value keeps it.', '密钥已保存在本机；掩码表示已保存。', false);
                }
            }
        })
        .catch(() => {
            if (!statusTouched) {
                report('Could not load RPC settings. Try again.', '读取 RPC 设置失败，请重试。', false);
            }
        });

    await Promise.all([loadMethodPromise, loadConfigPromise]);
}
