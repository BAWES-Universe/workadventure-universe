/**
 * The two cards about a device's apps (ai/DeviceAppTools): which app comes off a full device, and erasing what an app saved.
 * Each is answered by a tap alone: nothing typed or spoken ends it, as neither can be undone. The card is kept in this
 * process; after a restart it does nothing and they ask again.
 */
import type { Asker } from './ToolApprovals';
import type { QuestionCards } from './QuestionCards';
import type { DeviceAppContext, DeviceAppStore } from '../ai/DeviceAppTools';
import { isArabic } from './SpokenAsk';

/** How long a card can be tapped. */
export const DEVICE_APP_CARD_MS = 24 * 60 * 60_000;

export interface DeviceAppCardDeps {
    cards: Pick<QuestionCards, 'ask'>;
    orbit: () => DeviceAppStore;
    /** A line in their chat, as the Brick. */
    say(botId: string, roomId: string, text: string): Promise<void>;
}

export type DeviceAppCard = Parameters<DeviceAppContext['ask']>[0];

export async function askDeviceAppCard(deps: DeviceAppCardDeps, where: { botId: string; roomId: string; person: Asker; userUuid: string }, card: DeviceAppCard): Promise<boolean> {
    const arabic = isArabic(card.app.name) || isArabic(card.device.name);
    const { app, device } = card;
    const question =
        card.kind === 'room'
            ? arabic
                ? `${device.name} ما فيه مكان حق ${app.name}. أي واحد أشيله؟ يبقى في حسابك، والمحفوظ على الجهاز ينمسح.`
                : `No room on ${device.name} for ${app.name}. Which one comes off? It stays in your account; what it saved on the device is erased.`
            : arabic
              ? `أمسح اللي حفظه ${app.name} على ${device.name}؟ ما يرجع.`
              : `Erase what ${app.name} saved on ${device.name}? It can't be brought back.`;
    const off = card.kind === 'room' ? card.on : [];
    // A card for a full device lists every app on it; closing the card leaves them all
    const choices =
        card.kind === 'room'
            ? off.map((one, at) => ({ id: `c${at + 1}`, label: one.name }))
            : [
                  { id: 'c1', label: arabic ? 'امسحه' : 'Erase it' },
                  { id: 'c2', label: arabic ? 'لا' : 'No' },
              ];
    const who = { botId: where.botId, userUuid: where.userUuid, appId: app.id, deviceId: device.deviceId };
    const act = async (choice: string): Promise<void> => {
        if (card.kind === 'clear' && choice !== 'c1') return;
        let line: string;
        try {
            if (card.kind === 'clear') {
                const done = await deps.orbit().deviceAppCall('clear', who);
                line = done ? (arabic ? `انمسح المحفوظ في ${app.name}.` : `Erased what ${app.name} saved.`) : notDone(arabic);
            } else {
                const leaving = off[Number(choice.slice(1)) - 1];
                if (!leaving) return;
                const done = await deps.orbit().deviceAppCall<{ reason?: string }>('place', { ...who, on: true, take: leaving.id });
                line = done && !done.reason ? (arabic ? `${app.name} صار على ${device.name}.` : `${app.name} is on ${device.name} now.`) : notDone(arabic);
            }
        } catch {
            line = notDone(arabic);
        }
        await deps.say(where.botId, where.roomId, line);
    };
    const asked = await deps.cards.ask({
        botId: where.botId,
        roomId: where.roomId,
        person: where.person,
        asked: { question, choices, multiple: false },
        keep: {
            life: DEVICE_APP_CARD_MS,
            picked: (choice) => void act(choice).catch(() => console.warn('[DeviceApps] Could not say what a tap did')),
            closed: () => undefined,
        },
    });
    return asked.kind === 'waiting';
}

const notDone = (arabic: boolean) => (arabic ? 'ما صار شي. جرّب مرة ثانية.' : "That didn't work, so nothing changed. Try again.");
