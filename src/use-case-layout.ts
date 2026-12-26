import fs from 'node:fs';
import path from 'node:path';
import { boundedContextName } from './context-dependencies';
import { RequestError } from './interaction';

/** Folder of a use case, relative to its context. */
export const folderOfUseCase = (name: string) =>
    `application/use-cases/${name}`;

/** The barrel of a use case folder. */
export const indexOfUseCase = (name: string) =>
    `export * from './${name}-use-case'`;

const entries = (folder: string) =>
    fs.existsSync(folder)
        ? fs.readdirSync(folder, { withFileTypes: true })
        : [];

const useCasesFolder = (contextFolder: string) =>
    path.join(contextFolder, 'application', 'use-cases');

/**
 * Up to 9.x use cases lay right in `application/use-cases/`. Every file of
 * each: `place-order-use-case.ts`, `.spec.ts`, ….
 */
export const legacyUseCases = (contextFolder: string) => {
    const folder = useCasesFolder(contextFolder);
    const files = entries(folder)
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name)
        .sort();
    return files.flatMap((file) => {
        const name = file.match(/^([^.]+)-use-case\.ts$/)?.[1];
        return name
            ? [
                  {
                      name,
                      files: files
                          .filter((x) => x.startsWith(`${name}-use-case.`))
                          .map((x) => path.join(folder, x))
                  }
              ]
            : [];
    });
};

/** Use cases already in their folders, but without `index.ts`. */
export const unindexedUseCases = (contextFolder: string) => {
    const folder = useCasesFolder(contextFolder);
    return entries(folder)
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .filter(
            (name) =>
                fs.existsSync(path.join(folder, name, `${name}-use-case.ts`)) &&
                !fs.existsSync(path.join(folder, name, 'index.ts'))
        );
};

/** Generators and df-refactor know only use cases in folders. */
export const assertUseCaseFolders = (contextFolder: string) => {
    if (legacyUseCases(contextFolder).length)
        throw new RequestError(
            'UPGRADE_REQUIRED',
            `${boundedContextName(contextFolder) ?? path.basename(contextFolder)} keeps use cases in the 9.x layout (application/use-cases/<name>-use-case.ts). Run npx df-upgrade to move them to application/use-cases/<name>/ first.`
        );
};
