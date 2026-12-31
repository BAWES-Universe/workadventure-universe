// SocketData is created once per connection. An account's other tabs have different objects.
const grants = new WeakMap<object, string>();

export function ownsPrivateSpace(data: object, spaceName: string): boolean {
    return grants.get(data) === spaceName;
}

export function grantPrivateSpace(data: object, spaceName: string): void {
    grants.set(data, spaceName);
}

export function revokePrivateSpace(data: object, spaceName: string): void {
    if (ownsPrivateSpace(data, spaceName)) grants.delete(data);
}
