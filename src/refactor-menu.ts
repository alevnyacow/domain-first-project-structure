import { select } from '@inquirer/prompts';
import type { Folder } from './file-system';
import { frontendOperations, frontendRefactorMenu } from './frontend-modules';
import { frameworkTitles } from './page-router';
import type { FrontendFramework } from './react-module-move';
import { findFixtures } from './test-fixtures';
import {
    addFixtureToTestUseCase,
    addTestFixtureUseCase,
    addTestsUseCase,
    deleteBackendUnitUseCase,
    moveBackendUnitUseCase,
    noFixturesMessage,
    noTestingLibraryMessage,
    wireDependency
} from './use-cases';

type BackendOwner = { name: string; folder: Folder };

export type RefactorMenuContext = {
    /** Bounded contexts and the Shared Kernel; empty without the backend. */
    backendOwners: BackendOwner[];
    frontend?: { framework: FrontendFramework; folder: Folder };
    withWire: boolean;
    testingLibrary?: string;
    /** Stops when the modules are in the layout of an earlier version. */
    checkBackend: () => void;
};

/** Asks where, unless there is a single place. */
const selectPlace = async <T extends { name: string }>(places: T[]) => {
    if (places.length === 1) return places[0];
    const name = await select({
        message: 'Where:',
        choices: places.map((place) => place.name)
    });
    return places.find((place) => place.name === name)!;
};

/** What to do comes first; where is asked only by what needs it. */
export const refactorMenu = async ({
    backendOwners,
    frontend,
    withWire,
    testingLibrary,
    checkBackend
}: RefactorMenuContext) => {
    const hasBackend = backendOwners.length > 0;

    const inBackend = async (action: (folder: Folder) => Promise<unknown>) => {
        checkBackend();
        await action((await selectPlace(backendOwners)).folder);
    };

    /** Modules of the backend and of the frontend have both operations. */
    const anywhere = async (
        frontendAction: 'move' | 'delete',
        backendAction: (folder: Folder) => Promise<unknown>
    ) => {
        const place = await selectPlace<
            BackendOwner & { framework?: FrontendFramework }
        >([
            ...backendOwners,
            ...(frontend
                ? [
                      {
                          name: frameworkTitles[frontend.framework].title,
                          ...frontend
                      }
                  ]
                : [])
        ]);
        if (!place.framework) {
            checkBackend();
            await backendAction(place.folder);
            return;
        }
        const operation = await select({
            message: 'What:',
            choices: frontendRefactorMenu(place.framework, frontendAction).map(
                ([name, value]) => ({ name, value })
            )
        });
        await frontendOperations(place.folder, place.framework)[operation]();
    };

    const tests = async () => {
        const noLibrary = !testingLibrary && `(${noTestingLibraryMessage})`;
        const action = await select({
            message: 'Tests:',
            choices: [
                {
                    name: 'New test',
                    value: () => inBackend(addTestsUseCase),
                    disabled: noLibrary
                },
                {
                    name: 'New fixture',
                    value: async () => {
                        checkBackend();
                        await addTestFixtureUseCase();
                    }
                },
                {
                    name: 'Add fixture to test',
                    value: () => inBackend(addFixtureToTestUseCase),
                    disabled:
                        noLibrary ||
                        (!findFixtures().length && `(${noFixturesMessage})`)
                }
            ]
        });
        await action();
    };

    const action = await select({
        message: '@domain-first/project-structure',
        choices: [
            {
                name: 'Move or rename',
                value: () => anywhere('move', moveBackendUnitUseCase)
            },
            {
                name: 'Delete',
                value: () => anywhere('delete', deleteBackendUnitUseCase)
            },
            ...(hasBackend && withWire
                ? [
                      {
                          name: 'Wire dependency',
                          value: () => inBackend(wireDependency)
                      }
                  ]
                : []),
            ...(hasBackend ? [{ name: 'Tests', value: tests }] : [])
        ]
    });
    await action();
};
