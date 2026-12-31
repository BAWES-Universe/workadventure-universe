import { it, expect } from 'vitest';
import { deliveredHelp } from '../server/BrickTeachingVisitor';

const input = {
    request: true,
    botId: 'scout',
    roomId: 'dm-1',
    ownerUuid: 'other',
    person: { uuid: 'visitor', isGuest: false, matrixUserId: 'visitor-chat' },
    receipt: 'delivered',
    card: { id: 'picture', version: 1, title: 'PRIVATE' },
};
it('sends only references for a signed-in visitor’s confirmed answer', () => {
    expect(deliveredHelp(input)).toEqual({ botId: 'scout', roomId: 'dm-1', chatId: 'visitor-chat', artifactId: 'picture', version: 1 });
});
it('does not offer thanks to self, a guest, a system or a missing delivery', () => {
    for (const stopped of [
        { ownerUuid: 'visitor' },
        { person: { ...input.person, isGuest: true } },
        { request: false },
        { receipt: undefined },
        { receipt: '' },
        { roomId: '' },
    ])
        expect(deliveredHelp({ ...input, ...stopped })).toBeUndefined();
});
