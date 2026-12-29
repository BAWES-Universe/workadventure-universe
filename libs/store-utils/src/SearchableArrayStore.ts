import type { Readable, Subscriber, Unsubscriber } from "svelte/store";
import { writable } from "svelte/store";
import { Subject } from "rxjs";

/** The way a Map compares keys (SameValueZero): a NaN key is found again. */
function sameKey<K>(a: K, b: K): boolean {
    return a === b || (a !== a && b !== b);
}

/**
 * Is it an array? Is it a map? Is it a Svelte store? This is all at once!
 *
 * The SearchableArrayStore is an array that is also a Svelte store (it will be updated each time the array is updated)
 * Furthermore, it is searchable in O(1)
 * In addition you can listen when a new item is pushed in the array
 */
export class SearchableArrayStore<K, V> extends Array<V> implements Readable<Array<V>> {
    private readonly store = writable(this);
    private readonly storesByKey = new Map<K, V>();
    private readonly _pushSubject = new Subject<V>();
    public readonly onPush = this._pushSubject.asObservable();

    constructor(private getKeyCallback: (item: V) => K) {
        super();
    }

    subscribe(run: Subscriber<Array<V>>, invalidate?: (value?: Array<V>) => void): Unsubscriber {
        return this.store.subscribe(run, invalidate);
    }

    clear() {
        super.splice(0, this.length);
        this.store.set(this);
        this.storesByKey.clear();
    }

    delete(key: K): boolean {
        const index = super.findIndex((item) => sameKey(this.getKeyCallback(item), key));
        if (index !== -1) {
            this.splice(index, 1);
            return true;
        }
        return false;
    }

    push(...items: V[]): number {
        const { newItems, updatedItems } = this.separateNewAndUpdatedItems(items);

        updatedItems.forEach((item) => this.update(item));

        const number = super.push(...newItems);

        for (const item of newItems) {
            this.storesByKey.set(this.getKeyCallback(item), item);
        }
        this.store.set(this);
        for (const item of newItems) {
            this._pushSubject.next(item);
        }
        return number;
    }

    unshift(...items: V[]): number {
        const { newItems, updatedItems } = this.separateNewAndUpdatedItems(items);

        updatedItems.forEach((item) => this.update(item));
        const number = super.unshift(...newItems);

        for (const item of newItems) {
            this.storesByKey.set(this.getKeyCallback(item), item);
        }
        this.store.set(this);
        return number;
    }

    reverse(): V[] {
        super.reverse();
        this.store.set(this);
        return this;
    }

    shift(): V | undefined {
        const item = super.shift();
        if (item) {
            this.storesByKey.delete(this.getKeyCallback(item));
        }
        this.store.set(this);
        return item;
    }

    pop(): V | undefined {
        const item = super.pop();
        if (item) {
            this.storesByKey.delete(this.getKeyCallback(item));
        }
        this.store.set(this);
        return item;
    }

    splice(start: number, deleteCount?: number): V[];
    splice(start: number, deleteCount: number, ...addItems: V[]): V[];
    splice(start: number, ...rest: [deleteCount?: number, ...addItems: V[]]): V[] {
        // Like the array method: only a count that is left out (not an undefined one) removes everything from `start` on
        const [deleteCount, ...addItems] = rest;
        // The start is cut to a whole number first, as the array method does (a NaN is 0)
        const whole = Number.isNaN(Number(start)) ? 0 : Math.trunc(Number(start));
        const from = whole < 0 ? Math.max(this.length + whole, 0) : Math.min(whole, this.length);
        // `super.splice` builds its result with this class (as `Symbol.species`), which cannot be used as an array: it is copied to one
        const removedItems = Array.from(
            rest.length === 0 ? super.splice(start) : super.splice(start, deleteCount ?? 0)
        );
        for (const item of removedItems) {
            const key = this.getKeyCallback(item);
            // A key that was put in again by another item stays
            if (sameKey<unknown>(this.storesByKey.get(key), item)) this.storesByKey.delete(key);
        }

        // An item whose key is already in the list replaces it in its place (as `push` does), it is not put in twice
        const added: V[] = [];
        for (const item of addItems) {
            const key = this.getKeyCallback(item);
            if (this.storesByKey.has(key) || added.some((other) => sameKey(this.getKeyCallback(other), key))) {
                const at = added.findIndex((other) => sameKey(this.getKeyCallback(other), key));
                if (at === -1) {
                    // Not announced yet: the list is told once, when everything is in place
                    this.replace(item);
                } else {
                    added[at] = item;
                }
            } else {
                added.push(item);
            }
        }
        if (added.length > 0) {
            super.splice(from, 0, ...added);
            for (const item of added) {
                this.storesByKey.set(this.getKeyCallback(item), item);
            }
        }
        this.store.set(this);
        return removedItems;
    }

    get(key: K): V | undefined {
        return this.storesByKey.get(key);
    }

    has(key: K): boolean {
        return this.storesByKey.has(key);
    }

    getKeys(): IterableIterator<K> {
        return this.storesByKey.keys();
    }

    update(value: V) {
        this.replace(value);
        this.store.set(this);
    }

    /** Puts the item in the place of the one with its key, without telling the subscribers. */
    private replace(value: V) {
        this.storesByKey.set(this.getKeyCallback(value), value);
        const index = super.findIndex((item) => sameKey(this.getKeyCallback(item), this.getKeyCallback(value)));

        this[index] = value;
    }

    private separateNewAndUpdatedItems(items: V[]): { newItems: V[]; updatedItems: V[] } {
        return items.reduce(
            (acc, currItem) => {
                if (this.storesByKey.has(this.getKeyCallback(currItem))) {
                    acc.updatedItems.push(currItem);
                } else {
                    acc.newItems.push(currItem);
                }

                return acc;
            },
            {
                newItems: [],
                updatedItems: [],
            } as {
                newItems: V[];
                updatedItems: V[];
            }
        );
    }
}
