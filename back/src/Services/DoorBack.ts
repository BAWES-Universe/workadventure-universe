import type { AreaData, DoorLook } from "@workadventure/map-editor";
import { doorOf, doorStyle } from "@workadventure/map-editor";
import { DoorBackAction, type DoorBackAnswer, type DoorBackMessage } from "@workadventure/messages";
import { v4 as uuidv4 } from "uuid";
import { GameRoom, saveEditForRoom, type ElsewhereEditor } from "../Model/GameRoom";
import { doorBackArea } from "./DoorBackPlacement";

/** Whether a door's address is the room at `path`, however it is written. */
function leadsTo(url: string, path: string, roomUrl: string): boolean {
    if (url === "") return false;
    try {
        const target = new URL(url, roomUrl);
        return (
            target.origin === new URL(roomUrl).origin &&
            target.pathname.replace(/\/+$/, "") === path.replace(/\/+$/, "")
        );
    } catch {
        return false;
    }
}

function lookOf(message: DoorBackMessage): DoorLook {
    const query = message.query;
    const style = query && (doorStyle(query.style) || query.style === "own") ? query.style : "wood";
    const size = query?.size === "s" || query?.size === "l" ? query.size : "m";
    return {
        style,
        size,
        back: true,
        ...(query?.color && /^#[0-9a-f]{6}$/i.test(query.color) ? { color: query.color } : {}),
        ...(style === "own" && query?.image ? { image: query.image } : {}),
        ...(query?.label ? { label: query.label.slice(0, 60) } : {}),
    };
}

/**
 * Looks for, adds or takes away the door that leads from a room back to the one the person is in. Their rights in
 * that room were asked of the admin by the pusher; map-storage checks them again for each edit.
 */
export async function handleDoorBack(
    message: DoorBackMessage,
    openRoom: (roomUrl: string) => Promise<GameRoom | undefined>
): Promise<DoorBackAnswer> {
    const refused = { allowed: false, present: false, removable: false };
    const query = message.query;
    if (!query || !message.userCanEdit) return refused;

    const saved = await GameRoom.readSavedMap(query.roomUrl);
    if (!saved) return refused;

    const areas = saved.wam.areas;
    const doorsHere = areas.filter((area) => {
        const exit = doorOf(area);
        return exit !== undefined && leadsTo(exit.url, message.fromPath, query.roomUrl);
    });
    const added = doorsHere.filter((area) => doorOf(area)?.door.back === true);
    const state = { allowed: true, present: doorsHere.length > 0, removable: added.length > 0 };

    const editor: ElsewhereEditor = {
        tags: message.userTags,
        canEdit: message.userCanEdit,
        uuid: message.userUUID,
        name: message.userName,
    };
    const room = await openRoom(query.roomUrl);
    const save = async (edit: Parameters<typeof saveEditForRoom>[1]) => {
        if (room) await room.editFromElsewhere(edit, editor);
        else await saveEditForRoom(saved.wamUrl, edit, editor);
    };

    if (query.action === DoorBackAction.DOOR_BACK_ADD && !state.present) {
        const look = lookOf(message);
        const area: AreaData = {
            id: uuidv4(),
            name: look.label ? `Door to ${look.label}` : "Door back",
            visible: true,
            ...doorBackArea(look, areas, saved.map),
            properties: [{ id: uuidv4(), type: "exit", url: message.fromPath, areaName: "", door: look }],
        };
        await save({
            id: uuidv4(),
            editMapMessage: { message: { $case: "createAreaMessage", createAreaMessage: area } },
        });
        return { allowed: true, present: true, removable: true };
    }

    if (query.action === DoorBackAction.DOOR_BACK_REMOVE && added.length > 0) {
        for (const area of added) {
            // eslint-disable-next-line no-await-in-loop
            await save({
                id: uuidv4(),
                editMapMessage: {
                    message: { $case: "deleteAreaMessage", deleteAreaMessage: { id: area.id } },
                },
            });
        }
        return { allowed: true, present: doorsHere.length > added.length, removable: false };
    }

    return state;
}
