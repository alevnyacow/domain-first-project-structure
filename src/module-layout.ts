import fs from 'node:fs';
import path from 'node:path';
import { boundedContextNames, boundedContextPath } from './bounded-contexts';
import { boundedContextName } from './context-dependencies';
import { File, type Folder } from './file-system';
import { RequestError } from './interaction';
import { UnknownFormatNaming } from './unknown-format-naming';

/** Modules that live in a folder of their own, besides aggregates. */
export type FolderedKind =
    | 'use-case'
    | 'command'
    | 'query'
    | 'port'
    | 'application-service'
    | 'domain-service';

type FolderedKindLayout = {
    layer: 'application' | 'domain';
    /** The folder under the layer. */
    folder: string;
    /** What follows the name in the file: `orders` → `orders-query.ts`. */
    suffix: string;
    /** The folder under `wiring/`. */
    wiring: string;
};

export const folderedKinds: Record<FolderedKind, FolderedKindLayout> = {
    query: {
        layer: 'application',
        folder: 'queries',
        suffix: '-query',
        wiring: 'queries'
    },
    command: {
        layer: 'application',
        folder: 'commands',
        suffix: '-command',
        wiring: 'commands'
    },
    'use-case': {
        layer: 'application',
        folder: 'use-cases',
        suffix: '-use-case',
        wiring: 'use-cases'
    },
    port: {
        layer: 'application',
        folder: 'ports',
        suffix: '',
        wiring: 'application-ports'
    },
    'application-service': {
        layer: 'application',
        folder: 'services',
        suffix: '-application-service',
        wiring: 'application-services'
    },
    'domain-service': {
        layer: 'domain',
        folder: 'services',
        suffix: '-domain-service',
        wiring: 'domain-services'
    }
};

const kindNames = Object.keys(folderedKinds) as FolderedKind[];

/** Folder of a module, relative to its owner. */
export const moduleFolder = (kind: FolderedKind, name: string) =>
    `${folderedKinds[kind].layer}/${folderedKinds[kind].folder}/${name}`;

/** The module's file, relative to its owner. */
export const moduleFile = (kind: FolderedKind, name: string) =>
    `${moduleFolder(kind, name)}/${name}${folderedKinds[kind].suffix}.ts`;

/** The barrel of a module. */
export const moduleIndex = (kind: FolderedKind, name: string) =>
    `export * from './${name}${folderedKinds[kind].suffix}'`;

/** Stages the module's folder: its file and its barrel. */
export const createFolderedModule = (
    ownerFolder: Folder,
    kind: FolderedKind,
    name: string,
    content: string
) => {
    const folder = ownerFolder.subitem([moduleFolder(kind, name)]);
    folder.createFile(path.basename(moduleFile(kind, name)), content);
    folder.file('index.ts').addLineIfMissing(moduleIndex(kind, name));
};

/**
 * The module a path inside a context or the Shared Kernel belongs to, from
 * its segments: `application/queries/orders/…`, the folder itself included.
 */
export const folderedModuleOf = ([layer, folder, name]: string[]) => {
    const kind = kindNames.find(
        (kind) =>
            folderedKinds[kind].layer === layer &&
            folderedKinds[kind].folder === folder
    );
    return kind && name ? { kind, name } : undefined;
};

const entries = (folder: string) =>
    fs.existsSync(folder)
        ? fs.readdirSync(folder, { withFileTypes: true })
        : [];

/**
 * Ports have no suffix, so other files right in `ports/` are told apart by
 * what they hold.
 */
const isPortFile = (ownerPath: string, file: string, name: string) =>
    name !== 'index' &&
    (fs.existsSync(
        path.join(ownerPath, 'wiring/application-ports', `wire-${name}.ts`)
    ) ||
        new RegExp(
            `\\bexport\\s+abstract\\s+class\\s+${new UnknownFormatNaming(name).ClassName}\\b`
        ).test(new File(file).data));

export type FlatModule = {
    kind: FolderedKind;
    name: string;
    files: string[];
};

/**
 * Up to 10.x only use cases had folders, and up to 9.x not even they: the
 * modules lying right in `<layer>/<kind>/`, with every file of each
 * (`orders-query.ts`, `.spec.ts`, …).
 */
export const flatModules = (ownerPath: string): FlatModule[] =>
    kindNames.flatMap((kind) => {
        const { layer, folder: folderName, suffix } = folderedKinds[kind];
        const folder = path.join(ownerPath, layer, folderName);
        const files = entries(folder)
            .filter((entry) => entry.isFile())
            .map((entry) => entry.name)
            .sort();
        return files.flatMap((file) => {
            const name = file.match(new RegExp(`^([^.]+)${suffix}\\.ts$`))?.[1];
            if (
                !name ||
                (kind === 'port' &&
                    !isPortFile(ownerPath, path.join(folder, file), name))
            )
                return [];
            return [
                {
                    kind,
                    name,
                    files: files
                        .filter((x) => x.startsWith(`${name}${suffix}.`))
                        .map((x) => path.join(folder, x))
                }
            ];
        });
    });

/** Names of the modules of a kind that have their folders. */
export const folderedModuleNames = (ownerPath: string, kind: FolderedKind) =>
    entries(path.dirname(path.join(ownerPath, moduleFolder(kind, '_'))))
        .filter(
            (entry) =>
                entry.isDirectory() &&
                fs.existsSync(
                    path.join(ownerPath, moduleFile(kind, entry.name))
                )
        )
        .map((entry) => entry.name)
        .sort();

/** Modules already in their folders, but without `index.ts`. */
export const unindexedModules = (ownerPath: string) =>
    kindNames.flatMap((kind) =>
        folderedModuleNames(ownerPath, kind)
            .filter(
                (name) =>
                    !fs.existsSync(
                        path.join(
                            ownerPath,
                            moduleFolder(kind, name),
                            'index.ts'
                        )
                    )
            )
            .map((name) => ({ kind, name }))
    );

/** The Shared Kernel and every bounded context of the source folder. */
export const ownerPaths = (rootFolderPath: string) => {
    const contexts = path.join(rootFolderPath, 'bounded-contexts');
    return [
        path.join(rootFolderPath, 'shared-kernel'),
        ...boundedContextNames(contexts).map((name) =>
            boundedContextPath(contexts, name)
        )
    ];
};

/**
 * Backend generators and df-refactor know only modules in folders. Checked
 * for the whole project: wiring also reaches the Shared Kernel and, through
 * cross-context adapters, other contexts.
 */
export const assertModuleFolders = (rootFolderPath: string) => {
    const legacy = ownerPaths(rootFolderPath).filter(
        (owner) => flatModules(owner).length
    );
    if (legacy.length)
        throw new RequestError(
            'UPGRADE_REQUIRED',
            `Modules in the layout of 10.x and earlier (application/<kind>/<file>.ts, domain/services/<file>.ts): ${legacy
                .map((owner) => boundedContextName(owner) ?? 'shared-kernel')
                .join(
                    ', '
                )}. Run npx df-upgrade to move each to its own folder first.`
        );
};
