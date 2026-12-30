import { localUserStore } from "../../Connection/LocalUserStore";
import { getDetail, measureDiscovery, type DiscoverCard } from "./api";

export function signIn() {
    void import("../../Connection/ConnectionManager").then(({ connectionManager }) => connectionManager.goToSignIn());
}

// Recheck a public listing at the tap. Never open a replacement version using the old card's title.
// An unlisted private save goes directly to the existing opener, which checks access itself.
export async function openCard(card: DiscoverCard) {
    const item = card.listingId ? (await getDetail(card.listingId)).item : card;
    if (item.kind !== card.kind || item.subjectId !== card.subjectId || item.version !== card.version)
        throw Object.assign(new Error("Unavailable"), { status: 404 });
    if (item.kind === "brick_template") {
        const { openTemplateSheet } = await import("../../Chat/Bricks/Templates/OpenTemplates");
        // Orbit reads a template only for someone signed in: a guest sees what the public card says
        openTemplateSheet(item.subjectId, {
            version: item.version,
            guest: localUserStore.isLogged()
                ? undefined
                : { name: item.title, maker: item.makerName ?? "", anonymous: item.makerHandle === null, signIn },
        });
    } else {
        const { openArtifactFromCard } = await import("../openArtifact");
        openArtifactFromCard(
            {
                id: item.subjectId,
                title: item.title,
                kind: item.artifactKind ?? undefined,
                version: item.version,
                maker: item.brickName ?? undefined,
            },
            undefined
        );
    }
    measureDiscovery("open", item);
}
