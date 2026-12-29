import type { ArtifactOpens, OwnedArtifactPage } from "../../../pusher/services/ArtifactsService";
import { localUserStore } from "../../Connection/LocalUserStore";
import { ABSOLUTE_PUSHER_URL } from "../../Enum/ComputedConst";
import type { ChatArtifact } from "../ArtifactApi";

export type Owned = ChatArtifact & Pick<OwnedArtifactPage["artifacts"][number], "opens7d">;
export type Selection = { artifact: Owned; button: HTMLButtonElement; unavailable: () => void };
export type RangeKey = keyof ArtifactOpens["ranges"];

export function summary(artifact: Owned) {
    // The optional field only exists on /owned, and only when Orbit can supply these numbers.
    if (!artifact.yours || !["link", "chat", "public"].includes(artifact.openScope ?? "")) return;
    return artifact.opens7d;
}

export async function readOpens(id: string, signal: AbortSignal): Promise<ArtifactOpens | undefined> {
    const response = await fetch(`${ABSOLUTE_PUSHER_URL}artifacts/${encodeURIComponent(id)}/opens`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: localUserStore.getAuthToken() ?? "" },
        body: "{}",
        cache: "no-store",
        signal,
    });
    if (response.status === 404) return;
    if (!response.ok) throw new Error("opens_unavailable");
    return (await response.json()) as ArtifactOpens;
}
