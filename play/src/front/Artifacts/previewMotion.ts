/** One controller for all visible panels. The existing buttons remain responsible for opening. */
interface Motion {
    clip?: string;
    key: string;
    chat: boolean;
    passive: boolean;
}
interface Card extends Motion {
    host: HTMLElement;
    box: HTMLElement;
}
type Timer = ReturnType<typeof setTimeout>;
const cards = new Map<HTMLElement, Card>();
const played = new Set<string>();
const PLAY_AFTER = 200,
    LOOK_AFTER = 500,
    SETTLE = 500,
    HOVER = 250,
    SLIP = 12;
let active: { card: Card; video: HTMLVideoElement } | undefined;
let hold:
    | { card: Card; id: number; x: number; y: number; start: Timer; look: Timer; ready: boolean; peeking: boolean }
    | undefined;
let hover: Timer | undefined, settle: Timer | undefined;
let scroller: EventTarget | null = null;
let over: Card | undefined;
/** The pointer has rested on the card long enough to play: a clip that comes later starts at once. */
let rested = false;
let fingers = 0;
let swallow: Card | undefined;

const matches = (query: string) => window.matchMedia?.(query).matches === true;
const calm = () =>
    matches("(prefers-reduced-motion: reduce)") ||
    (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;

function find(target: EventTarget | null) {
    const host = target instanceof Element ? target.closest<HTMLElement>("[data-preview-button]") : null;
    return host ? cards.get(host) : undefined;
}

function visible({ box, host }: Card) {
    const rect = box.getBoundingClientRect();
    if (
        !rect.height ||
        !rect.width ||
        rect.top < 0 ||
        rect.left < 0 ||
        rect.bottom > innerHeight ||
        rect.right > innerWidth
    )
        return;
    // Covers clipped by a sheet, a sideways rail or another panel cannot start a download.
    if (document.elementFromPoint) {
        const x = rect.left + rect.width / 2;
        for (const y of [rect.top + rect.height * 0.12, rect.bottom - rect.height * 0.12]) {
            if (!host.contains(document.elementFromPoint(x, y))) return;
        }
    }
    return rect;
}
function stop() {
    if (!active) return;
    const { card, video } = active;
    active = undefined;
    delete card.box.dataset.playing;
    video.onended = null;
    video.onerror = null;
    video.pause();
    video.removeAttribute("src");
    video.load();
}
function play(card: Card) {
    if (active?.card === card || !card.clip || document.hidden || !visible(card)) return;
    const video = card.box.querySelector("video");
    if (!video) return;
    stop();
    const run = { card, video };
    active = run;
    const failed = () => {
        if (active === run) stop();
    };
    function start() {
        if (active !== run) return;
        run.video.currentTime = 0;
        void run.video.play().then(() => {
            if (active === run) card.box.dataset.playing = "";
        }, failed);
    }
    video.onerror = failed;
    video.onended = () => {
        if (active !== run) return;
        if (hold?.card === card || over === card) start();
        else stop();
    };
    video.muted = true;
    video.src = card.clip;
    start();
}

function clearHover() {
    over = undefined;
    rested = false;
    clearTimeout(hover);
}
function release(cancel: boolean) {
    if (!hold) return;
    clearTimeout(hold.start);
    clearTimeout(hold.look);
    delete hold.card.host.dataset.looking;
    if (cancel || hold.peeking) swallow = hold.card;
    hold = undefined;
    stop();
}
function cancel() {
    scroller = null;
    clearTimeout(settle);
    clearHover();
    release(true);
    stop();
}

function middle() {
    let best: Card | undefined,
        away = Infinity;
    for (const card of cards.values()) {
        if (card.chat || !card.clip || played.has(card.key)) continue;
        if (scroller instanceof Element && !scroller.contains(card.box)) continue;
        const rect = visible(card);
        if (!rect) continue;
        const distance = Math.abs(rect.top + rect.height / 2 - innerHeight / 2);
        const first = best && card.host.compareDocumentPosition(best.host) & Node.DOCUMENT_POSITION_FOLLOWING;
        if (distance < away - 2 || (Math.abs(distance - away) <= 2 && first)) {
            best = card;
            away = distance;
        }
    }
    return best;
}

function wait() {
    clearTimeout(settle);
    if (!scroller || fingers || matches("(hover: hover) and (pointer: fine)")) return;
    settle = setTimeout(() => {
        if (fingers || hold || active || document.hidden || calm()) return;
        const card = middle();
        scroller = null;
        if (card) {
            played.add(card.key);
            play(card);
        }
    }, SETTLE);
}

function scroll(event: Event) {
    cancel();
    scroller = event.target;
    wait();
}

function down(event: PointerEvent) {
    if (event.pointerType === "mouse") return;
    cancel();
    if (!event.isPrimary || fingers > 1) return;
    swallow = undefined;
    const card = find(event.target);
    if (!card || card.chat) return;
    hold = {
        card,
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        peeking: false,
        ready: false,
        start: setTimeout(() => {
            if (hold?.card !== card) return;
            hold.ready = true;
            play(card);
        }, PLAY_AFTER),
        look: setTimeout(() => {
            if (!hold) return;
            hold.peeking = true;
            card.host.dataset.looking = "";
        }, LOOK_AFTER),
    };
}

function move(event: PointerEvent) {
    if (event.pointerType === "mouse") {
        const card = find(event.target);
        if (card === over) return;
        clearHover();
        stop();
        over = card;
        if (card && !calm()) {
            hover = setTimeout(() => {
                rested = true;
                play(card);
            }, HOVER);
        }
        return;
    }
    if (hold?.id === event.pointerId && Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > SLIP)
        release(true);
}
function leave(event: PointerEvent) {
    if (over && event.pointerType === "mouse" && !over.host.contains(event.relatedTarget as Node | null)) {
        clearHover();
        stop();
    }
}
function up(event: PointerEvent) {
    if (hold?.id === event.pointerId) release(event.type === "pointercancel");
}
function touch(event: TouchEvent) {
    fingers = event.touches.length;
    if (fingers > 1) cancel();
    if (!fingers && scroller) wait();
}
function click(event: MouseEvent) {
    if (swallow && find(event.target) === swallow && event.detail !== 0) {
        event.preventDefault();
        event.stopImmediatePropagation();
    }
    swallow = undefined;
    cancel();
}
function context(event: MouseEvent) {
    if (hold && find(event.target) === hold.card) event.preventDefault();
}
function hide() {
    fingers = 0;
    cancel();
}
function listen() {
    const undo: (() => void)[] = [];
    const capture = { capture: true };
    const passive = { ...capture, passive: true };
    function on<K extends keyof WindowEventMap>(
        name: K,
        listener: (event: WindowEventMap[K]) => void,
        options: AddEventListenerOptions
    ) {
        window.addEventListener(name, listener, options);
        undo.push(() => window.removeEventListener(name, listener, options));
    }
    on("scroll", scroll, passive);
    on("pointerdown", down, passive);
    on("pointermove", move, passive);
    on("pointerout", leave, passive);
    on("pointercancel", up, passive);
    on("pointerup", up, passive);
    on("touchstart", touch, passive);
    on("touchend", touch, passive);
    on("touchcancel", touch, passive);
    on("click", click, capture);
    on("contextmenu", context, capture);
    on("blur", hide, capture);
    document.addEventListener("visibilitychange", hide, capture);
    return () => {
        document.removeEventListener("visibilitychange", hide, capture);
        undo.forEach((remove) => remove());
    };
}
let listeners: (() => void) | undefined;

/** Svelte action. Small collection mosaics are passive. A phone chat keeps its own message menu. */
export function previewMotion(box: HTMLElement, options: Motion) {
    const host = box.closest<HTMLElement>("button,.artifact-card");
    if (!host || options.passive) return;
    const card = { ...options, host, box };
    host.dataset.previewButton = card.chat ? "chat" : "list";
    cards.set(host, card);
    listeners ??= listen();
    function remove() {
        if (hold?.card === card || over === card || active?.card === card) cancel();
        if (swallow === card) swallow = undefined;
        if (
            played.has(card.key) &&
            !Array.from(cards.values()).some((other) => other !== card && other.key === card.key)
        )
            played.delete(card.key);
    }
    return {
        update(next: Motion) {
            if (next.key !== card.key) remove();
            else if (next.clip !== card.clip) {
                // A preview can arrive under a stationary finger or pointer. Keep both the timers and
                // any pending click suppression, and wait for Svelte to mount the video.
                if (active?.card === card) stop();
                const waiting = () => (hold?.card === card && hold.ready) || (over === card && rested);
                if (next.clip && waiting()) {
                    queueMicrotask(() => {
                        if (waiting()) play(card);
                    });
                }
            }
            Object.assign(card, next);
        },
        destroy() {
            remove();
            cards.delete(host);
            delete host.dataset.previewButton;
            if (!cards.size) {
                hide();
                listeners?.();
                listeners = undefined;
            }
        },
    };
}
