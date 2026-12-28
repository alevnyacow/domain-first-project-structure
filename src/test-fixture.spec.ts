import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    afterAll,
    afterEach,
    beforeEach,
    expect,
    rstest,
    test
} from '@rstest/core';
import { executeAgentRequest } from './agent-cli';
import { ConfigFile } from './config-file';
import { discardPendingChanges, writePendingChanges } from './file-system';
import { addTestFixtureUseCase } from './use-cases';

rstest.mock('@inquirer/prompts', () => ({
    confirm: rstest.fn(),
    input: rstest.fn(),
    select: rstest.fn(),
    search: rstest.fn(),
    checkbox: rstest.fn(),
    Separator: class {
        constructor(readonly separator: string) {}
    }
}));

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-test-fixture-'));
let project: string;
let sequence = 0;
const read = (file: string) =>
    fs.readFileSync(path.join(project, file), 'utf8');
const exists = (file: string) => fs.existsSync(path.join(project, file));
const configure = (domainFirstPackages: '@domain-first/wire'[]) => {
    ConfigFile.write({
        project: { rootFolder: 'src' },
        backend: { domainFirstPackages, testingLibrary: 'vitest' }
    });
    writePendingChanges();
};
const scaffold = (request: Record<string, unknown>) =>
    executeAgentRequest('df-scaffold', request);
const refactor = (request: Record<string, unknown>) =>
    executeAgentRequest('df-refactor', request);
const fixture = (name: string, modules?: string[]) =>
    refactor({
        operation: 'add-test-fixture',
        name,
        ...(modules ? { modules } : {})
    });
const query = (context: string, name: string) =>
    scaffold({
        operation: 'query',
        context,
        name,
        implementation: { type: 'prisma' }
    });
const file = 'specs/fixtures/user-with-reminders.ts';

beforeEach(async () => {
    project = path.join(root, String(sequence++));
    for (const context of ['identity', 'planning'])
        fs.mkdirSync(path.join(project, 'src/bounded-contexts', context), {
            recursive: true
        });
    fs.writeFileSync(path.join(project, 'package.json'), '{}');
    rstest.spyOn(process, 'cwd').mockReturnValue(project);
    configure(['@domain-first/wire']);
    await scaffold({
        operation: 'aggregate',
        context: 'identity',
        name: 'user',
        withRepository: true,
        implementation: { type: 'prisma' }
    });
    await query('planning', 'reminders');
});
afterEach(() => {
    discardPendingChanges();
    rstest.restoreAllMocks();
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

test('a fixture wires modules of several contexts', async () => {
    const { files } = await fixture('user-with-reminders', [
        'identity:UserRepository',
        'planning:RemindersQuery'
    ]);
    expect(files.created).toEqual([file]);
    expect(
        read(file)
    ).toBe(`import { wireUserRepository } from '../../src/bounded-contexts/identity/wiring/repositories/wire-user-repository'
import { wireRemindersQuery } from '../../src/bounded-contexts/planning/wiring/queries/wire-reminders-query'

/** Creates new data on every call, with unique ids: tests share one database. */
export const createUserWithReminders = async () => {
    const userRepository = wireUserRepository()
    const remindersQuery = wireRemindersQuery()

    // Create the data here and return what specs need, e.g. its ids
    return {}
}
`);
    for (const [, specifier] of read(file).matchAll(/from '(\.[^']+)'/g))
        expect(exists(path.join('specs/fixtures', `${specifier}.ts`))).toBe(
            true
        );
    // Never replaced: it holds data written by hand
    await expect(fixture('user-with-reminders')).rejects.toThrow(
        'already exists'
    );
});

test('modules of the same name are told apart by their context', async () => {
    await query('identity', 'reminders');
    await fixture('user-with-reminders', [
        'identity:RemindersQuery',
        'planning:RemindersQuery'
    ]);
    const source = read(file);
    expect(source).toContain(
        'import { wireRemindersQuery as wireIdentityRemindersQuery }'
    );
    expect(source).toContain(
        'const planningRemindersQuery = wirePlanningRemindersQuery()'
    );
});

test('only repositories, commands and queries are offered', async () => {
    await scaffold({
        operation: 'use-case',
        context: 'planning',
        name: 'remind'
    });
    await expect(
        fixture('user', ['planning:RemindUseCase'])
    ).rejects.toMatchObject({
        code: 'INVALID_CHOICE',
        details: {
            choices: ['identity:UserRepository', 'planning:RemindersQuery']
        }
    });
    const { checkbox, input } = await import('@inquirer/prompts');
    rstest.mocked(input).mockResolvedValueOnce('user');
    let listed: string[] = [];
    rstest.mocked(checkbox).mockImplementationOnce((async ({
        choices
    }: any) => {
        listed = choices.map((x: any) => x.separator ?? x.name);
        return [];
    }) as any);
    await addTestFixtureUseCase();
    expect(listed).toEqual([
        '── identity',
        'UserRepository',
        '── planning',
        'RemindersQuery'
    ]);
});

test('without modules or wiring a fixture is an empty function', async () => {
    const empty = `/** Creates new data on every call, with unique ids: tests share one database. */
export const createUser = async () => {
    // Create the data here and return what specs need, e.g. its ids
    return {}
}
`;
    await fixture('user');
    expect(read('specs/fixtures/user.ts')).toBe(empty);
    fs.rmSync(path.join(project, 'specs'), { recursive: true });
    configure([]);
    await fixture('user');
    expect(read('specs/fixtures/user.ts')).toBe(empty);
});

test('create at the start of the name is not doubled', async () => {
    const { files } = await fixture('create-user');
    expect(files.created).toEqual(['specs/fixtures/user.ts']);
    expect(read('specs/fixtures/user.ts')).toContain(
        'export const createUser = async'
    );
    await expect(fixture('user')).rejects.toThrow('already exists');
    await expect(fixture('create-user')).rejects.toThrow(
        'specs/fixtures/user.ts already exists'
    );
    await fixture('creator');
    expect(read('specs/fixtures/creator.ts')).toContain('const createCreator');
});

test('a fixture follows renamed modules and keeps used ones from deletion', async () => {
    await fixture('user-with-reminders', [
        'identity:UserRepository',
        'planning:RemindersQuery'
    ]);
    await refactor({
        operation: 'move',
        context: 'planning',
        module: 'query:reminders',
        name: 'alarms',
        targetContext: 'identity'
    });
    expect(read(file)).toContain(
        "import { wireAlarmsQuery } from '../../src/bounded-contexts/identity/wiring/queries/wire-alarms-query'"
    );
    expect(read(file)).toContain('= wireAlarmsQuery()');
    await expect(
        refactor({
            operation: 'delete',
            context: 'identity',
            module: 'query:alarms'
        })
    ).rejects.toMatchObject({ code: 'DELETE_NOT_ALLOWED' });
});
