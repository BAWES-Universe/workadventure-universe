/**
 * A tool's input schema as the model APIs take it.
 *
 * Claude and OpenAI refuse a function schema with `oneOf`, `anyOf` or `allOf` at its top level, and they refuse the whole
 * request (400), so one such tool silences every reply of the Brick that has it. Tool schemas come from Orbit and from tool
 * servers we do not write, so each one is flattened on the way out: the arguments the branches name stay, what `allOf`
 * requires stays required, and an "at least one of these" rule is said in the description instead. Nothing is enforced here:
 * whoever runs the tool still checks its arguments. Only the top level is changed; a schema without these is left as it is.
 */

type Schema = Record<string, unknown>;

const COMBINATORS = ['allOf', 'anyOf', 'oneOf'] as const;
/** A schema that points back to itself is not followed for ever. */
const MAX_DEPTH = 6;

const isObject = (value: unknown): value is Schema => typeof value === 'object' && value !== null && !Array.isArray(value);
const stringsOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string') : []);

export function hasTopLevelCombinator(schema: unknown): boolean {
    return isObject(schema) && COMBINATORS.some((key) => key in schema);
}

/** A branch that only points at a definition of the same schema ("#/$defs/Name") is read as that definition. */
function resolve(branch: unknown, root: Schema): Schema | undefined {
    if (!isObject(branch)) return undefined;
    const path = typeof branch.$ref === 'string' ? /^#\/(\$defs|definitions)\/([^/]+)$/.exec(branch.$ref) : null;
    if (!path) return branch;
    const definitions = root[path[1]];
    const target = isObject(definitions) ? definitions[path[2]] : undefined;
    return isObject(target) ? target : branch;
}

/** What a branch asks for, in words: its required arguments and any choice inside it. Empty when it asks for nothing. */
function ruleOf(node: Schema, root: Schema, depth: number): string {
    if (depth > MAX_DEPTH) return '';
    const parts: string[] = [];
    const required = stringsOf(node.required);
    if (required.length > 0) parts.push(required.join(' with '));
    for (const key of COMBINATORS) {
        const branches = branchesOf(node, key, root);
        const rules = branches.map((one) => ruleOf(one, root, depth + 1));
        if (key === 'allOf') parts.push(...rules.filter(Boolean));
        else if (branches.length === 1 && rules[0]) parts.push(rules[0]);
        else {
            const choice = choiceOf(key, rules);
            if (choice) parts.push(`(${choice})`);
        }
    }
    return parts.join(' and ');
}

/** "at least one of: a; b" for alternatives that each ask for something; nothing when one of them asks for nothing. */
function choiceOf(key: 'anyOf' | 'oneOf', rules: string[]): string {
    if (rules.length < 2 || rules.some((rule) => !rule)) return '';
    return `${key === 'oneOf' ? 'exactly' : 'at least'} one of: ${rules.join('; ')}`;
}

function branchesOf(node: Schema, key: (typeof COMBINATORS)[number], root: Schema): Schema[] {
    const list = node[key];
    if (!Array.isArray(list)) return [];
    return list.map((one) => resolve(one, root)).filter((one): one is Schema => !!one);
}

export function flattenToolSchema(schema: Schema): { schema: Schema; notes: string[] } {
    if (!hasTopLevelCombinator(schema)) return { schema, notes: [] };

    const flat: Schema = { ...schema };
    for (const key of COMBINATORS) delete flat[key];

    const own = isObject(schema.properties) ? schema.properties : {};
    const fromBranches = new Map<string, unknown[]>();
    const required = new Set(stringsOf(schema.required));
    const notes: string[] = [];

    // `always` is true where the branch holds for every call (inside allOf only), so what it requires is required
    const walk = (node: Schema, always: boolean, depth: number): void => {
        if (depth > MAX_DEPTH) return;
        if (isObject(node.properties)) {
            for (const [name, value] of Object.entries(node.properties)) {
                if (name in own) continue;
                const seen = fromBranches.get(name) ?? [];
                if (!seen.some((other) => JSON.stringify(other) === JSON.stringify(value))) seen.push(value);
                fromBranches.set(name, seen);
            }
        }
        if (always) for (const name of stringsOf(node.required)) required.add(name);
        for (const key of COMBINATORS) {
            const branches = branchesOf(node, key, schema);
            // A choice is said only where it holds for every call; one inside an alternative is part of that alternative's words
            if (always && key !== 'allOf') {
                const choice = choiceOf(key, branches.map((one) => ruleOf(one, schema, depth + 1)));
                if (choice) notes.push(`Give ${choice}.`);
            }
            for (const branch of branches) walk(branch, always && key === 'allOf', depth + 1);
        }
    };
    walk(schema, true, 0);

    const properties: Schema = { ...own };
    for (const [name, values] of fromBranches) properties[name] = values.length === 1 ? values[0] : { anyOf: values };
    flat.type = 'object';
    flat.properties = properties;
    if (required.size > 0) flat.required = [...required];
    return { schema: flat, notes };
}

/** The description with the rules the flattened schema can no longer say. */
export function withSchemaNotes(description: string, notes: string[]): string {
    return notes.length === 0 ? description : [description, ...notes].filter(Boolean).join(' ');
}

/** OpenAI-shaped tools (`{type: 'function', function}`) with flattened schemas. A tool that needs no change is the same object. */
export function flattenFunctionTools<T>(tools: T[]): T[] {
    return tools.map((tool) => {
        const definition = (tool as { function?: Schema })?.function;
        if (!definition || !hasTopLevelCombinator(definition.parameters)) return tool;
        const { schema, notes } = flattenToolSchema(definition.parameters as Schema);
        const description = typeof definition.description === 'string' ? definition.description : '';
        return { ...tool, function: { ...definition, parameters: schema, description: withSchemaNotes(description, notes) } };
    });
}
