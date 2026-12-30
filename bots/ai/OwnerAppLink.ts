/** Same connection ids as Play's Apps/AppLink.ts. Only the owner can open the connection. */
export function ownerAppLink(connectionId: string | null | undefined, label: 'Replace key' | 'Review App'): string {
    return connectionId && /^[\w-]{1,64}$/.test(connectionId) ? `[${label}](#apps=${connectionId})` : '[Apps](#apps)';
}
