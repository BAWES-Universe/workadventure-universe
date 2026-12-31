import axios from 'axios';
import { applyFileLimits } from '../services/FileLimits';
import { DEFAULT_VOICE_ORBIT_SETTINGS } from '../voice/settings';
import { resolveAdminApiEndpoint } from './AdminApiService';

/** Public numbers only. Use the existing server limits cadence and timeout, without sending credentials.
 * Read once before accepting requests, then schedule the next read only after this one finishes. */
export async function watchFileLimits(base: string): Promise<() => void> {
    if (!base) return () => {};
    let stopped = false;
    let timer: NodeJS.Timeout | undefined;
    const refresh = async (): Promise<void> => {
        try {
            const response = await axios.get(resolveAdminApiEndpoint(base, 'api/file-limits'), {
                headers: { 'Cache-Control': 'no-store' },
                timeout: DEFAULT_VOICE_ORBIT_SETTINGS.timeoutMs,
                // A settings answer contains only numbers. Reuse the parser job header budget.
                maxContentLength: 64 * 1024,
                maxRedirects: 0,
            });
            if (!stopped && !applyFileLimits(response.data?.values)) console.warn('file_limits_invalid');
        } catch {
            if (stopped) return;
            applyFileLimits(undefined);
            console.warn('file_limits_unavailable');
        }
        if (stopped) return;
        timer = setTimeout(() => void refresh(), DEFAULT_VOICE_ORBIT_SETTINGS.limitsCacheMs);
        timer.unref();
    };
    await refresh();
    return () => {
        stopped = true;
        clearTimeout(timer);
    };
}
