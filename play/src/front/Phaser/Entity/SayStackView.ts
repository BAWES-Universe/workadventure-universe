import type { SayStackLine, SayStackRemovalReason, SayStackView } from "./SayStack";
import { SpeechBubble } from "./SpeechBubble";
import { ThinkingCloud } from "./ThinkingCloud";

/** Keep in sync with the `say-stack-*` animations in style.scss. */
export const SAY_STACK_ANIMATION_MS = 180;

function prefersReducedMotion(): boolean {
    try {
        return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch {
        return false;
    }
}

/**
 * Draws a {@link SayStack} as DOM: a zero-size anchor (placed by Phaser above the avatar) holding a
 * bottom-anchored column, so new lines appear at the bottom and older ones are pushed up.
 *
 * Motion: new items rise and fade in, the items they push up glide to their new place (FLIP),
 * and removed items fade out before leaving the layout. All of it is skipped with reduced motion.
 */
export class SayStackDomView implements SayStackView {
    private readonly root: HTMLDivElement;
    private readonly column: HTMLDivElement;
    private readonly lineItems = new Map<number, HTMLDivElement>();
    private thoughtItem: HTMLDivElement | undefined;
    private spoken:
        | { item: HTMLDivElement; bubble: HTMLElement; words: HTMLElement; stop: HTMLButtonElement }
        | undefined;
    private onStopSpoken: () => void = () => {};
    private readonly leaveTimers = new Set<ReturnType<typeof setTimeout>>();
    private destroyed = false;

    constructor(private readonly onChange: () => void = () => {}) {
        this.root = document.createElement("div");
        this.root.classList.add("say-stack-anchor");
        this.column = document.createElement("div");
        this.column.classList.add("say-stack");
        this.root.appendChild(this.column);
    }

    public getElement(): HTMLDivElement {
        return this.root;
    }

    /**
     * Height of the stack in layout pixels, from its bottom to the top of the highest item that is not
     * fading out; 0 when nothing stays.
     */
    public getHeight(): number {
        const highest = Array.from(this.column.children).find(
            (child): child is HTMLElement => child instanceof HTMLElement && !child.classList.contains("is-leaving")
        );
        return highest ? this.column.offsetHeight - highest.offsetTop : 0;
    }

    public addLine(line: SayStackLine): void {
        const item = this.createItem(new SpeechBubble(line.text).getElement());
        item.dataset.lineId = String(line.id);
        this.lineItems.set(line.id, item);
        this.insert(item);
    }

    public removeLine(line: SayStackLine, _reason: SayStackRemovalReason): void {
        const item = this.lineItems.get(line.id);
        this.lineItems.delete(line.id);
        if (item) {
            this.leave(item);
        }
    }

    public showThought(text: string): void {
        const cloud = new ThinkingCloud({
            text,
            maxWidth: 200,
            fontSize: 11,
            cornerRadius: 10,
            padding: 12,
            fillColor: 0xffffff,
            fillAlpha: 0.8,
        }).getElement();
        const item = this.createItem(cloud);
        item.classList.add("say-stack__item--thought");
        this.thoughtItem = item;
        this.insert(item);
    }

    public hideThought(): void {
        const item = this.thoughtItem;
        this.thoughtItem = undefined;
        if (item) {
            this.leave(item);
        }
    }

    /**
     * The words a Brick is saying, two short lines in the Say bubble, with a one-tap Stop speaking beside them. Calling
     * it again only changes the words.
     */
    public showSpokenWords(lines: readonly string[], stopLabel: string, onStop: () => void): void {
        if (this.destroyed) {
            return;
        }
        this.onStopSpoken = onStop;
        const shown = this.spoken ?? this.createSpokenWords();
        shown.words.replaceChildren(
            ...lines.map((line) => {
                const element = document.createElement("div");
                element.classList.add("say-spoken__line");
                element.dir = "auto";
                element.textContent = line;
                return element;
            })
        );
        shown.stop.setAttribute("aria-label", stopLabel);
        shown.stop.title = stopLabel;
        if (!this.spoken) {
            this.spoken = shown;
            this.insert(shown.item);
        } else {
            this.onChange();
        }
        this.sizeStop();
        // Where Phaser puts a new element is known only from the next frame
        requestAnimationFrame(() => this.sizeStop());
    }

    public hideSpokenWords(): void {
        const shown = this.spoken;
        this.spoken = undefined;
        if (shown) {
            this.leave(shown.item);
        }
    }

    public destroy(): void {
        this.destroyed = true;
        for (const timer of this.leaveTimers) {
            clearTimeout(timer);
        }
        this.leaveTimers.clear();
        this.lineItems.clear();
        this.thoughtItem = undefined;
        this.spoken = undefined;
        this.column.replaceChildren();
        this.root.remove();
    }

    private createSpokenWords() {
        const content = document.createElement("div");
        content.classList.add("say-spoken");
        const bubble = new SpeechBubble("").getElement();
        bubble.classList.remove("rounded-full");
        bubble.classList.add("say-spoken__bubble");
        const words = document.createElement("div");
        words.setAttribute("data-testid", "brick-spoken-words");
        bubble.appendChild(words);
        const stop = document.createElement("button");
        stop.type = "button";
        stop.classList.add("say-spoken__stop");
        stop.setAttribute("data-testid", "brick-stop-speaking");
        // A tap on it is for it alone: the map under it must not walk us there
        const keep = (event: Event) => event.stopPropagation();
        stop.onpointerdown = stop.onpointerup = keep;
        stop.onmousedown = stop.onmouseup = keep;
        stop.ontouchstart = stop.ontouchend = keep;
        stop.onclick = (event) => {
            event.stopPropagation();
            this.onStopSpoken();
        };
        content.append(bubble, stop);
        return { item: this.createItem(content), bubble, words, stop };
    }

    /** Keeps Stop speaking at least 44px on the screen whatever the map's zoom is. */
    private sizeStop(): void {
        const shown = this.spoken;
        if (!shown || !shown.bubble.offsetWidth) {
            return;
        }
        const scale = shown.bubble.getBoundingClientRect().width / shown.bubble.offsetWidth;
        if (!(scale > 0)) {
            return;
        }
        const size = `${Math.ceil(44 / scale)}px`;
        shown.stop.style.width = size;
        shown.stop.style.height = size;
    }

    private createItem(content: HTMLElement): HTMLDivElement {
        const item = document.createElement("div");
        item.classList.add("say-stack__item");
        const inner = document.createElement("div");
        inner.classList.add("say-stack__content", "is-entering");
        inner.addEventListener("animationend", () => inner.classList.remove("is-entering"), { once: true });
        inner.appendChild(content);
        item.appendChild(inner);
        return item;
    }

    private insert(item: HTMLDivElement): void {
        if (this.destroyed) {
            return;
        }
        this.withFlip(() => this.column.appendChild(item));
        this.onChange();
    }

    private leave(item: HTMLDivElement): void {
        if (this.destroyed) {
            return;
        }
        const detach = () => {
            this.withFlip(() => item.remove());
            this.onChange();
        };
        if (prefersReducedMotion()) {
            detach();
            return;
        }
        item.classList.add("is-leaving");
        item.firstElementChild?.classList.remove("is-entering");
        item.firstElementChild?.classList.add("is-leaving");
        const timer = setTimeout(() => {
            this.leaveTimers.delete(timer);
            detach();
        }, SAY_STACK_ANIMATION_MS);
        this.leaveTimers.add(timer);
        this.onChange();
    }

    /**
     * Runs a layout change and makes the items that moved glide from their old place (FLIP).
     * Offsets are layout pixels, so the camera zoom applied by Phaser does not skew them.
     */
    private withFlip(mutate: () => void): void {
        if (prefersReducedMotion()) {
            mutate();
            return;
        }
        const items = Array.from(this.column.children).filter(
            (child): child is HTMLElement => child instanceof HTMLElement
        );
        const distanceFromBottom = (el: HTMLElement) => this.column.offsetHeight - el.offsetTop;
        const before = new Map(items.map((el) => [el, distanceFromBottom(el)]));

        mutate();

        for (const [el, previous] of before) {
            if (!el.isConnected) {
                continue;
            }
            const delta = distanceFromBottom(el) - previous;
            if (delta === 0) {
                continue;
            }
            el.style.transition = "none";
            el.style.transform = `translateY(${delta}px)`;
            // Force a reflow so the browser starts the transition from the old place.
            void el.offsetHeight;
            el.style.transition = "";
            el.style.transform = "";
        }
    }
}
