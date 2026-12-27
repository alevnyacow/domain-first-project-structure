import fs from 'node:fs';
import path from 'node:path';
import { splitContextSegments } from './bounded-contexts';
import {
    boundedContextName,
    crossContextImportAllowed
} from './context-dependencies';
import { File } from './file-system';
import { plural } from './in-memory-db';
import {
    type FolderedKind,
    folderedKinds,
    folderedModuleNames,
    moduleFile,
    moduleFolder
} from './module-layout';
import {
    codeExtension,
    escapeRegExp,
    type MovePlan,
    projectImports,
    stageModuleMove,
    toPosix,
    walk
} from './module-move';
import { UnknownFormatNaming } from './unknown-format-naming';

export type BackendUnitKind =
    | 'aggregate'
    | 'entity'
    | 'value-object'
    | 'domain-service'
    | 'application-service'
    | 'infrastructure-service'
    | 'presentation-service'
    | 'use-case'
    | 'command'
    | 'query'
    | 'port';

/**
 * Where a unit lives: a bounded context or the Shared Kernel folder, and
 * for entities and value objects, the aggregate they belong to.
 */
export type UnitPlace = {
    ownerPath: string;
    name: string;
    aggregate?: string;
};

export type BackendUnit = UnitPlace & {
    kind: BackendUnitKind;
    /** Implementation folders, e.g. `prisma`, `in-memory`, `api`. */
    labels: string[];
};

type KindLayout = {
    title: string;
    /** The class every other name derives from, e.g. `PlaceOrderUseCase`. */
    core: (ClassName: string) => string;
    /** Files of the unit relative to its owner, in a fixed order. */
    files: (place: UnitPlace, labels: string[]) => string[];
    /** A folder of its own: everything in it belongs to the unit. */
    folder?: (name: string) => string;
    /** Implementation folders: classes `<Label><Core>` live there. */
    implementations?: string;
    wired: boolean;
    /** Generated in the Shared Kernel too. */
    sharedKernel: boolean;
};

const serviceLayout = (layer: string): KindLayout => ({
    title: `${layer[0].toUpperCase()}${layer.slice(1)} services`,
    core: (ClassName) =>
        `${ClassName}${layer[0].toUpperCase()}${layer.slice(1)}Service`,
    files: ({ name }) => [
        `${layer}/services/${name}-${layer}-service.ts`,
        `${layer}/services/${name}-${layer}-service.spec.ts`,
        `wiring/${layer}-services/wire-${name}-${layer}-service.ts`
    ],
    wired: true,
    sharedKernel: true
});

/** The files in the module's own folder: the module, its spec, its barrel. */
const moduleFiles = (kind: FolderedKind, name: string) => {
    const file = moduleFile(kind, name);
    return [
        file,
        file.replace(/\.ts$/, '.spec.ts'),
        `${moduleFolder(kind, name)}/index.ts`
    ];
};

const folderedServiceLayout = (layer: 'domain' | 'application'): KindLayout => {
    const kind = `${layer}-service` as const;
    return {
        ...serviceLayout(layer),
        files: ({ name }) => [
            ...moduleFiles(kind, name),
            `wiring/${kind}s/wire-${name}-${kind}.ts`
        ],
        folder: (name) => moduleFolder(kind, name)
    };
};

const handlerLayout = (kind: 'command' | 'query'): KindLayout => {
    const { folder } = folderedKinds[kind];
    const Suffix = kind === 'command' ? 'Command' : 'Query';
    return {
        title: kind === 'command' ? 'Commands' : 'Queries',
        core: (ClassName) => `${ClassName}${Suffix}`,
        files: ({ name }, labels) => [
            ...moduleFiles(kind, name),
            ...labels.map(
                (label) =>
                    `infrastructure/${folder}/${label}/${label}-${name}-${kind}.ts`
            ),
            `wiring/${folder}/wire-${name}-${kind}.ts`
        ],
        folder: (name) => moduleFolder(kind, name),
        implementations: `infrastructure/${folder}`,
        wired: true,
        sharedKernel: false
    };
};

const domainModelLayout = (kind: 'entity' | 'value-object'): KindLayout => {
    const folder = kind === 'entity' ? 'entities' : 'value-objects';
    return {
        title: kind === 'entity' ? 'Entities' : 'Value objects',
        core: (ClassName) => ClassName,
        files: ({ name, aggregate }) => {
            const base = aggregate
                ? `domain/aggregates/${aggregate}/${folder}`
                : `domain/${folder}`;
            return [
                `${base}/${name}.${kind}.ts`,
                `${base}/${name}.${kind}.spec.ts`
            ];
        },
        wired: false,
        sharedKernel: true
    };
};

/** Files directly in an aggregate folder that carry its name. */
const aggregateOwnFiles = (name: string) => [
    `${name}.aggregate-root.ts`,
    `${name}.aggregate-root.spec.ts`,
    `${name}-repository.ts`,
    `${name}-repository.spec.ts`,
    'index.ts'
];

export const kindLayouts: Record<BackendUnitKind, KindLayout> = {
    aggregate: {
        title: 'Aggregates',
        core: (ClassName) => `${ClassName}Repository`,
        files: ({ name }, labels) => [
            ...aggregateOwnFiles(name).map(
                (file) => `domain/aggregates/${name}/${file}`
            ),
            ...labels.map(
                (label) =>
                    `infrastructure/repositories/${label}/${label}-${name}-repository.ts`
            ),
            `wiring/repositories/wire-${name}-repository.ts`
        ],
        folder: (name) => `domain/aggregates/${name}`,
        implementations: 'infrastructure/repositories',
        wired: true,
        sharedKernel: false
    },
    entity: domainModelLayout('entity'),
    'value-object': domainModelLayout('value-object'),
    'domain-service': folderedServiceLayout('domain'),
    'application-service': folderedServiceLayout('application'),
    'infrastructure-service': serviceLayout('infrastructure'),
    'presentation-service': serviceLayout('presentation'),
    'use-case': {
        title: 'Use cases',
        core: (ClassName) => `${ClassName}UseCase`,
        files: ({ name }) => [
            ...moduleFiles('use-case', name),
            `wiring/use-cases/wire-${name}-use-case.ts`
        ],
        folder: (name) => moduleFolder('use-case', name),
        wired: true,
        sharedKernel: false
    },
    command: handlerLayout('command'),
    query: handlerLayout('query'),
    port: {
        title: 'Ports',
        core: (ClassName) => ClassName,
        files: ({ name }, labels) => [
            ...moduleFiles('port', name),
            ...labels.map(
                (label) =>
                    `infrastructure/application-adapters/${label}/${label}-${name}.ts`
            ),
            `wiring/application-ports/wire-${name}.ts`
        ],
        folder: (name) => moduleFolder('port', name),
        implementations: 'infrastructure/application-adapters',
        wired: true,
        sharedKernel: true
    }
};

/** Where the Testcontainers integration keeps integration specs. */
export const integrationSpecsFolder = 'specs/integration';

/** The nearest folder above with `package.json`, as `ProjectRoot` finds it. */
const projectRootOf = (folder: string): string | undefined => {
    let current = folder;
    while (true) {
        if (fs.existsSync(path.join(current, 'package.json'))) return current;
        const parent = path.dirname(current);
        if (parent === current) return undefined;
        current = parent;
    }
};

type ContractUnit = Pick<BackendUnit, 'kind' | 'name' | 'ownerPath'>;

/**
 * The integration spec of an implementation, or of an infrastructure
 * service without `label`, mirroring its path in the owner without
 * `infrastructure/`:
 * `specs/integration/sales/queries/prisma/prisma-orders-query.spec.ts`,
 * `specs/integration/sales/services/mailer-infrastructure-service.spec.ts`.
 * Undefined for other units or outside a project.
 */
export const integrationSpecFile = (unit: ContractUnit, label?: string) => {
    const layout = kindLayouts[unit.kind];
    const place = { ownerPath: unit.ownerPath, name: unit.name };
    const source =
        label === undefined
            ? unit.kind === 'infrastructure-service'
                ? layout.files(place, [])[0]
                : undefined
            : layout.implementations
              ? layout
                    .files(place, [label])
                    .find((file) =>
                        file.startsWith(`${layout.implementations}/${label}/`)
                    )
              : undefined;
    const projectRoot = projectRootOf(unit.ownerPath);
    if (!source || !projectRoot) return undefined;
    return path.join(
        projectRoot,
        integrationSpecsFolder,
        ...(
            boundedContextName(unit.ownerPath) ?? path.basename(unit.ownerPath)
        ).split('/'),
        source.slice('infrastructure/'.length).replace(/\.ts$/, '.spec.ts')
    );
};

/** What a unit's integration specs are of: its implementations or itself. */
export const integrationSpecSubjects = (
    unit: Pick<BackendUnit, 'kind' | 'labels'>
): (string | undefined)[] =>
    unit.kind === 'infrastructure-service' ? [undefined] : unit.labels;

/** Where emptied folders of integration specs stop being removed. */
export const integrationSpecsStop = (file: string) => {
    const projectRoot = projectRootOf(path.dirname(file));
    if (!projectRoot) return undefined;
    const folder = path.join(projectRoot, integrationSpecsFolder);
    return file.startsWith(`${folder}${path.sep}`) ? folder : undefined;
};

const subfolders = (folder: string) =>
    fs.existsSync(folder)
        ? fs
              .readdirSync(folder, { withFileTypes: true })
              .filter((entry) => entry.isDirectory())
              .map((entry) => entry.name)
              .sort()
        : [];

/** Names of the files in a folder that end with the suffix, without it. */
const namesBySuffix = (folder: string, suffix: string) =>
    fs.existsSync(folder)
        ? fs
              .readdirSync(folder)
              .filter(
                  (file) => file.endsWith(suffix) && !file.endsWith('.spec.ts')
              )
              .map((file) => file.slice(0, -suffix.length))
              .sort()
        : [];

const labelsOf = (ownerPath: string, kind: BackendUnitKind, name: string) => {
    const { implementations } = kindLayouts[kind];
    if (!implementations) return [];
    return subfolders(path.join(ownerPath, implementations)).filter((label) =>
        kindLayouts[kind]
            .files({ ownerPath, name }, [label])
            .some(
                (file) =>
                    file.startsWith(`${implementations}/`) &&
                    fs.existsSync(path.join(ownerPath, file))
            )
    );
};

export const aggregatesOf = (ownerPath: string) =>
    subfolders(path.join(ownerPath, 'domain/aggregates')).filter((name) =>
        fs.existsSync(
            path.join(
                ownerPath,
                'domain/aggregates',
                name,
                `${name}.aggregate-root.ts`
            )
        )
    );

/**
 * Units generated in a bounded context or the Shared Kernel, found by
 * their file layout, so projects without wiring are covered too.
 */
export const findBackendUnits = (ownerPath: string): BackendUnit[] => {
    const unit = (
        kind: BackendUnitKind,
        name: string,
        aggregate?: string
    ): BackendUnit => ({
        kind,
        name,
        ownerPath,
        aggregate,
        labels: labelsOf(ownerPath, kind, name)
    });
    const aggregates = aggregatesOf(ownerPath);
    const inAggregates = (kind: 'entity' | 'value-object') =>
        aggregates.flatMap((aggregate) =>
            namesBySuffix(
                path.join(
                    ownerPath,
                    'domain/aggregates',
                    aggregate,
                    kind === 'entity' ? 'entities' : 'value-objects'
                ),
                `.${kind}.ts`
            ).map((name) => unit(kind, name, aggregate))
        );
    const at = (folder: string, suffix: string, kind: BackendUnitKind) =>
        namesBySuffix(path.join(ownerPath, folder), suffix).map((name) =>
            unit(kind, name)
        );
    return [
        ...aggregates.map((name) => unit('aggregate', name)),
        ...inAggregates('entity'),
        ...at('domain/entities', '.entity.ts', 'entity'),
        ...inAggregates('value-object'),
        ...at('domain/value-objects', '.value-object.ts', 'value-object'),
        ...(
            [
                'domain-service',
                'port',
                'query',
                'command',
                'use-case',
                'application-service'
            ] as const
        ).flatMap((kind) =>
            folderedModuleNames(ownerPath, kind).map((name) => unit(kind, name))
        ),
        ...at(
            'infrastructure/services',
            '-infrastructure-service.ts',
            'infrastructure-service'
        ),
        ...at(
            'presentation/services',
            '-presentation-service.ts',
            'presentation-service'
        )
    ];
};

export const kebabName = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

const lowerFirst = (value: string) => value[0].toLowerCase() + value.slice(1);

/**
 * Old path → new path of every existing file of the unit. Files inside its
 * folder that don't carry its name (an aggregate's entities and value
 * objects) keep their paths relative to it.
 */
const unitMoves = (unit: BackendUnit, target: UnitPlace) => {
    const layout = kindLayouts[unit.kind];
    const from = layout.files(unit, unit.labels);
    const to = layout.files(target, unit.labels);
    const moves = new Map<string, string>();
    from.forEach((file, index) => {
        const oldPath = path.join(unit.ownerPath, file);
        if (fs.existsSync(oldPath)) {
            moves.set(oldPath, path.join(target.ownerPath, to[index]));
        }
    });
    // Integration specs, outside the owner folder.
    for (const label of integrationSpecSubjects(unit)) {
        const oldSpec = integrationSpecFile(unit, label);
        const newSpec = integrationSpecFile(
            { kind: unit.kind, name: target.name, ownerPath: target.ownerPath },
            label
        );
        if (oldSpec && newSpec && fs.existsSync(oldSpec)) {
            moves.set(oldSpec, newSpec);
        }
    }
    if (layout.folder) {
        const oldFolder = path.join(unit.ownerPath, layout.folder(unit.name));
        const newFolder = path.join(
            target.ownerPath,
            layout.folder(target.name)
        );
        const own = new Set(
            from.map((file) => path.join(unit.ownerPath, file))
        );
        for (const file of walk(oldFolder)) {
            if (!own.has(file)) {
                moves.set(
                    file,
                    path.join(newFolder, path.relative(oldFolder, file))
                );
            }
        }
    }
    return moves;
};

/**
 * Checks a move before anything is staged; true or the reason it can't
 * be done.
 */
export const validateBackendMove = (
    unit: BackendUnit,
    target: UnitPlace,
    sharedKernelPath: string
) => {
    if (!kebabName.test(target.name)) {
        return 'Use kebab-case: lowercase words split by "-", e.g. place-order';
    }
    if (
        target.ownerPath === sharedKernelPath &&
        !kindLayouts[unit.kind].sharedKernel
    ) {
        return `${kindLayouts[unit.kind].title} are not part of the Shared Kernel`;
    }
    if (
        target.ownerPath === unit.ownerPath &&
        target.name === unit.name &&
        target.aggregate === unit.aggregate
    ) {
        return 'Nothing to change: enter a new name or pick another place';
    }
    for (const [from, to] of unitMoves(unit, target)) {
        if (to !== from && fs.existsSync(to)) {
            return `${path.relative(target.ownerPath, to)} already exists`;
        }
    }
    return true;
};

/** Where a file belongs: a bounded context, the Shared Kernel or neither. */
const ownerOf = (rootFolderPath: string, file: string) => {
    const [area, ...segments] = path
        .relative(rootFolderPath, file)
        .split(path.sep);
    if (area === 'bounded-contexts' && segments.length) {
        const context = splitContextSegments(segments).name;
        return {
            context,
            path: path.join(rootFolderPath, area, ...context.split('/'))
        };
    }
    if (area === 'shared-kernel') {
        return { context: undefined, path: path.join(rootFolderPath, area) };
    }
    return undefined;
};

const inMemoryDbFile = (rootFolderPath: string) =>
    path.join(
        rootFolderPath,
        'shared-kernel/infrastructure/services/in-memory-db-infrastructure-service.ts'
    );

/**
 * Whether `from` may import `to` by bounded context isolation, including
 * cross-context port adapters. The Shared Kernel sees only a context's
 * errors, and the in-memory DB also its domain models.
 */
const isolationAllows = (rootFolderPath: string, from: string, to: string) => {
    const fromOwner = ownerOf(rootFolderPath, from);
    const toOwner = ownerOf(rootFolderPath, to);
    if (!fromOwner || !toOwner?.context) return true;
    if (fromOwner.context)
        return (
            fromOwner.context === toOwner.context ||
            crossContextImportAllowed(from, to) === true
        );
    const inside = (folder: string) =>
        to === path.join(toOwner.path, folder) ||
        to.startsWith(path.join(toOwner.path, folder) + path.sep);
    return (
        inside('domain/errors') ||
        (from.replace(codeExtension, '') ===
            inMemoryDbFile(rootFolderPath).replace(codeExtension, '') &&
            inside('domain'))
    );
};

export type BackendMoveResult =
    | { violations: [string, string][] }
    | (MovePlan & { violations?: undefined });

/**
 * Stages the move of a unit: its files, the names derived from it in the
 * project, and the imports of it. Nothing is staged when the move would
 * make a file import across a bounded context boundary; those imports
 * are returned instead, with paths after the move.
 */
export const moveBackendUnit = (
    projectRoot: string,
    rootFolderPath: string,
    unit: BackendUnit,
    target: UnitPlace
): BackendMoveResult => {
    const layout = kindLayouts[unit.kind];
    const moves = unitMoves(unit, target);
    const withoutExtension = new Map(
        [...moves].map(([from, to]) => [
            from.replace(codeExtension, ''),
            to.replace(codeExtension, '')
        ])
    );
    const folders: [string, string][] = layout.folder
        ? [
              [
                  path.join(unit.ownerPath, layout.folder(unit.name)),
                  path.join(target.ownerPath, layout.folder(target.name))
              ]
          ]
        : [];
    const movedPath = (candidate: string) => {
        const extension = candidate.match(codeExtension)?.[0];
        if (extension) return moves.get(candidate);
        return (
            withoutExtension.get(candidate) ??
            folders.find(([from]) => from === candidate)?.[1]
        );
    };

    const { codeFiles, importsOf, resolve } = projectImports(projectRoot);
    const oldNaming = new UnknownFormatNaming(unit.name);
    const newNaming = new UnknownFormatNaming(target.name);

    /**
     * An entity or value object leaving its aggregate is no longer
     * re-exported there: importers of the aggregate's barrel import it
     * from its new file instead.
     */
    const leavesAggregate =
        !!unit.aggregate &&
        (unit.aggregate !== target.aggregate ||
            unit.ownerPath !== target.ownerPath);
    const oldAggregateFolder =
        unit.aggregate &&
        path.join(unit.ownerPath, 'domain/aggregates', unit.aggregate);
    /** An import of the aggregate's barrel: its folder or its `index`. */
    const isOldBarrel = (resolved: string | undefined) =>
        !!oldAggregateFolder &&
        (resolved === oldAggregateFolder ||
            resolved === path.join(oldAggregateFolder, 'index'));
    const mainFile = [...moves.keys()][0];
    const newMainFile = moves.get(mainFile) as string;
    const namedImports =
        /import\s+(type\s+)?\{([^}]*)\}\s*from\s*(['"])([^'"\n]+)\3;?/g;
    const barrelImporters = leavesAggregate
        ? [...codeFiles].filter(
              ([file, content]) =>
                  !moves.has(file) &&
                  [...content.matchAll(namedImports)].some(
                      ([, , names, , specifier]) =>
                          isOldBarrel(resolve(specifier, file)?.resolved) &&
                          new RegExp(
                              `(?<![\\w$])${oldNaming.ClassName}(?![\\w$])`
                          ).test(names)
                  )
          )
        : [];

    const violations: [string, string][] = [];
    const relative = (file: string) =>
        toPosix(path.relative(projectRoot, file));
    for (const file of codeFiles.keys()) {
        const from = moves.get(file) ?? file;
        for (const imported of importsOf(file)) {
            const to = movedPath(imported);
            if (!moves.has(file) && !to) continue;
            if (!isolationAllows(rootFolderPath, from, to ?? imported)) {
                violations.push([relative(from), relative(to ?? imported)]);
            }
        }
    }
    for (const [file] of barrelImporters) {
        if (!isolationAllows(rootFolderPath, file, newMainFile)) {
            violations.push([relative(file), relative(newMainFile)]);
        }
    }
    if (violations.length) return { violations };

    const word = (form: string) => `(?<![\\w$])${escapeRegExp(form)}(?![\\w$])`;
    const oldCore = layout.core(oldNaming.ClassName);
    const newCore = layout.core(newNaming.ClassName);
    const labelNames = unit.labels.map(
        (label) => new UnknownFormatNaming(label).ClassName
    );
    const prefixes = [
        ...labelNames,
        // `wirePrismaOrdersQuery`: an implementation factory as integration
        // specs import it.
        ...(layout.wired
            ? ['wire', ...labelNames.map((label) => `wire${label}`)]
            : [])
    ];
    const renames: { pattern: RegExp; to: string; movedOnly?: boolean }[] = [
        {
            pattern: new RegExp(
                `(?<![\\w$])(${prefixes.map(escapeRegExp).join('|')})?${escapeRegExp(oldCore)}(?![\\w$])`,
                'g'
            ),
            to: `$1${newCore}`
        },
        {
            pattern: new RegExp(word(lowerFirst(oldCore)), 'g'),
            to: lowerFirst(newCore)
        },
        {
            pattern: new RegExp(
                `(describe\\(\\s*['"\`])${escapeRegExp(oldNaming.withSpaces)}(?=[ '"\`])`,
                'g'
            ),
            to: `$1${newNaming.withSpaces}`,
            movedOnly: true
        }
    ];
    if (unit.kind === 'aggregate') {
        renames.push(
            {
                pattern: new RegExp(word(oldNaming.ClassName), 'g'),
                to: newNaming.ClassName
            },
            {
                pattern: new RegExp(word(oldNaming.variableName), 'g'),
                to: newNaming.variableName,
                movedOnly: true
            }
        );
    }
    if (unit.kind === 'entity' || unit.kind === 'value-object') {
        renames.push({
            pattern: new RegExp(word(oldNaming.variableName), 'g'),
            to: newNaming.variableName,
            movedOnly: true
        });
    }

    /** The in-memory DB section of an aggregate follows its name. */
    const oldSection = new UnknownFormatNaming(plural(unit.name));
    const newSection = new UnknownFormatNaming(plural(target.name));
    const renamesSection =
        unit.kind === 'aggregate' && unit.name !== target.name;
    const everyFile = (content: string) =>
        renamesSection
            ? content
                  .replace(
                      new RegExp(
                          `(InMemoryDbInfrastructureService\\[\\s*['"])${oldSection.variableName}(?=['"]\\s*\\])`,
                          'g'
                      ),
                      `$1${newSection.variableName}`
                  )
                  .replace(
                      new RegExp(
                          `(inMemoryDbInfrastructureService\\s*\\.\\s*)${oldSection.variableName}(?![\\w$])`,
                          'g'
                      ),
                      `$1${newSection.variableName}`
                  )
                  .replace(
                      new RegExp(
                          `(?<![\\w$.])${oldSection.variableName}(\\s*=\\s*this\\.section<[^>]*>\\(\\s*['"])${oldSection.fileName.toUpperCase()}(?=['"])`,
                          'g'
                      ),
                      `${newSection.variableName}$1${newSection.fileName.toUpperCase()}`
                  )
            : content;

    const plan = stageModuleMove({
        projectRoot,
        stopAt: rootFolderPath,
        stopAtFor: integrationSpecsStop,
        moves,
        movedPath,
        rename: (content, { moved }) =>
            renames.reduce(
                (result, { pattern, to, movedOnly }) =>
                    movedOnly && !moved ? result : result.replace(pattern, to),
                content
            ),
        everyFile
    });

    if (leavesAggregate && oldAggregateFolder) {
        const indexFile = new File(path.join(oldAggregateFolder, 'index.ts'));
        const exportLine = /^export\s+\*\s+from\s+(['"])([^'"\n]+)\1;?\s*$/;
        indexFile.update(
            indexFile.data
                .split('\n')
                .filter((line) => {
                    const specifier = line.match(exportLine)?.[2];
                    return (
                        !specifier ||
                        path.resolve(
                            path.dirname(indexFile.path),
                            specifier
                        ) !== newMainFile.replace(codeExtension, '')
                    );
                })
                .join('\n')
        );
        if (!plan.updated.includes(indexFile.path)) {
            plan.updated.push(indexFile.path);
        }
        for (const [file] of barrelImporters) {
            const importer = new File(file);
            let content = importer.data;
            for (const match of content.matchAll(namedImports)) {
                const [statement, typeOnly = '', names, quote, specifier] =
                    match;
                if (!isOldBarrel(resolve(specifier, file)?.resolved)) {
                    continue;
                }
                const items = names
                    .split(',')
                    .map((item) => item.trim())
                    .filter((item) => !!item);
                const own = new RegExp(
                    `^(?:type\\s+)?${newNaming.ClassName}(?:\\s+as\\s+[\\w$]+)?$`
                );
                const moved = items.filter((item) => own.test(item));
                if (!moved.length) continue;
                const rest = items.filter((item) => !own.test(item));
                const direct = `import ${typeOnly}{ ${moved.join(', ')} } from ${quote}${projectRelative(file, newMainFile)}${quote}`;
                content = content.replace(
                    statement,
                    rest.length
                        ? `import ${typeOnly}{ ${rest.join(', ')} } from ${quote}${specifier}${quote}\n${direct}`
                        : direct
                );
            }
            importer.update(content);
        }
    }

    if (
        target.aggregate &&
        (target.aggregate !== unit.aggregate ||
            target.ownerPath !== unit.ownerPath)
    ) {
        const kindFolder =
            unit.kind === 'entity' ? 'entities' : 'value-objects';
        const indexFile = new File(
            path.join(
                target.ownerPath,
                'domain/aggregates',
                target.aggregate,
                'index.ts'
            )
        );
        indexFile.addLineIfMissing(
            `export * from './${kindFolder}/${target.name}.${unit.kind}'`
        );
        if (!plan.updated.includes(indexFile.path)) {
            plan.updated.push(indexFile.path);
        }
    }

    return plan;
};

const projectRelative = (fromFile: string, toFile: string) => {
    const relative = toPosix(
        path.relative(path.dirname(fromFile), toFile.replace(codeExtension, ''))
    );
    return relative.startsWith('.') ? relative : `./${relative}`;
};

export type BackendDeleteResult =
    | {
          /** Files outside the unit that still import it: [file, import]. */
          usedBy: [string, string][];
      }
    | { deleted: string[]; updated: string[]; usedBy?: undefined };

const importSpecifier =
    /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)(['"])([^'"\n]+)\1/g;
const importLine =
    /^\s*(?:import|export)\b[^'"\n]*\bfrom\s*(['"])([^'"\n]+)\1;?\s*$/;

/**
 * Stages the deletion of a unit: every file of it (an aggregate with its
 * whole folder). What the generators added for it elsewhere goes too: an
 * entity's re-export in its aggregate's barrel, an aggregate's in-memory
 * DB section. Nothing is staged while other files still import the unit;
 * those imports are returned instead.
 */
export const deleteBackendUnit = (
    projectRoot: string,
    rootFolderPath: string,
    unit: BackendUnit
): BackendDeleteResult => {
    const files = [...unitMoves(unit, unit).keys()];
    const fileSet = new Set(files);
    const stems = new Set(files.map((file) => file.replace(codeExtension, '')));
    const ownFolder = kindLayouts[unit.kind].folder?.(unit.name);
    const unitFolder = ownFolder && path.join(unit.ownerPath, ownFolder);
    const parentAggregate = unit.aggregate
        ? path.join(unit.ownerPath, 'domain/aggregates', unit.aggregate)
        : undefined;
    const isUnit = (resolved: string) =>
        stems.has(resolved) ||
        (!!unitFolder &&
            (resolved === unitFolder ||
                resolved.startsWith(`${unitFolder}${path.sep}`)));
    const isParentBarrel = (resolved: string) =>
        !!parentAggregate &&
        (resolved === parentAggregate ||
            resolved === path.join(parentAggregate, 'index'));

    const { codeFiles, resolve } = projectImports(projectRoot);
    const resolved = (specifier: string, file: string) =>
        resolve(specifier, file)?.resolved;
    /** Lines importing or re-exporting the unit itself, dropped. */
    const withoutUnitImports = (content: string, file: string) =>
        content
            .split('\n')
            .filter((line) => {
                const specifier = line.match(importLine)?.[2];
                const target = specifier && resolved(specifier, file);
                return !(target && isUnit(target));
            })
            .join('\n');

    // Generated references elsewhere: cleaned up rather than reported.
    const cleaned = new Map<string, string>();
    const inMemoryDb = inMemoryDbFile(rootFolderPath);
    if (unit.kind === 'aggregate' && codeFiles.has(inMemoryDb)) {
        const section = new UnknownFormatNaming(plural(unit.name));
        const original = codeFiles.get(inMemoryDb) as string;
        const content = withoutUnitImports(
            original.replace(
                new RegExp(
                    `^[ \\t]*${escapeRegExp(section.variableName)}\\s*=\\s*this\\.section<[^\\n]*\\n?`,
                    'm'
                ),
                ''
            ),
            inMemoryDb
        );
        if (content !== original) cleaned.set(inMemoryDb, content);
    }
    if (parentAggregate) {
        const index = path.join(parentAggregate, 'index.ts');
        const original = codeFiles.get(index);
        if (original !== undefined) {
            const content = withoutUnitImports(original, index);
            if (content !== original) cleaned.set(index, content);
        }
    }

    const ClassName = new UnknownFormatNaming(unit.name).ClassName;
    const namedImports =
        /import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*(['"])([^'"\n]+)\2/g;
    const usedBy: [string, string][] = [];
    const relative = (file: string) =>
        toPosix(path.relative(projectRoot, file));
    for (const [file, original] of codeFiles) {
        if (fileSet.has(file)) continue;
        const content = cleaned.get(file) ?? original;
        for (const [, , specifier] of content.matchAll(importSpecifier)) {
            const target = resolved(specifier, file);
            if (target && isUnit(target))
                usedBy.push([relative(file), relative(target)]);
        }
        // An entity or value object can also come through its aggregate.
        for (const [, names, , specifier] of content.matchAll(namedImports)) {
            const target = resolved(specifier, file);
            if (
                target &&
                isParentBarrel(target) &&
                new RegExp(`(?<![\\w$])${ClassName}(?![\\w$])`).test(names)
            )
                usedBy.push([
                    relative(file),
                    `${relative(target)} (${ClassName})`
                ]);
        }
    }
    if (usedBy.length) return { usedBy };

    for (const file of files)
        new File(file).delete(integrationSpecsStop(file) ?? rootFolderPath);
    for (const [file, content] of cleaned) new File(file).update(content);
    return { deleted: files, updated: [...cleaned.keys()] };
};
