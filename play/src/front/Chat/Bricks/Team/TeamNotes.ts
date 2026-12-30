import { z } from "zod";
import { botApiService } from "../../../external-modules/bots/services/BotApiService";
import { teamAccess, teamView } from "./TeamView";

const note = z.object({
    id: z.string().min(1),
    text: z.string().min(1).max(4000),
    by: z.string(),
    at: z.string(),
    savedBy: z.string().nullable(),
    savedAt: z.string().nullable(),
});
const notes = teamAccess.extend({
    runners: z.array(z.string()),
    notes: z.array(note),
    suggestions: z.array(note),
});

export type NoteAction =
    | { action: "suggest" | "save"; text: string; confirmed: true }
    | { action: "accept" | "decline"; id: string; text: string };

export function teamNotes(id: string) {
    return teamView<z.infer<typeof notes>, NoteAction>(
        id,
        (action) => botApiService.teamNotes(id, action),
        (answer) => notes.parse(answer)
    );
}
