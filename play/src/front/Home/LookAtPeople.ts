interface Spot {
    x: number;
    y: number;
}

/** People this close to one another, in px of the map, stand together. */
const TOGETHER_PX = 320;

/** The middle of where most people stand together, or undefined where there is nobody. */
export function whereMostStand(people: Spot[]): Spot | undefined {
    let most: Spot[] = [];
    for (const person of people) {
        const around = people.filter(({ x, y }) => Math.hypot(x - person.x, y - person.y) <= TOGETHER_PX);
        if (around.length > most.length) most = around;
    }
    if (most.length === 0) return undefined;
    return {
        x: most.reduce((sum, { x }) => sum + x, 0) / most.length,
        y: most.reduce((sum, { y }) => sum + y, 0) / most.length,
    };
}
