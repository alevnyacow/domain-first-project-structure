#!/usr/bin/env node

import path from 'node:path';
import { select } from '@inquirer/prompts';
import { runCLI } from './agent-cli';
import { boundedContextNames } from './bounded-contexts';
import { ConfigFile, outdatedConfigMessage } from './config-file';
import { Folder } from './file-system';
import { frontendOperations, frontendRefactorMenu } from './frontend-modules';
import { assertModuleFolders } from './module-layout';
import { frameworkTitles } from './page-router';
import { ProjectRoot } from './project-root';
import type { FrontendFramework } from './react-module-move';
import { savePendingChanges } from './save-pending-changes';
import {
    addTestFixtureUseCase,
    addTestsUseCase,
    deleteBackendUnitUseCase,
    moveBackendUnitUseCase,
    noTestingLibraryMessage,
    wireDependency
} from './use-cases';

type Owner = { name: string; folder: Folder; framework?: FrontendFramework };

/** Changes existing modules: their dependencies, tests, names, places. */
const main = async () => {
    if (!ConfigFile.exists) {
        console.log(
            'No domain-first.project-structure.config.json found: run df-init first to initialize the project.'
        );
        process.exit(1);
    }

    if (ConfigFile.outdated) {
        console.log(outdatedConfigMessage);
        process.exit(1);
    }

    const { backend, frontend, project } = ConfigFile.Instance.data;
    // A project has one frontend at most.
    const framework: FrontendFramework | undefined = frontend?.svelte
        ? 'svelte'
        : frontend?.react
          ? 'react'
          : undefined;
    if (!backend && !framework) {
        console.log(
            'Neither backend nor frontend is configured: run df-init --section backend or df-init --section frontend.'
        );
        process.exit(1);
    }

    const source = new Folder(new ProjectRoot().path).subitem([
        project.rootFolder
    ]);
    const owners: Owner[] = [
        ...(backend
            ? [
                  ...boundedContextNames(
                      path.join(source.path, 'bounded-contexts')
                  ).map((name) => ({
                      name: `Bounded Context: ${name}`,
                      folder: source.subitem([
                          'bounded-contexts',
                          ...name.split('/')
                      ])
                  })),
                  {
                      name: 'Shared Kernel',
                      folder: source.subitem(['shared-kernel'])
                  }
              ]
            : []),
        ...(framework
            ? [
                  {
                      name: frameworkTitles[framework].title,
                      folder: source.subitem(['presentation', framework]),
                      framework
                  }
              ]
            : [])
    ];

    /** Belongs to no context: specs of any of them use it. */
    const addTestFixture = 'Add test fixture';
    const ownerName = await select({
        message: '@domain-first/project-structure',
        choices: [
            ...owners.map((owner) => owner.name),
            ...(backend ? [addTestFixture] : [])
        ]
    });
    const checkModuleFolders = () => {
        try {
            assertModuleFolders(source.path);
        } catch (error) {
            console.log((error as Error).message);
            process.exit(1);
        }
    };

    if (ownerName === addTestFixture) {
        checkModuleFolders();
        await addTestFixtureUseCase();
        return;
    }

    const owner = owners.find((owner) => owner.name === ownerName)!;

    if (owner.framework) {
        const operation = await select({
            message: 'Operation:',
            choices: frontendRefactorMenu(owner.framework).map(
                ([name, value]) => ({ name, value })
            )
        });
        await frontendOperations(owner.folder, owner.framework)[operation]();
        return;
    }

    checkModuleFolders();

    const operation = await select({
        message: 'Operation:',
        choices: [
            ConfigFile.backend.domainFirstPackages.includes(
                '@domain-first/wire'
            )
                ? 'Wire dependency'
                : undefined,
            {
                name: 'Add test',
                value: 'Add test',
                disabled: ConfigFile.backend.testingLibrary
                    ? false
                    : `(${noTestingLibraryMessage})`
            },
            'Move or rename',
            'Delete'
        ].filter((x) => !!x)
    });

    switch (operation) {
        case 'Wire dependency': {
            await wireDependency(owner.folder);
            return;
        }
        case 'Add test': {
            await addTestsUseCase(owner.folder);
            return;
        }
        case 'Move or rename': {
            await moveBackendUnitUseCase(owner.folder);
            return;
        }
        case 'Delete': {
            await deleteBackendUnitUseCase(owner.folder);
            return;
        }
    }
};

const run = async () => {
    if (process.argv.includes('--help') || process.argv.includes('-h')) {
        console.log(
            'Usage: df-refactor [--describe | --request <json|->]\nWires dependencies into, adds tests to, moves, renames and deletes existing modules:\nbackend ones and those of the configured frontend (React or Svelte).\nWithout arguments, opens the interactive menu.'
        );
        return;
    }

    await main();

    await savePendingChanges();
};

void runCLI('df-refactor', run).catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
