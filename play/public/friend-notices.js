// Loaded by the classic worker. Orbit retries the same delivery id until its original expiry.
(() => {
    const prefix = "universe-friend-notices-";
    const day = 24 * 60 * 60 * 1000;
    const pending = new Map();
    const shown = new Map();

    function valid(friend) {
        return typeof friend?.id === "string" && /^[\w-]+$/.test(friend.id) && Number.isSafeInteger(friend.expiresAt);
    }

    // Only an opaque delivery id and its expiry survive. No person, room or destination is written here.
    async function receipt(friend) {
        const { id, expiresAt } = friend;
        const caches = self.caches;
        const today = Math.floor(Date.now() / day);
        const names = await caches.keys();
        await Promise.all(
            names
                .filter((name) => name.startsWith(prefix) && Number(name.slice(prefix.length)) < today)
                .map((name) => caches.delete(name))
        );
        const bucket = await caches.open(prefix + Math.floor(expiresAt / day));
        const key = new URL("friend-notice/" + encodeURIComponent(id), self.registration.scope).href;
        return { read: () => bucket.match(key), save: () => bucket.put(key, new Response(String(expiresAt))) };
    }

    // Use a browser lock across overlapping worker versions, and a promise chain within older browsers.
    function serial(tag, run) {
        if (self.navigator?.locks) return self.navigator.locks.request(tag, run);
        const next = (pending.get(tag) ?? Promise.resolve()).then(run, run);
        pending.set(tag, next);
        return next.finally(() => {
            if (pending.get(tag) === next) pending.delete(tag);
        });
    }

    async function remember(friend, storage) {
        if (!valid(friend) || friend.expiresAt <= Date.now()) return;
        shown.set(friend.id, friend.expiresAt);
        const record = storage === undefined ? await receipt(friend).catch(() => undefined) : storage;
        await record?.save().catch(() => undefined);
    }

    async function show(push, closeFirst) {
        const { tag, friend } = push;
        for (const [id, expires] of shown) if (expires <= Date.now()) shown.delete(id);
        if (friend.expiresAt <= Date.now() || shown.has(friend.id)) return;
        const [displayed, storage] = await Promise.all([
            self.registration.getNotifications({ tag }),
            receipt(friend).catch(() => undefined),
        ]);
        // A worker can stop after showing a card but before saving its receipt. Recover from the visible card.
        const visible = displayed.find((card) => valid(card.data?.friend));
        if (visible) {
            await remember(visible.data.friend);
            if (visible.data.friend.id === friend.id) return;
        }
        if ((await storage?.read().catch(() => undefined)) || friend.expiresAt <= Date.now()) return;
        const arabic = /^ar(?:-|$)/i.test(self.navigator?.language ?? "");
        const title = arabic && friend.unnamed ? "شخص ما" : push.title;
        const body = arabic
            ? (friend.kind === "friendLive" ? "بث مباشر في " : "في غرفتك ") + friend.roomName
            : push.body;
        // WebKit keeps two notices with the same tag unless the older one is closed first.
        if (closeFirst) displayed.forEach((card) => card.close());
        const { id, expiresAt } = friend;
        await self.registration.showNotification(title, {
            body,
            tag,
            icon: "/static/images/logo-WA-min.png",
            badge: "/static/images/logo-WA-min.png",
            renotify: true,
            silent: false,
            data: { tabUrl: push.url, friend: { id, expiresAt } },
        });
        // A rejected show has no receipt. The next attempt may still deliver it.
        await remember(friend, storage ?? null);
    }

    self.showFriendNotice = (push, closeFirst) => {
        if (!valid(push.friend) || typeof push.friend.roomName !== "string") return;
        const tag = push.tag;
        const kind = push.friend.kind;
        if (typeof tag !== "string") return;
        const live = kind === "friendLive" && tag.startsWith("friend-live:");
        const here = kind === "friendInRoom" && tag.startsWith("friend-here:");
        if (!live && !here) return;
        return serial(tag, () => show(push, closeFirst));
    };

    self.rememberFriendNotice = (notification) => {
        const { tag, data } = notification;
        if (!valid(data?.friend)) return;
        return serial(tag, () => remember(data.friend)).catch(() => undefined);
    };

    self.onnotificationclose = (event) => {
        const saved = self.rememberFriendNotice(event.notification);
        if (saved) event.waitUntil(saved);
    };
})();
