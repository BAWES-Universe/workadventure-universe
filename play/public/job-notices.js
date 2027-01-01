// Loaded synchronously by the classic worker. A job has a tap target in chat, but its own tag, sound and order.
(() => {
    const pending = new Map();
    const prefix = "universe-job-order-";
    // Orbit's maximum push TTL is one day. Keep today's and yesterday's order markers across worker restarts.
    // https://github.com/BAWES-Universe/workadventure-universe-admin/blob/6467cd15/lib/push.ts
    const dayMs = 24 * 60 * 60 * 1000;

    async function orderFor(tag) {
        const day = Math.floor(Date.now() / dayMs);
        const key = new URL("job-order/" + encodeURIComponent(tag), self.registration.scope).href;
        const names = await self.caches.keys();
        await Promise.all(
            names
                .filter((name) => name.startsWith(prefix) && Number(name.slice(prefix.length)) < day - 1)
                .map((name) => self.caches.delete(name))
        );
        const today = await self.caches.open(prefix + day);
        const previous = (await today.match(key)) ?? (await self.caches.match(key, { cacheName: prefix + (day - 1) }));
        return {
            last: await previous?.json(),
            // No text, chat, account, Brick or destination retained in the cache.
            save: (order) => today.put(key, new Response(JSON.stringify(order))),
        };
    }

    function superseded(last, next) {
        return (
            last &&
            (next.sequence <= last.sequence ||
                last.state === "done" ||
                (last.state === "needsYou" && next.state === "working"))
        );
    }

    // A visible, tapped or dismissed card is proof that display succeeded, even if the
    // worker stopped before it recorded that delivery. Never move a newer marker back.
    async function remember(order, job) {
        if (!order || !job || superseded(order.last, job)) return;
        const { sequence, state } = job;
        await order.save({ sequence, state }).catch(() => undefined);
    }

    async function replace(push, closeFirst) {
        const { tag, job } = push;
        const { sequence, state } = job;
        const [showing, order] = await Promise.all([
            self.registration.getNotifications({ tag }),
            orderFor(tag).catch(() => undefined),
        ]);
        const current = showing.find((item) => valid(tag, item.data?.job));
        // The visible card also guards against a previous storage write failing or a worker being replaced.
        await remember(order, current?.data.job);
        const stale = superseded(order?.last, job) || superseded(current?.data.job, job);
        // If order cannot be checked, avoid painting intermediate work over a result. Retry storage on the next push.
        const uncertain = !order && !current && state === "working";
        let title = push.title;
        let body = push.body;
        const chatRoomId = job.chatRoomId || "#brick-chat=" + job.brickId;
        let data = { chatRoomId, tabUrl: push.url, job: { sequence, state } };
        if (stale || uncertain) {
            if (!closeFirst) return;
            // WebKit requires visible delivery. Refresh the current card silently or use a neutral line if dismissed.
            title = current?.title ?? "Universe";
            body =
                current?.body ??
                (push.title === "بريك" ? "افتح يونيفرس لترى الجديد." : "Open Universe to see what's new.");
            data = current?.data ?? { chatRoomId };
        }
        const silent = Boolean(stale || uncertain || state === "working");
        // https://bugs.webkit.org/show_bug.cgi?id=258922
        if (closeFirst) showing.forEach((item) => item.close());
        await self.registration.showNotification(title, {
            body,
            tag,
            data,
            silent,
            renotify: !silent,
            icon: "/static/images/logo-WA-min.png",
            badge: "/static/images/logo-WA-min.png",
        });
        if (!stale && !uncertain) await order?.save({ sequence, state }).catch(() => undefined);
    }

    function valid(tag, job) {
        return (
            /^job:[\w-]+$/.test(tag) &&
            Number.isSafeInteger(job?.sequence) &&
            job.sequence > 0 &&
            ["working", "needsYou", "done"].includes(job.state)
        );
    }

    function serial(tag, run) {
        // Hold the lock through showNotification AND the write, including when workers overlap on an update.
        if (self.navigator?.locks) return self.navigator.locks.request(tag, run);
        const next = (pending.get(tag) ?? Promise.resolve()).then(run, run);
        pending.set(tag, next);
        return next.finally(() => {
            if (pending.get(tag) === next) pending.delete(tag);
        });
    }

    self.showJobNotice = (push, closeFirst) => {
        if (valid(push.tag, push.job)) return serial(push.tag, () => replace(push, closeFirst));
    };

    self.rememberJobNotice = (notification) => {
        const { tag, data } = notification;
        if (!valid(tag, data?.job)) return;
        return serial(tag, async () => remember(await orderFor(tag), data.job)).catch(() => undefined);
    };

    self.addEventListener("notificationclose", (event) => {
        const saved = self.rememberJobNotice(event.notification);
        if (saved) event.waitUntil(saved);
    });
})();
