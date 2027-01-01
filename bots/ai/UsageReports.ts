/** When a usage report is sent again, each after the try before it: the times the reports of work calls use. */
export const USAGE_REPORT_AGAIN_MS = [500, 2_000, 30_000, 120_000, 600_000];
/** How many given-up reports are kept for the send when the server stops, the newest ones. */
export const USAGE_REPORTS_KEPT = 1_000;

/**
 * A usage report is sent until Orbit has it: the same one every time, under its own id, so Orbit counts it once. Nothing waits
 * for more than the first try. Reports still unconfirmed, given up ones included, are held here, to be sent once more when the
 * server stops.
 */
export class UsageReports {
    private readonly unconfirmed = new Set<() => Promise<boolean>>();
    /** Those of them that are sent no more until the server stops, oldest first. */
    private readonly givenUp = new Set<() => Promise<boolean>>();

    /**
     * `send` sends the one report and says whether Orbit has it, or 'refused' when sending it again can't change the answer.
     * `done` is told once: when Orbit has it, or when it is sent no more. Resolves with whether the first try was saved.
     */
    send(send: () => Promise<boolean | 'refused'>, done: (saved: boolean) => void): Promise<boolean> {
        let over = false;
        const finish = (saved: boolean) => {
            if (over) return;
            over = true;
            if (saved) this.unconfirmed.delete(once);
            else console.error("[AIService] A usage report could not be delivered");
            done(saved);
        };
        /** Orbit has it, or never will take it: there is nothing left to send. */
        const settle = (saved: boolean) => {
            this.unconfirmed.delete(once);
            this.givenUp.delete(once);
            finish(saved);
        };
        const once = async () => {
            let answer: boolean | 'refused' = false;
            try {
                answer = await send();
            } catch {
                // As a try that was not confirmed
            }
            if (answer === 'refused') settle(false);
            else if (answer !== false) settle(true);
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
            if (over) return;
            finish(false);
            this.keep(once);
        });
        return first;
    }

    private keep(report: () => Promise<boolean>): void {
        this.givenUp.add(report);
        for (const oldest of this.givenUp) {
            if (this.givenUp.size <= USAGE_REPORTS_KEPT) return;
            this.givenUp.delete(oldest);
            this.unconfirmed.delete(oldest);
        }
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
