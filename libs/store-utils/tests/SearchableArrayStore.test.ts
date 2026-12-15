import { describe, it, expect, vi } from "vitest";
import { SearchableArrayStore } from "../src/SearchableArrayStore";

// Sample item type for testing
type Item = { id: number; name: string };

describe("SearchableArrayStore", () => {
    const getKey = (item: Item) => item.id;

    it("should add new items and trigger subscriptions", async () => {
        const store = new SearchableArrayStore(getKey);
        const subscription = vi.fn();

        // Subscribe to the store
        store.subscribe(subscription);

        // Push new items
        store.push({ id: 1, name: "Item 1" });
        store.push({ id: 2, name: "Item 2" });

        // Verify store state
        expect(store.length).toBe(2);
        expect(store[0].name).toBe("Item 1");

        // Verify subscription calls
        expect(subscription).toHaveBeenCalledTimes(3); // initial + each push
    });

    it("should retrieve an item by key", () => {
        const store = new SearchableArrayStore(getKey);
        store.push({ id: 1, name: "Item 1" });

        const item = store.get(1);
        expect(item?.name).toBe("Item 1");
    });

    it("should delete an item by key", () => {
        const store = new SearchableArrayStore(getKey);
        store.push({ id: 1, name: "Item 1" });
        const deleted = store.delete(1);

        expect(deleted).toBe(true);
        expect(store.length).toBe(0);
        expect(store.get(1)).toBeUndefined();
    });

    it("should update an existing item by key", () => {
        const store = new SearchableArrayStore(getKey);
        store.push({ id: 1, name: "Item 1" });

        store.update({ id: 1, name: "Updated Item 1" });
        const item = store.get(1);

        expect(item?.name).toBe("Updated Item 1");
    });

    it("should notify on new item push", async () => {
        const store = new SearchableArrayStore(getKey);
        const item = { id: 1, name: "New Item" };

        let pushedItem;
        store.onPush.subscribe((item) => (pushedItem = item));
        store.push(item);

        expect(pushedItem).toEqual(item);
    });

    it("should handle unshift method correctly", () => {
        const store = new SearchableArrayStore(getKey);
        store.unshift({ id: 1, name: "Item 1" });
        store.unshift({ id: 2, name: "Item 2" });

        expect(store[0].id).toBe(2);
        expect(store.length).toBe(2);
    });

    it("should clear the store", () => {
        const store = new SearchableArrayStore(getKey);
        store.push({ id: 1, name: "Item 1" });
        store.clear();

        expect(store.length).toBe(0);
        expect(store.get(1)).toBeUndefined();
    });

    it("should correctly reverse the array", () => {
        const store = new SearchableArrayStore(getKey);
        store.push({ id: 1, name: "Item 1" });
        store.push({ id: 2, name: "Item 2" });

        store.reverse();
        expect(store[0].id).toBe(2);
        expect(store[1].id).toBe(1);
    });

    it("should correctly shift the first item", () => {
        const store = new SearchableArrayStore(getKey);
        store.push({ id: 1, name: "Item 1" });
        store.push({ id: 2, name: "Item 2" });

        const shifted = store.shift();
        expect(shifted?.id).toBe(1);
        expect(store.length).toBe(1);
    });

    it("should correctly pop the last item", () => {
        const store = new SearchableArrayStore(getKey);
        store.push({ id: 1, name: "Item 1" });
        store.push({ id: 2, name: "Item 2" });

        const popped = store.pop();
        expect(popped?.id).toBe(2);
        expect(store.length).toBe(1);
    });

    it("should correctly splice items", () => {
        const store = new SearchableArrayStore(getKey);
        store.push({ id: 1, name: "Item 1" });
        store.push({ id: 2, name: "Item 2" });
        store.push({ id: 3, name: "Item 3" });

        store.splice(1, 1);
        expect(store.length).toBe(2);
        expect(store[0].id).toBe(1);
        expect(store[1].id).toBe(3);
    });

    describe("splice", () => {
        const filled = () => {
            const store = new SearchableArrayStore(getKey);
            [1, 2, 3].forEach((id) => store.push({ id, name: `Item ${id}` }));
            return store;
        };
        const ids = (store: SearchableArrayStore<number, Item>) => Array.from(store, (item) => item.id);

        it("removes everything from the start when the count is left out", () => {
            const store = filled();
            expect(store.splice(1).map((item) => item.id)).toEqual([2, 3]);
            expect(ids(store)).toEqual([1]);
            expect(store.has(2)).toBe(false);
        });

        it("inserts at the place given, also with a count of 0, and finds the item by its key", () => {
            const store = filled();
            store.splice(1, 0, { id: 9, name: "Nine" });
            expect(ids(store)).toEqual([1, 9, 2, 3]);
            expect(store.get(9)?.name).toBe("Nine");
        });

        it("treats an explicit undefined count as 0, like the array method, and still inserts", () => {
            const store = filled();
            store.splice(1, undefined as unknown as number, { id: 9, name: "Nine" });
            expect(ids(store)).toEqual([1, 9, 2, 3]);
            store.push({ id: 10, name: "Ten" });
            expect(ids(store)).toEqual([1, 9, 2, 3, 10]);
        });

        it("replaces an item whose key is already there instead of putting it in twice", () => {
            const store = filled();
            store.splice(0, 0, { id: 3, name: "Three again" });
            expect(ids(store)).toEqual([1, 2, 3]);
            expect(store.get(3)?.name).toBe("Three again");
            store.delete(3);
            expect(store.has(3)).toBe(false);
            expect(ids(store)).toEqual([1, 2]);
        });

        it("takes an item in again that is removed by the same call", () => {
            const store = filled();
            const again = { id: 2, name: "Two again" };
            store.splice(1, 1, again);
            expect(ids(store)).toEqual([1, 2, 3]);
            expect(store.get(2)).toBe(again);
        });

        it("cuts a fractional start to a whole number like the array method", () => {
            const negative = filled();
            negative.splice(-0.5, 0, { id: 9, name: "Nine" });
            expect(ids(negative)).toEqual([9, 1, 2, 3]);
            const positive = filled();
            positive.splice(1.9, 1, { id: 8, name: "Eight" });
            expect(ids(positive)).toEqual([1, 8, 3]);
            const notANumber = filled();
            notANumber.splice(Number.NaN, 0, { id: 7, name: "Seven" });
            expect(ids(notANumber)).toEqual([7, 1, 2, 3]);
        });

        it("finds a NaN key again, as a Map does, when it replaces an item", () => {
            const store = new SearchableArrayStore<number, Item>(getKey);
            store.push({ id: Number.NaN, name: "first" });
            store.push({ id: 2, name: "Two" });
            store.splice(0, 0, { id: Number.NaN, name: "replacement" });
            expect(Array.from(store, (item) => item.name)).toEqual(["replacement", "Two"]);
            expect(store.get(Number.NaN)?.name).toBe("replacement");
            expect("-1" in store).toBe(false);
        });

        it("lets go of a NaN value that is removed, so it can be put in again", () => {
            const store = new SearchableArrayStore<number, number>((value) => value);
            store.push(Number.NaN);
            store.splice(0, 1);
            expect(store.length).toBe(0);
            expect(store.has(Number.NaN)).toBe(false);

            store.push(Number.NaN);
            expect(store.length).toBe(1);
            expect("-1" in store).toBe(false);
            expect(store.delete(Number.NaN)).toBe(true);
            expect(store.length).toBe(0);
        });

        it("tells the subscribers once, when every replacement and insertion is in place", () => {
            const store = filled();
            const seen: number[][] = [];
            let reentered = false;
            store.subscribe((list) => {
                seen.push(Array.from(list, (item) => item.id));
                // A subscriber that puts a pending item in while it is told
                if (!reentered && list.length === 4 && !store.has(5)) {
                    reentered = true;
                    store.push({ id: 5, name: "Five" });
                }
            });
            seen.length = 0;

            store.splice(1, 0, { id: 3, name: "Three again" }, { id: 4, name: "Four" });

            // Never told with the replacement made and the new item still to come
            expect(seen[0]).toEqual([1, 4, 2, 3]);
            expect(Array.from(store, (item) => item.id)).toEqual([1, 4, 2, 3, 5]);
            expect(store.get(3)?.name).toBe("Three again");
        });

        it("returns an array that can be pushed to", () => {
            const store = filled();
            const removed = store.splice(0, 2);
            expect(() => removed.push({ id: 7, name: "Seven" })).not.toThrow();
            expect(removed.map((item) => item.id)).toEqual([1, 2, 7]);
        });
    });

    it("should return the correct value for has(key)", () => {
        const store = new SearchableArrayStore(getKey);
        store.push({ id: 1, name: "Item 1" });

        expect(store.has(1)).toBe(true);
        expect(store.has(2)).toBe(false);
    });
});
