import fs from 'node:fs';
import path from 'node:path';
import { boundedContextLocation } from './context-dependencies';
import { File } from './file-system';
import {
    codeExtension,
    projectImports,
    stageModuleMove,
    toPosix
} from './module-move';
import { ProjectRoot } from './project-root';
import { contextFolders, relative } from './upgrade-rest-root';
import type { UpgradeContext, UpgradeStep } from './upgrade-steps';
import {
    folderOfUseCase,
    indexOfUseCase,
    legacyUseCases,
    unindexedUseCases
} from './use-case-layout';

const useCaseChanges = (context: UpgradeContext) => {
    const moves = new Map<string, string>();
    const indexes: { file: string; content: string }[] = [];
    for (const contextFolder of contextFolders(context)) {
        const legacy = legacyUseCases(contextFolder);
        for (const { name, files } of legacy)
            for (const file of files)
                moves.set(
                    file,
                    path.join(
                        contextFolder,
                        folderOfUseCase(name),
                        path.basename(file)
                    )
                );
        for (const name of new Set([
            ...legacy.map((useCase) => useCase.name),
            ...unindexedUseCases(contextFolder)
        ]))
            indexes.push({
                file: path.join(
                    contextFolder,
                    folderOfUseCase(name),
                    'index.ts'
                ),
                content: indexOfUseCase(name)
            });
    }
    return { moves, indexes };
};

export const useCaseFoldersStep: UpgradeStep = {
    id: 'use-case-folders',
    kind: 'required',
    title: 'Move every use case to its own folder, application/use-cases/<name>/',
    detect: (context) => useCaseChanges(context).indexes.length > 0,
    plan: (context) => {
        const { moves, indexes } = useCaseChanges(context);
        return [
            ...[...moves].map(
                ([from, to]) => `${relative(from)} → ${relative(to)}`
            ),
            ...indexes.map(
                ({ file }) => `${relative(file)}: re-exports the use case`
            ),
            ...(moves.size ? ['Imports of the moved files are rewritten'] : [])
        ];
    },
    apply: (context) => {
        const { moves, indexes } = useCaseChanges(context);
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
 * Files of a context with their imports of its use case files turned into
 * imports of the use case folders. Left as they are: the use case's own
 * files, wiring, and folders whose `index.ts` doesn't re-export everything.
 */
const barrelImports = (context: UpgradeContext) => {
    const contexts = contextFolders(context);
    const { codeFiles, resolve, specifierFor } = projectImports(
        new ProjectRoot().path
    );
    const reExported = (folder: string) => {
        const index = new File(path.join(folder, 'index.ts'));
        return (
            index.exists &&
            index.data.split('\n').some(
                (line) =>
                    line
                        .trim()
                        .replace(/;$/, '')
                        .replaceAll('"', "'")
                        .replace(/\.[cm]?[jt]s'$/, "'") ===
                    indexOfUseCase(path.basename(folder))
            )
        );
    };
    const changes = new Map<string, string>();
    for (const [file, content] of codeFiles) {
        const contextFolder = contexts.find((folder) =>
            file.startsWith(`${folder}${path.sep}`)
        );
        if (
            !contextFolder ||
            boundedContextLocation(file)?.segments[0] === 'wiring'
        )
            continue;
        const next = content.replace(
            namedImport,
            (statement, start, names, quote, specifier) => {
                const resolution = resolve(specifier, file);
                const [, name, extension] =
                    (resolution &&
                        toPosix(
                            path.relative(contextFolder, resolution.resolved)
                        ).match(
                            /^application\/use-cases\/([^/]+)\/\1-use-case(\.[cm]?[jt]s)?$/
                        )) ??
                    [];
                if (!resolution || !name || /\bdefault\b/.test(names))
                    return statement;
                const folder = path.join(contextFolder, folderOfUseCase(name));
                if (
                    file.startsWith(`${folder}${path.sep}`) ||
                    !reExported(folder)
                )
                    return statement;
                // ESM specifiers with extensions don't resolve folders
                const target = extension
                    ? path.join(folder, `index${extension}`)
                    : folder;
                return `${start}${quote}${specifierFor(file, target, resolution.alias)}${quote}`;
            }
        );
        if (next !== content) changes.set(file, next);
    }
    return changes;
};

export const useCaseBarrelImportsStep: UpgradeStep = {
    id: 'use-case-barrel-imports',
    kind: 'optional',
    title: 'Import use cases of the same context from their folders',
    detect: (context) => barrelImports(context).size > 0,
    plan: (context) =>
        [...barrelImports(context).keys()].map(
            (file) =>
                `${relative(file)}: use-cases/<name>/<name>-use-case → use-cases/<name>`
        ),
    apply: (context) => {
        for (const [file, content] of barrelImports(context))
            new File(file).update(content);
    }
};
