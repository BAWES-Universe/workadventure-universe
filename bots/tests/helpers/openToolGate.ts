import type { AIService } from '../../ai/AIService';

/** A direct connection approved by Orbit, with a receiver for its receipt. */
export function allowOwnApps(service: AIService): void {
    service['appUse'] ??= async () => ({ allowed: true, ownUse: true });
    service['appSettle'] ??= async () => true;
}

/** A tool gate that lets every call run and offers every tool, for tests of something other than the gate (#1656). */
export function openToolGate<T extends AIService>(service: T): T {
    service['toolGate'] = {
        decide: async () => ({ kind: 'run' }),
        offers: async () => true,
    } as never;
    allowOwnApps(service);
    return service;
}
