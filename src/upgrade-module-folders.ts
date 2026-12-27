import fs from 'node:fs';
import path from 'node:path';
import { File } from './file-system';
import {
    flatModules,
    folderedKinds,
    folderedModuleOf,
    moduleFolder,
    moduleIndex,
    ownerPaths,
    unindexedModules
} from './module-layout';
import { codeExtension, projectImports, stageModuleMove } from './module-move';
import { ProjectRoot } from './project-root';
import { relative, rootFolderOf } from './upgrade-rest-root';
import type { UpgradeContext, UpgradeStep } from './upgrade-steps';

const owners = (context: UpgradeContext) => {
    const rootFolder = rootFolderOf(context);
    return rootFolder
        ? ownerPaths(path.join(new ProjectRoot().path, rootFolder))
        : [];
};

const moduleChanges = (context: UpgradeContext) => {
    const moves = new Map<string, string>();
    const indexes: { file: string; content: string }[] = [];
    for (const owner of owners(context)) {
        const legacy = flatModules(owner);
        for (const { kind, name, files } of legacy)
            for (const file of files)
                moves.set(
                    file,
                    path.join(
                        owner,
                        moduleFolder(kind, name),
                        path.basename(file)
                    )
                );
        for (const { kind, name } of [...legacy, ...unindexedModules(owner)]) {
            const file = path.join(owner, moduleFolder(kind, name), 'index.ts');
            if (!indexes.some((index) => index.file === file))
                indexes.push({ file, content: moduleIndex(kind, name) });
        }
    }
    return { moves, indexes };
};

export const moduleFoldersStep: UpgradeStep = {
    id: 'module-folders',
    kind: 'required',
    title: 'Move every application module and domain service to its own folder',
    detect: (context) => moduleChanges(context).indexes.length > 0,
    plan: (context) => {
        const { moves, indexes } = moduleChanges(context);
        return [
            ...[...moves].map(
                ([from, to]) => `${relative(from)} → ${relative(to)}`
            ),
            ...indexes.map(
                ({ file }) => `${relative(file)}: re-exports the module`
            ),
            ...(moves.size ? ['Imports of the moved files are rewritten'] : [])
        ];
    },
    apply: (context) => {
        const { moves, indexes } = moduleChanges(context);
        for (const [from, to] of moves)
            if (fs.existsSync(to))
                throw new Error(
                    `${relative(to)} already exists: merge ${relative(from)} into it by hand, then run df-upgrade again.`
                );
        const stems = new Map(
            [...moves].map(([from, to]) => [
                from.replace(codeExtension, ''),
                to.replace(codeExtension, '')
            ])
        );
        if (moves.size)
            stageModuleMove({
                projectRoot: new ProjectRoot().path,
                stopAt: new ProjectRoot().path,
                moves,
                movedPath: (candidate) => {
                    const moved = moves.get(candidate) ?? stems.get(candidate);
                    if (moved) return moved;
                    // ESM specifiers name the emitted `.js`
                    const script = candidate.match(/\.[cm]?js$/)?.[0];
                    const stem =
                        script && stems.get(candidate.slice(0, -script.length));
                    return stem && `${stem}${script}`;
                },
                rename: (content) => content
            });
        for (const { file, content } of indexes)
            new File(file).addLineIfMissing(content);
    }
};

const namedImport =
    /(\b(?:import|export)\s+(?:type\s+)?\{([^}]*)\}\s*from\s*)(['"])([^'"\n]+)\3/g;

/**
 * Files of a context or the Shared Kernel with their imports of its
 * modules' files, and of those of the Shared Kernel, turned
 * into imports of the module folders. Left as they are: the module's own
 * files, wiring, and folders whose `index.ts` doesn't re-export everything.
 */
const barrelImports = (context: UpgradeContext) => {
    const allOwners = owners(context);
    const ownerOf = (file: string) =>
        allOwners.find((owner) => file.startsWith(`${owner}${path.sep}`));
    const [sharedKernel] = allOwners;
    const { codeFiles, resolve, specifierFor } = projectImports(
        new ProjectRoot().path
    );
    const reExported = (folder: string, content: string) => {
        const index = new File(path.join(folder, 'index.ts'));
        return (
            index.exists &&
            index.data.split('\n').some(
                (line) =>
                    line
                        .trim()
                        .replace(/;$/, '')
                        .replaceAll('"', "'")
                        .replace(/\.[cm]?[jt]s'$/, "'") === content
            )
        );
    };
    const changes = new Map<string, string>();
    for (const [file, content] of codeFiles) {
        const owner = ownerOf(file);
        if (
            !owner ||
            path.relative(owner, file).split(path.sep)[0] === 'wiring'
        )
            continue;
        const next = content.replace(
            namedImport,
            (statement, start, names, quote, specifier) => {
                const resolution = resolve(specifier, file);
                const target = resolution?.resolved;
                const targetOwner = target && ownerOf(target);
                if (
                    !resolution ||
                    !targetOwner ||
                    (targetOwner !== owner && targetOwner !== sharedKernel) ||
                    /\bdefault\b/.test(names)
                )
                    return statement;
                const segments = path
                    .relative(targetOwner, target)
                    .split(path.sep);
                const module = folderedModuleOf(segments);
                const extension = target.match(/\.[cm]?[jt]s$/)?.[0];
                if (
                    !module ||
                    segments.length !== 4 ||
                    path.basename(target, extension) !==
                        `${module.name}${folderedKinds[module.kind].suffix}`
                )
                    return statement;
                const folder = path.dirname(target);
                if (
                    file.startsWith(`${folder}${path.sep}`) ||
                    !reExported(folder, moduleIndex(module.kind, module.name))
                )
                    return statement;
                // ESM specifiers with extensions don't resolve folders
                const barrel = extension
                    ? path.join(folder, `index${extension}`)
                    : folder;
                return `${start}${quote}${specifierFor(file, barrel, resolution.alias)}${quote}`;
            }
        );
        if (next !== content) changes.set(file, next);
    }
    return changes;
};

export const moduleBarrelImportsStep: UpgradeStep = {
    id: 'module-barrel-imports',
    kind: 'optional',
    title: 'Import modules of the same context from their folders',
    detect: (context) => barrelImports(context).size > 0,
    plan: (context) =>
        [...barrelImports(context).keys()].map(
            (file) => `${relative(file)}: <kind>/<name>/<file> → <kind>/<name>`
        ),
    apply: (context) => {
        for (const [file, content] of barrelImports(context))
            new File(file).update(content);
    }
};
