/** When a usage report is sent again, each after the try before it: the times the reports of work calls use. */
export const USAGE_REPORT_AGAIN_MS = [500, 2_000, 30_000, 120_000, 600_000];

/**
 * A usage report is sent until Orbit has it: the same one every time, under its own id, so Orbit counts it once. Nothing waits
 * for more than the first try. Reports still unconfirmed are held here, to be sent once more when the server stops.
 */
export class UsageReports {
    private readonly unconfirmed = new Set<() => Promise<boolean>>();

    /**
     * `send` sends the one report and says whether Orbit has it, or 'refused' when sending it again can't change the answer.
     * `done` is told once: when Orbit has it, or when it is given up. Resolves with whether the first try was saved.
     */
    send(send: () => Promise<boolean | 'refused'>, done: (saved: boolean) => void): Promise<boolean> {
        let over = false;
        const finish = (saved: boolean) => {
            if (over) return;
            over = true;
            this.unconfirmed.delete(once);
            if (!saved) console.error("[AIService] A usage report could not be delivered");
            done(saved);
        };
        const once = async () => {
            let answer: boolean | 'refused' = false;
            try {
                answer = await send();
            } catch {
                // As a try that was not confirmed
            }
            if (answer === 'refused') finish(false);
            else if (answer !== false) finish(true);
            return answer !== false && answer !== 'refused';
        };
        this.unconfirmed.add(once);
        const first = once();
        void first.then(async (saved) => {
            if (saved) return;
            for (const ms of USAGE_REPORT_AGAIN_MS) {
                if (over) return;
                await wait(ms);
                if (over) return;
                await once();
            }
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
