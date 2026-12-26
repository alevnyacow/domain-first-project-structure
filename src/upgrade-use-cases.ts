import fs from 'node:fs';
import path from 'node:path';
import { File } from './file-system';
import { codeExtension, stageModuleMove } from './module-move';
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
