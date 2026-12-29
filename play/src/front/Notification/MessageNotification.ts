import { get } from "svelte/store";
import * as Sentry from "@sentry/svelte";
import LL from "../../i18n/i18n-svelte";
import { unwrapLinks } from "../Chat/LinkPreview/ChatLinks";
import { SERVICE_WORKER_URL } from "../Network/ServiceWorker";
import type { NotificationWA } from "./Notification";
import { defaultOptions } from "./Notification";
export class MessageNotification implements NotificationWA {
    constructor(
        private userName: string,
        private message: string,
        private chatRoomId: string,
        private chatRoomName: string,
        /** Set on a message that mentions this person: said in the notification instead of "{name} sent a message". */
        private mentionAlert?: string,
        private options = defaultOptions
    ) {}

    public async sendNotification() {
        try {
            const registration = await navigator.serviceWorker.register(SERVICE_WORKER_URL);

            const numberOfChar = 60;
            // A notification shows the words as they are: a link sent as <link> goes without its brackets
            const message = unwrapLinks(this.message);
            const messageToDisplay = message.length > numberOfChar ? message.slice(0, numberOfChar) + "..." : message;
            const body = `${
                this.mentionAlert ?? get(LL).notification.message({ name: this.userName })
            }: ${messageToDisplay}`;

            const data = {
                chatRoomId: this.chatRoomId,
                tabUrl: window.location.href,
            };

            const options: NotificationOptions = {
                ...this.options,
                body,
                data,
                // The tag the service worker gives a pushed notification of this chat, so one replaces the other.
                tag: `chat:${this.chatRoomId}`,
                // Universe is open, and it has just played its own chat sound: the system's sound would be a second
                // one (#1493).
                silent: true,
            };
            await registration.showNotification(this.chatRoomName, options);
        } catch (error) {
            console.error("Error while sending message notification", error);
            Sentry.captureException(error);
        }
    }
}
