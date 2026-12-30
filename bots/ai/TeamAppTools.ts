import type { TeamCard } from './TeamNoteTools';

export const READ_APPS = 'read_team_apps';
export const OPEN_APPS = 'open_team_apps';

export const TEAM_APP_RULE =
    "For this team's accounts use read_team_apps. To sign in or change a team App, use open_team_apps. Only someone who runs the Brick can finish that on the Apps screen. Never ask for credentials or send sign-in links in chat. A personal App is never a team account.";

export const appTools = [
    {
        type: 'function' as const,
        function: {
            name: READ_APPS,
            description: "Check this team's signed-in accounts, post settings and missing sign-ins.",
            parameters: { type: 'object', properties: {} },
        },
    },
    {
        type: 'function' as const,
        function: {
            name: OPEN_APPS,
            description: "Open this Brick's team Apps screen for a person to sign in or change settings.",
            parameters: { type: 'object', properties: {} },
        },
    },
];

export const openAppsCard = (botId: string): TeamCard => ({ kind: 'open', botId, page: 'apps' });

interface TeamApp {
    id: string;
    key: string;
    name: string;
    account: string;
    needsSignIn: boolean;
    post: 'rightAway' | 'asksFirst' | 'off';
    canPost: boolean;
}

/** Only team account labels and policies go to the model. Never forward provider responses or sign-in URLs. */
export function appsOf(botId: string, data: unknown): TeamApp[] | null {
    const view = data as { botId?: string; apps?: TeamApp[] };
    if (view?.botId !== botId || !Array.isArray(view.apps)) return null;
    return view.apps.flatMap((item) => {
        if (!item?.id || typeof item.key !== 'string' || typeof item.name !== 'string' || typeof item.needsSignIn !== 'boolean') return [];
        const { id, key, name, needsSignIn } = item;
        const account = !needsSignIn && typeof item.account === 'string' ? item.account : '';
        const post = item.post === 'rightAway' || item.post === 'asksFirst' ? item.post : 'off' as const;
        return [{ id, key, name, account, needsSignIn, post, canPost: item.canPost === true }];
    });
}

export const appSummary = (apps: TeamApp[]) => apps.map(({ name, account, needsSignIn, post, canPost }) =>
    ({ name, account, needsSignIn, ...(canPost ? { post } : {}) }));
