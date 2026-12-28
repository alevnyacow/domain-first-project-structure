import fs from 'node:fs';
import path from 'node:path';
import { File } from './file-system';
import { ProjectRoot } from './project-root';
import {
    addImport,
    codeOnly,
    namedImportFiles,
    relativeImport
} from './wiring';

export const fixturesFolder = 'specs/fixtures';

/** An exported `createUser` of a file in `specs/fixtures`. */
export type Fixture = {
    /** `createUser`. */
    name: string;
    file: string;
    /** Has parameters, which the CLI can't fill in. */
    takesParameters: boolean;
};

export const findFixtures = (): Fixture[] => {
    const folder = path.join(new ProjectRoot().path, fixturesFolder);
    if (!fs.existsSync(folder)) return [];
    return fs
        .readdirSync(folder, { recursive: true, encoding: 'utf8' })
        .filter((file) => /(?<!\.spec|\.test|\.d)\.ts$/.test(file))
        .sort()
        .flatMap((file) => {
            const fixtureFile = path.join(folder, file);
            const code = codeOnly(new File(fixtureFile).data);
            return [
                ...code.matchAll(
                    /^export\s+(?:const|(?:async\s+)?function)\s+(create[A-Z]\w*)\s*(?:=\s*(?:async\s*)?)?(\(\s*[^)\s])?/gm
                )
            ].map(([, name, parameters]) => ({
                name,
                file: fixtureFile,
                takesParameters: Boolean(parameters)
            }));
        });
};

/** Fixtures the spec doesn't import yet. */
export const fixturesToAdd = (
    specFile: string,
    resolve: Parameters<typeof namedImportFiles>[2]
) => {
    const source = new File(specFile).data;
    const imported = new Set(
        namedImportFiles(source, specFile, resolve).values()
    );
    return findFixtures().filter(
        ({ name, file }) =>
            !(
                imported.has(file) &&
                new RegExp(`\\b${name}\\b`).test(codeOnly(source))
            )
    );
};

const uses = (source: string, name: string) =>
    new RegExp(`(?<![\\w$])${name}(?![\\w$])`).test(codeOnly(source));

/** The first of the names that is free in the source, else a numbered one. */
const freeName = (
    source: string,
    names: string[],
    reserved: ReadonlySet<string>
) => {
    const isFree = (name: string) => !reserved.has(name) && !uses(source, name);
    const free = names.find(isFree);
    if (free) return free;
    let number = 2;
    while (!isFree(`${names.at(-1)}${number}`)) number++;
    return `${names.at(-1)}${number}`;
};

/** `createUser` → `user`, or `createdUser` when it is taken. */
export const fixtureVariable = (
    name: string,
    reserved: ReadonlySet<string>,
    source = ''
) => {
    const subject = name.slice('create'.length);
    return freeName(
        source,
        [subject[0].toLowerCase() + subject.slice(1), `created${subject}`],
        reserved
    );
};

/** Without an import from the library, its functions are global. */
const importBeforeEach = (source: string, testingLibrary: string) => {
    const library = testingLibrary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(
        `^import\\s*\\{([^}]*)\\}\\s*from\\s*(['"])${library}\\2`,
        'm'
    );
    const match = pattern.exec(source);
    if (!match || /\bbeforeEach\b/.test(match[1])) return source;
    const open = source.indexOf('{', match.index) + 1;
    const indent = /^\s*\n(\s*)/.exec(match[1])?.[1];
    return `${source.slice(0, open)}${
        indent === undefined ? ' beforeEach,' : `\n${indent}beforeEach,`
    }${source.slice(open)}`;
};

/**
 * The spec with a `beforeEach` of its own for the fixtures, before the
 * written ones, which can then use the data. Nothing written is changed
 * except the imports.
 */
export const withFixtures = (
    source: string,
    specFile: string,
    fixtures: Fixture[],
    testingLibrary: string,
    reserved: ReadonlySet<string>
) => {
    let result = importBeforeEach(source, testingLibrary);
    const added: { variable: string; create: string }[] = [];
    let lastImport = '';
    for (const { name, file } of fixtures) {
        const taken = `${result}\n${added.map((x) => x.variable).join('\n')}`;
        const create = freeName(taken, [name, `${name}Fixture`], reserved);
        const variable = fixtureVariable(name, reserved, taken);
        lastImport = `import { ${create === name ? name : `${name} as ${create}`} } from '${relativeImport(specFile, file)}'`;
        result = addImport(result, lastImport);
        added.push({ variable, create });
    }
    const end = result.indexOf(lastImport) + lastImport.length;
    const block = `${added
        .map(
            ({ variable, create }) =>
                `let ${variable}: Awaited<ReturnType<typeof ${create}>>`
        )
        .join('\n')}

beforeEach(async () => {
${added.map(({ variable, create }) => `    ${variable} = await ${create}()`).join('\n')}
})`;
    return `${result.slice(0, end)}\n\n${block}\n\n${result.slice(end).trimStart()}`;
};
