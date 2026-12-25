const DEFAULT_TTL_MS = 30 * 1000;
const DEFAULT_TIMEOUT_MS = 5000;
const SWEEP_SIZE = 5000;

/**
 * Whether a viewer may be told a room kept to chosen roles: Orbit's answer by the door's own rule, kept for a while
 * and dropped as soon as the room's rule is told again.
 */
export class RoomVerdicts {
    private readonly answers = new Map<string, { may: boolean; askedAt: number }>();
    private readonly asking = new Map<string, Promise<boolean | undefined>>();
    /** Orbit, set by the SocketManager. Until then, and whenever it fails, nobody is told. */
    public lookup: (viewerUuid: string, playUri: string) => Promise<boolean> = () => Promise.resolve(false);

    constructor(private readonly ttlMs = DEFAULT_TTL_MS, private readonly timeoutMs = DEFAULT_TIMEOUT_MS) {}

    known(viewerUuid: string, playUri: string): boolean | undefined {
        const kept = this.answers.get(`${viewerUuid} ${playUri}`);
        return kept && Date.now() - kept.askedAt < this.ttlMs ? kept.may : undefined;
    }

    /** Undefined when Orbit failed or took too long: nobody is told then, and nothing is kept, so it is asked again. */
    ask(viewerUuid: string, playUri: string): Promise<boolean | undefined> {
        const known = this.known(viewerUuid, playUri);
        if (known !== undefined) return Promise.resolve(known);
        const key = `${viewerUuid} ${playUri}`;
        const running = this.asking.get(key);
        if (running) return running;
        const askedAt = Date.now();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error("Orbit took too long")), this.timeoutMs);
        });
        const answer: Promise<boolean | undefined> = Promise.race([this.lookup(viewerUuid, playUri), late])
            .catch((error) => {
                console.warn("RoomVerdicts => could not ask who may be told a room", error);
                return undefined;
            })
            .then((may) => {
                clearTimeout(timer);
                // Forgotten meanwhile: that answer may be about the old rule
                if (this.asking.get(key) !== answer) return this.ask(viewerUuid, playUri);
                this.asking.delete(key);
                if (may !== undefined) {
                    this.sweep();
                    this.answers.set(key, { may, askedAt });
                }
                return may;
            });
        this.asking.set(key, answer);
        return answer;
    }

    /** The room's rule was told again: nothing answered before is used. */
    forget(playUri: string): void {
        for (const kept of [this.answers, this.asking]) {
            for (const key of kept.keys()) {
                if (key.endsWith(` ${playUri}`)) kept.delete(key);
            }
        }
    }

    private sweep(): void {
        if (this.answers.size < SWEEP_SIZE) return;
        for (const [key, { askedAt }] of this.answers) {
            if (Date.now() - askedAt >= this.ttlMs) this.answers.delete(key);
        }
    }
}

export const roomVerdicts = new RoomVerdicts();
