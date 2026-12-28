#!/usr/bin/env node

import path from 'node:path';
import { runCLI } from './agent-cli';
import { boundedContextNames } from './bounded-contexts';
import { ConfigFile, outdatedConfigMessage } from './config-file';
import { Folder } from './file-system';
import { assertModuleFolders } from './module-layout';
import { ProjectRoot } from './project-root';
import type { FrontendFramework } from './react-module-move';
import { refactorMenu } from './refactor-menu';
import { savePendingChanges } from './save-pending-changes';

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
    await refactorMenu({
        backendOwners: backend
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
            : [],
        frontend: framework && {
            framework,
            folder: source.subitem(['presentation', framework])
        },
        withWire: !!backend?.domainFirstPackages.includes('@domain-first/wire'),
        testingLibrary: backend?.testingLibrary,
        checkBackend: () => {
            try {
                assertModuleFolders(source.path);
            } catch (error) {
                console.log((error as Error).message);
                process.exit(1);
            }
        }
    });
};

const run = async () => {
    if (process.argv.includes('--help') || process.argv.includes('-h')) {
        console.log(
            'Usage: df-refactor [--describe | --request <json|->]\nMoves, renames and deletes existing modules, wires dependencies into them and adds tests:\nbackend ones and those of the configured frontend (React or Svelte).\nWithout arguments, opens the interactive menu.'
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
