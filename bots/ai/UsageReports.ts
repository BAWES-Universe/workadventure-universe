/** When a usage report is sent again, each after the try before it: the times the reports of work calls use. */
export const USAGE_REPORT_AGAIN_MS = [500, 2_000, 30_000, 120_000, 600_000];

/**
 * A usage report is sent until Orbit has it: the same one every time, under its own id, so Orbit counts it once. Nothing waits
 * for more than the first try. Reports still unconfirmed are held here, to be sent once more when the server stops.
 */
export class UsageReports {
    private readonly unconfirmed = new Set<() => Promise<boolean>>();

    /**
     * `send` sends the one report and says whether Orbit has it. `done` is told once: when Orbit has it, or when the last try
     * failed. Resolves with how the first try went.
     */
    send(send: () => Promise<boolean>, done: (saved: boolean) => void): Promise<boolean> {
        let over = false;
        const finish = (saved: boolean) => {
            if (over) return;
            over = true;
            this.unconfirmed.delete(once);
            done(saved);
        };
        const once = async () => {
            let saved = false;
            try {
                saved = (await send()) !== false;
            } catch {
                // As a try that was not confirmed
            }
            if (saved) finish(true);
            return saved;
        };
        this.unconfirmed.add(once);
        const first = once();
        void first.then(async (saved) => {
            if (saved) return;
            for (const ms of USAGE_REPORT_AGAIN_MS) {
                await wait(ms);
                if (over || (await once())) return;
            }
            console.error("[AIService] A usage report could not be delivered");
            finish(false);
        });
        return first;
    }

    /** Every report Orbit has not confirmed, sent once more. */
    async sendUnconfirmed(): Promise<void> {
        await Promise.all([...this.unconfirmed].map((once) => once()));
    }
}

const wait = (ms: number): Promise<void> =>
    new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        timer.unref?.();
    });
