import { localUserStore } from "../Connection/LocalUserStore";
import { ABSOLUTE_PUSHER_URL } from "../Enum/ComputedConst";
import { createMeetApi } from "./MeetApi";

export { MEET_NOW_AVAILABLE } from "../Enum/EnvironmentVariable";

/** The host's routes, signed with this player's own sign-in token. */
export const hostMeetApi = createMeetApi(ABSOLUTE_PUSHER_URL, () => localUserStore.getAuthToken());
