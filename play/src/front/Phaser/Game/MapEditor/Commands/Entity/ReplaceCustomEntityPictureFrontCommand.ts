import { Command } from "@workadventure/map-editor";
import type { ReplaceCustomEntityPictureMessage } from "@workadventure/messages";
import type { RoomConnection } from "../../../../../Connection/RoomConnection";
import type { FrontCommand } from "../FrontCommand";
import type { EntitiesManager } from "../../../GameMap/EntitiesManager";
import type { EntitiesCollectionsManager } from "../../EntitiesCollectionsManager";

/**
 * An upload's picture was replaced: the object and every placed copy show the new one. Run when map-storage answers,
 * never before: only then is the new picture there to be fetched.
 */
export class ReplaceCustomEntityPictureFrontCommand extends Command implements FrontCommand {
    constructor(
        private readonly message: ReplaceCustomEntityPictureMessage,
        private readonly customEntityCollectionUrl: string,
        private readonly entitiesManager: EntitiesManager,
        private readonly entitiesCollectionManager: EntitiesCollectionsManager,
        commandId?: string
    ) {
        super(commandId);
    }

    execute(): Promise<void> {
        const url = new URL(this.message.imagePath, this.customEntityCollectionUrl).toString();
        this.entitiesCollectionManager.replacePicture(this.message.id, url);
        this.entitiesManager.replacePicture(this.message.id, url);
        return Promise.resolve();
    }

    emitEvent(roomConnection: RoomConnection): void {
        roomConnection.emitMapEditorReplaceCustomEntityPicture(this.commandId, this.message);
    }

    getUndoCommand(): Command & FrontCommand {
        throw new Error("Not supported.");
    }
}
