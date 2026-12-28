import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { select } from '@inquirer/prompts';
import { afterAll, beforeEach, expect, rstest, test } from '@rstest/core';
import { Folder } from './file-system';
import { type RefactorMenuContext, refactorMenu } from './refactor-menu';
import * as useCases from './use-cases';

rstest.mock('@inquirer/prompts', () => ({ select: rstest.fn() }));
rstest.mock('./use-cases', () => ({
    addE2eTestUseCase: rstest.fn(),
    addFixtureToTestUseCase: rstest.fn(),
    addTestFixtureUseCase: rstest.fn(),
    addTestsUseCase: rstest.fn(),
    deleteBackendUnitUseCase: rstest.fn(),
    deleteReactModuleUseCase: rstest.fn(),
    moveBackendUnitUseCase: rstest.fn(),
    moveReactModuleUseCase: rstest.fn(),
    wireDependency: rstest.fn(),
    testCoverageUseCase: rstest.fn(),
    coverageUnavailable: () => undefined,
    noFixturesMessage: 'no fixtures',
    noPlaywrightMessage: 'no playwright',
    noTestingLibraryMessage: 'no library'
}));

const project = fs.mkdtempSync(path.join(os.tmpdir(), 'df-refactor-menu-'));
fs.writeFileSync(path.join(project, 'package.json'), '{}');
afterAll(() => fs.rmSync(project, { recursive: true, force: true }));

const sales = new Folder(path.join(project, 'sales'));
const sharedKernel = new Folder(path.join(project, 'shared-kernel'));
const react = new Folder(path.join(project, 'react'));
const checkBackend = rstest.fn();
const context: RefactorMenuContext = {
    backendOwners: [
        { name: 'Bounded Context: sales', folder: sales },
        { name: 'Shared Kernel', folder: sharedKernel }
    ],
    frontend: { framework: 'react', folder: react },
    withWire: true,
    testingLibrary: 'vitest',
    checkBackend
};

type Choice = { name: string; value: unknown; disabled?: string | false };
/** Answers by the names of the items; returns the menus shown. */
const run = async (answers: string[], overrides = {}) => {
    const menus: Record<string, string[]> = {};
    rstest.mocked(select).mockImplementation((async ({
        message,
        choices
    }: {
        message: string;
        choices: (string | Choice)[];
    }) => {
        const items = choices.map((choice) =>
            typeof choice === 'string'
                ? { name: choice, value: choice, disabled: false }
                : choice
        );
        menus[message] = items.map(({ name, disabled }) =>
            disabled ? `${name} ${disabled}` : name
        );
        const answer = answers.shift();
        const item = items.find(({ name }) => name === answer);
        if (!item) throw new Error(`No ${answer} in ${message}`);
        return item.value;
    }) as any);
    await refactorMenu({ ...context, ...overrides });
    expect(answers).toEqual([]);
    return menus;
};

beforeEach(() => {
    rstest.spyOn(process, 'cwd').mockReturnValue(project);
    for (const mock of [...Object.values(useCases), checkBackend])
        if (rstest.isMockFunction(mock)) mock.mockClear();
    fs.rmSync(path.join(project, 'specs'), { recursive: true, force: true });
});

const title = '@domain-first/project-structure';

test('what to do comes first, then where', async () => {
    const menus = await run(['Move or rename', 'Bounded Context: sales']);
    expect(menus).toEqual({
        [title]: ['Move or rename', 'Delete', 'Wire dependency', 'Tests'],
        'Where:': ['Bounded Context: sales', 'Shared Kernel', 'React']
    });
    expect(useCases.moveBackendUnitUseCase).toHaveBeenCalledWith(sales);
    expect(checkBackend).toHaveBeenCalled();

    await run(['Delete', 'Shared Kernel']);
    expect(useCases.deleteBackendUnitUseCase).toHaveBeenCalledWith(
        sharedKernel
    );
});

test('frontend modules are asked for by kind and need no backend check', async () => {
    const menus = await run(['Delete', 'React', 'Shared hook']);
    expect(menus['What:']).toEqual([
        'Page',
        'Widget',
        'UI-kit component',
        'Shared hook'
    ]);
    expect(useCases.deleteReactModuleUseCase).toHaveBeenCalledWith(
        react,
        'hook',
        'react'
    );
    expect(checkBackend).not.toHaveBeenCalled();
});

test('dependencies and tests are not offered for the frontend', async () => {
    const wire = await run(['Wire dependency', 'Shared Kernel']);
    expect(wire['Where:']).toEqual(['Bounded Context: sales', 'Shared Kernel']);
    expect(useCases.wireDependency).toHaveBeenCalledWith(sharedKernel);

    const tests = await run(['Tests', 'New test', 'Bounded Context: sales']);
    expect(tests['Where:']).toEqual([
        'Bounded Context: sales',
        'Shared Kernel'
    ]);
    expect(useCases.addTestsUseCase).toHaveBeenCalledWith(sales);
});

test('a fixture asks for no place; without one there is nothing to add', async () => {
    const menus = await run(['Tests', 'New fixture']);
    expect(menus['Tests:']).toEqual([
        'New test',
        'New e2e test (no playwright)',
        'New fixture',
        'Add fixture to test (no fixtures)',
        'Test coverage'
    ]);
    expect(useCases.addTestFixtureUseCase).toHaveBeenCalled();
    expect(checkBackend).toHaveBeenCalled();

    fs.mkdirSync(path.join(project, 'specs/fixtures'), { recursive: true });
    fs.writeFileSync(
        path.join(project, 'specs/fixtures/user.ts'),
        'export const createUser = async () => ({})'
    );
    await run(['Tests', 'Add fixture to test', 'Bounded Context: sales']);
    expect(useCases.addFixtureToTestUseCase).toHaveBeenCalledWith(sales);
});

test('without a testing library only fixtures can be added', async () => {
    const menus = await run(['Tests', 'New fixture'], {
        testingLibrary: undefined
    });
    expect(menus['Tests:']).toEqual([
        'New test (no library)',
        'New e2e test (no playwright)',
        'New fixture',
        'Add fixture to test (no library)',
        'Test coverage'
    ]);
});

test('an e2e test needs only Playwright', async () => {
    const config = path.join(project, 'playwright.config.ts');
    fs.writeFileSync(config, '');
    const menus = await run(['Tests', 'New e2e test'], { backendOwners: [] });
    fs.rmSync(config);
    expect(menus['Tests:']).toEqual(['New e2e test']);
    expect(useCases.addE2eTestUseCase).toHaveBeenCalled();
    expect(checkBackend).not.toHaveBeenCalled();
});

test('a single place is not asked for', async () => {
    const menus = await run(['Move or rename', 'Page'], { backendOwners: [] });
    expect(menus).toEqual({
        [title]: ['Move or rename', 'Delete', 'Tests'],
        'What:': ['Page', 'Widget', 'UI-kit component', 'Shared hook']
    });
    expect(useCases.moveReactModuleUseCase).toHaveBeenCalledWith(
        react,
        'page',
        'react'
    );
});
