import fs from 'node:fs';
import path from 'node:path';
import {
    boundedContextNames,
    boundedContextPath,
    splitContextSegments
} from './bounded-contexts';
import type { LintCheck } from './config-file';
import {
    crossContextImportAllowed,
    isCrossContextImplementation
} from './context-dependencies';
import {
    type DependencyRules,
    defaultDependencyRules,
    fileModuleKind
} from './dependency-rules';
import {
    flatModules,
    folderedKinds,
    folderedModuleOf,
    moduleFolder,
    ownerPaths
} from './module-layout';
import { frontendLogicNaming } from './react-module-move';
import { compilerOption } from './tsconfig';
import {
    canDependOn,
    findWiredModules,
    moduleKindOf,
    namedImportFiles,
    readWiredModule,
    type WiredModule,
    wiredDependencyNames
} from './wiring';

export type Violation = {
    /**
     * The check that found it, which `rules.lint` can turn off.
     */
    check: LintCheck;
    /**
     * The broken rule, as printed above its violations.
     */
    rule: string;
    file: string;
    line: number;
    text: string;
};

type Import = {
    typeOnly: boolean;
    /**
     * Absolute path without extension, or undefined for a package.
     */
    target: string | undefined;
    line: number;
    statement: string;
};

export type Alias = { prefix: string; wildcard: boolean; target: string };

/**
 * Wildcard and exact `paths` of the root tsconfig, longest first.
 */
export const readAliases = (projectRoot: string): Alias[] => {
    const tsconfig = path.join(projectRoot, 'tsconfig.json');
    const paths = compilerOption(tsconfig, 'paths');
    if (!paths || typeof paths !== 'object') {
        return [];
    }
    const baseUrl = compilerOption(tsconfig, 'baseUrl');
    const base = path.resolve(
        projectRoot,
        typeof baseUrl === 'string' ? baseUrl : '.'
    );
    return Object.entries(paths as Record<string, string[]>)
        .filter(([, targets]) => targets.length)
        .map(([key, [target]]) => {
            const wildcard = key.endsWith('*');
            return {
                prefix: wildcard ? key.slice(0, -1) : key,
                wildcard,
                target: path.resolve(
                    base,
                    wildcard ? target.replace(/\*$/, '') : target
                )
            };
        })
        .sort((a, b) => b.prefix.length - a.prefix.length);
};

export const resolveSpecifier = (
    specifier: string,
    fromFile: string,
    aliases: Alias[]
) => {
    if (specifier.startsWith('.')) {
        return path.resolve(path.dirname(fromFile), specifier);
    }
    for (const { prefix, wildcard, target } of aliases) {
        if (wildcard ? specifier.startsWith(prefix) : specifier === prefix) {
            return path.join(
                target,
                wildcard ? specifier.slice(prefix.length) : ''
            );
        }
    }
    return undefined;
};

/**
 * Path segments of `file` inside `folder`, or undefined outside it.
 */
const inside = (folder: string, file: string) => {
    const relativePath = path.relative(folder, file);
    return relativePath &&
        !relativePath.startsWith('..') &&
        !path.isAbsolute(relativePath)
        ? relativePath.split(path.sep)
        : undefined;
};

const sourceFiles = (folder: string): string[] => {
    if (!fs.existsSync(folder)) {
        return [];
    }
    return fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
        const entryPath = path.join(folder, entry.name);
        if (entry.isDirectory()) {
            return entry.name === 'node_modules' ? [] : sourceFiles(entryPath);
        }
        return /\.((c|m)?tsx?|svelte)$/.test(entry.name) &&
            !entry.name.endsWith('.d.ts')
            ? [entryPath]
            : [];
    });
};

/**
 * `import … from`, `export … from`, side-effect `import '…'`,
 * `import('…')` and `require('…')`, scanned left to right in one
 * alternation, so a match never spans two statements.
 */
const importPattern =
    /\b(?:(import|export)\s+(type\s+)?(?:(?!\b(?:import|export)\b)[\w*{}\s,$])*?\s*from\s*|import\s*\(\s*|require\s*\(\s*|import\s*)(['"])([^'"\n]+)\3/g;

const lineAt = (source: string, index: number) =>
    source.slice(0, index).split('\n').length;

const importsOf = (source: string, file: string, aliases: Alias[]) =>
    [...source.matchAll(importPattern)].map(
        (match): Import => ({
            typeOnly: match[1] === 'import' && Boolean(match[2]),
            target: resolveSpecifier(match[4], file, aliases),
            line: lineAt(source, match.index),
            statement: match[0].replace(/\s+/g, ' ')
        })
    );

const isSpec = (file: string) => /\.(spec|test)\.(c|m)?tsx?$/.test(file);

/**
 * Where a file of a context or the Shared Kernel lives: `domain`,
 * `application`, …, then the folders below.
 */
type Location = { owner: string; segments: string[] };

/**
 * The layers below may import only these targets of a context or the
 * Shared Kernel. Wiring and specs know everything.
 */
const layerImportRules: Record<
    string,
    { allows: (target: string[]) => boolean; rule: string }
> = {
    domain: {
        allows: ([layer]) => layer === 'domain',
        rule: 'domain imports outside the domain layer:'
    },
    application: {
        allows: ([layer]) => layer === 'domain' || layer === 'application',
        rule: 'application imports outside domain and application:'
    },
    infrastructure: {
        allows: ([layer, part]) =>
            layer === 'domain' ||
            layer === 'infrastructure' ||
            (layer === 'application' &&
                (part === 'ports' ||
                    part === 'commands' ||
                    part === 'queries')),
        rule: 'infrastructure imports outside domain, infrastructure, application ports and command and query contracts:'
    },
    presentation: {
        allows: ([layer]) => layer !== 'infrastructure',
        rule: 'presentation imports infrastructure (only wiring knows concrete classes):'
    }
};

const baseName = (file: string) => path.basename(file).replace(/\.[^.]+$/, '');

/**
 * An implementation importing its own contract:
 * `prisma-order-repository` → `order-repository`.
 */
const isOwnContract = (file: string, target: string, to: string[]) => {
    const module = folderedModuleOf(to);
    // The folder of a module: its barrel
    const contracts = [
        baseName(target),
        ...(module && to.length === 3
            ? [`${module.name}${folderedKinds[module.kind].suffix}`]
            : [])
    ];
    return contracts.some((contract) =>
        baseName(file).endsWith(`-${contract}`)
    );
};

/** Files of one module's folder are one module. */
const inSameModule = (from: string[], to: string[]) => {
    const own = from.length > 3 ? folderedModuleOf(from) : undefined;
    const other = folderedModuleOf(to);
    return !!own && own.kind === other?.kind && own.name === other.name;
};

/**
 * A file under `infrastructure/helpers/`: the first folder is its
 * implementation, `helpers/prisma/mappers/prisma-order.ts`. A file right
 * under `helpers/` has none, which is a violation of its own.
 */
const helperOf = ([layer, kind, ...rest]: string[]) =>
    layer === 'infrastructure' && kind === 'helpers' && rest.length
        ? { label: rest.length > 1 ? rest[0] : undefined }
        : undefined;

const implementationLabelOf = ([layer, kind, label, ...rest]: string[]) =>
    layer === 'infrastructure' &&
    ['repositories', 'commands', 'queries', 'application-adapters'].includes(
        kind
    ) &&
    rest.length
        ? label
        : undefined;

/**
 * Helpers are not modules, so the dependency rules don't see them: without
 * this they would be a way around those rules. The broken rule, if any.
 */
const helperImportRule = (
    from: string[],
    to: string[],
    typeOnly: boolean
): string | undefined => {
    const fromHelper = helperOf(from);
    const toHelper = helperOf(to);
    if (toHelper && from[0] === 'wiring') {
        return 'wiring imports an infrastructure helper:';
    }
    if (fromHelper && !toHelper) {
        const toKind = fileModuleKind(to);
        if (
            to[0] === 'infrastructure' ||
            (toKind &&
                !(
                    typeOnly &&
                    ['queries', 'commands', 'application-ports'].includes(
                        toKind
                    )
                ))
        ) {
            return 'an infrastructure helper imports a module (only domain models, other helpers and `import type` of query, command and port contracts):';
        }
    }
    if (toHelper?.label) {
        const label = fromHelper
            ? fromHelper.label
            : implementationLabelOf(from);
        if ((fromHelper || label) && label !== toHelper.label) {
            return 'imports a helper of another implementation:';
        }
    }
    return undefined;
};

/**
 * Checks imports: bounded context isolation, layers, dependency rules
 * between module files, and React and Svelte modules.
 */
const importViolations = (
    projectRoot: string,
    rootFolder: string,
    rules: DependencyRules
) => {
    const root = path.resolve(projectRoot, rootFolder);
    const contextsFolder = path.join(root, 'bounded-contexts');
    const sharedFolder = path.join(root, 'shared-kernel');
    /** `presentation/react` and `presentation/svelte` follow the same rules. */
    const frontends = (['react', 'svelte'] as const).map((framework) => {
        const folder = path.join(root, 'presentation', framework);
        return {
            check: framework,
            label: `presentation/${framework}`,
            folder,
            uiKit: path.join(folder, 'ui-kit'),
            widgets: path.join(folder, 'widgets'),
            pages: path.join(folder, 'pages'),
            // Generated API hooks; the typed client is in presentation/data-layer
            dataLayer: path.join(folder, 'data-layer'),
            // A widget's logic next to its ui/; Svelte keeps it in the widget file
            widgetLogic: framework === 'react' ? 'hooks' : undefined,
            sharedLogicName:
                framework === 'svelte' ? 'a shared model' : 'a shared hook',
            // Shared hooks; Svelte has shared models instead
            hooks: path.join(folder, ...frontendLogicNaming[framework].shared),
            hooksLabel:
                framework === 'svelte'
                    ? `[presentation/svelte/shared/model] a shared model imports a bounded context, UI-kit, widget or page:`
                    : `[presentation/react/hooks] a shared hook imports a bounded context, UI-kit, widget or page:`,
            widgetFile:
                framework === 'svelte' ? '-widget.svelte' : '-widget.tsx'
        };
    });
    const frontendOf = (file: string) =>
        frontends.find((frontend) => inside(frontend.folder, file));
    const inMemoryDbFile = path.join(
        sharedFolder,
        'infrastructure',
        'services',
        'in-memory-db-infrastructure-service.ts'
    );
    const sharedDataLayer = path.join(root, 'presentation', 'data-layer');
    const aliases = readAliases(projectRoot);
    const violations: Violation[] = [];

    /** `sales/orders` for a file of a nested context. */
    const contextOf = (file: string) => {
        const segments = inside(contextsFolder, file);
        return segments && splitContextSegments(segments).name;
    };

    const locate = (file: string): Location | undefined => {
        const inContext = inside(contextsFolder, file);
        if (inContext && inContext.length > 1) {
            const { name, segments } = splitContextSegments(inContext);
            return { owner: name, segments };
        }
        const inShared = inside(sharedFolder, file);
        return inShared && { owner: 'shared-kernel', segments: inShared };
    };

    /**
     * Aggregate roots, entities and value objects, not repository
     * contracts.
     */
    const isDomainModel = ([layer, part]: string[], target: string) =>
        layer === 'domain' &&
        ['aggregates', 'entities', 'value-objects'].includes(part) &&
        !/-repository(\.tsx?)?$/.test(path.basename(target));

    const widgetFolders = new Map<string, boolean>();
    const isWidgetFolder = (folder: string) => {
        if (!widgetFolders.has(folder)) {
            widgetFolders.set(
                folder,
                fs.existsSync(folder) &&
                    fs.statSync(folder).isDirectory() &&
                    fs
                        .readdirSync(folder)
                        .some((name) =>
                            frontends.some(({ widgetFile }) =>
                                name.endsWith(widgetFile)
                            )
                        )
            );
        }
        return widgetFolders.get(folder);
    };
    /**
     * The nearest folder under widgets/ with a `*-widget.tsx` (`.svelte`).
     */
    const widgetOf = (file: string) => {
        const widgetsFolder = frontendOf(file)?.widgets;
        if (!widgetsFolder) return undefined;
        for (
            let folder = file;
            inside(widgetsFolder, folder);
            folder = path.dirname(folder)
        ) {
            if (isWidgetFolder(folder)) {
                return folder;
            }
        }
        return undefined;
    };

    const files = [
        contextsFolder,
        sharedFolder,
        ...frontends.map(({ folder }) => folder)
    ].flatMap(sourceFiles);

    for (const file of files) {
        const source = fs.readFileSync(file, 'utf8');
        const from = locate(file);
        const helper = from && helperOf(from.segments);
        if (helper && !helper.label) {
            violations.push({
                check: 'layers',
                rule: `[${from.owner}] a helper outside the folder of its implementation (code shared by implementations is an infrastructure service):`,
                file,
                line: 1,
                text: path.basename(file)
            });
        }
        const ownContext = contextOf(file);
        const frontend = frontendOf(file);
        const directWiring =
            ownContext &&
            from?.segments[0] === 'wiring' &&
            readWiredModule(
                file,
                boundedContextPath(contextsFolder, ownContext)
            )?.implementations.some((implementation) =>
                isCrossContextImplementation(implementation.file)
            );
        const report = (check: LintCheck, rule: string, imported: Import) =>
            violations.push({
                check,
                rule,
                file,
                line: imported.line,
                text: imported.statement
            });

        for (const imported of importsOf(source, file, aliases)) {
            const target = imported.target;
            if (!target) {
                continue;
            }
            const to = locate(target);
            const targetContext = contextOf(target);
            const crossContextAllowed =
                crossContextImportAllowed(file, target) === true &&
                (from?.segments[0] !== 'wiring' || directWiring);

            if (ownContext) {
                if (
                    targetContext &&
                    targetContext !== ownContext &&
                    !crossContextAllowed
                ) {
                    report(
                        'context-isolation',
                        `[${ownContext}] imports another context:`,
                        imported
                    );
                }
            } else if (inside(sharedFolder, file)) {
                const allowed =
                    !to ||
                    to.owner === 'shared-kernel' ||
                    (to.segments[0] === 'domain' &&
                        to.segments[1] === 'errors') ||
                    (file === inMemoryDbFile &&
                        isDomainModel(to.segments, target));
                if (!allowed) {
                    report(
                        'shared-kernel',
                        '[shared-kernel] imports a bounded context outside its domain/errors (and domain models for the in-memory DB):',
                        imported
                    );
                }
            } else if (
                frontend &&
                (inside(frontend.uiKit, file) || inside(frontend.hooks, file))
            ) {
                const [area] = inside(frontend.folder, target) ?? [];
                const inUiKit = inside(frontend.uiKit, file);
                const forbidden = inUiKit
                    ? ['widgets', 'pages']
                    : ['ui-kit', 'widgets', 'pages'];
                if (targetContext || forbidden.includes(area)) {
                    report(
                        frontend.check,
                        inUiKit
                            ? `[${frontend.label}/ui-kit] imports a bounded context, widget or page:`
                            : frontend.hooksLabel,
                        imported
                    );
                }
            } else if (
                frontend &&
                targetContext &&
                !(
                    imported.typeOnly &&
                    to?.segments[0] === 'presentation' &&
                    to.segments[1] === 'rest'
                )
            ) {
                report(
                    frontend.check,
                    `[${frontend.label}] imports a context other than \`import type\` from presentation/rest:`,
                    imported
                );
            }

            const ownWidget = widgetOf(file);
            const targetWidget = widgetOf(target);
            const inWidgetUI =
                ownWidget !== undefined &&
                inside(ownWidget, file)?.[0] === 'ui';

            if (
                frontend &&
                (inside(frontend.dataLayer, target) ||
                    inside(sharedDataLayer, target))
            ) {
                const importer = inside(frontend.uiKit, file)
                    ? 'UI-kit'
                    : inside(frontend.hooks, file)
                      ? frontend.sharedLogicName
                      : inside(frontend.pages, file)
                        ? 'a page'
                        : inWidgetUI
                          ? "a widget's ui/"
                          : undefined;
                if (importer) {
                    report(
                        frontend.check,
                        `[${frontend.label}] ${importer} imports the data layer (the API client and its hooks belong to widget logic):`,
                        imported
                    );
                }
            }

            if (
                frontend?.widgetLogic &&
                inWidgetUI &&
                ownWidget &&
                inside(ownWidget, target)?.[0] === frontend.widgetLogic
            ) {
                report(
                    frontend.check,
                    `[${frontend.label}/widgets] a widget's ui/ imports its ${frontend.widgetLogic}/ (the UI gets everything through props):`,
                    imported
                );
            }

            if (
                frontend &&
                inside(frontend.pages, file) &&
                targetWidget &&
                target !== targetWidget &&
                !/^index(\.(c|m)?[jt]sx?)?$/.test(
                    path.relative(targetWidget, target)
                )
            ) {
                report(
                    frontend.check,
                    `[${frontend.label}/pages] a page imports a widget's internals rather than its index.ts:`,
                    imported
                );
            }

            if (
                frontend &&
                ownWidget &&
                targetWidget &&
                targetWidget !== ownWidget
            ) {
                report(
                    frontend.check,
                    `[${frontend.label}/widgets] a widget imports another widget:`,
                    imported
                );
            }

            if (!from || !to) {
                continue;
            }
            if (crossContextAllowed) {
                continue;
            }
            if (isSpec(file)) {
                continue;
            }
            const helperRule = helperImportRule(
                from.segments,
                to.segments,
                imported.typeOnly
            );
            if (helperRule) {
                report('layers', `[${from.owner}] ${helperRule}`, imported);
            }
            /**
             * Between module files the dependency rules decide which kinds
             * meet; the layers decide the rest, and that only
             * infrastructure and wiring see implementations.
             */
            const fromKind = fileModuleKind(from.segments);
            const toKind = fileModuleKind(to.segments);
            if (fromKind && toKind) {
                if (
                    !rules[fromKind].has(toKind) &&
                    !(
                        fromKind === toKind &&
                        isOwnContract(file, target, to.segments)
                    ) &&
                    !inSameModule(from.segments, to.segments)
                ) {
                    report(
                        'dependencies',
                        `[${from.owner}] ${fromKind} may not use ${toKind} (dependency rules):`,
                        imported
                    );
                }
                if (to.segments[0] !== 'infrastructure') {
                    continue;
                }
            }
            const layerRule = layerImportRules[from.segments[0]];
            if (layerRule && !layerRule.allows(to.segments)) {
                report('layers', `[${from.owner}] ${layerRule.rule}`, imported);
            }
        }
    }
    return violations;
};

/**
 * Checks each wired dependency against the rules the CLI offers
 * dependencies by.
 */
const wiringViolations = (
    projectRoot: string,
    rootFolder: string,
    rules: DependencyRules
) => {
    const root = path.resolve(projectRoot, rootFolder);
    const sharedFolder = path.join(root, 'shared-kernel');
    const contextsFolder = path.join(root, 'bounded-contexts');
    const sharedModules = findWiredModules(sharedFolder);
    const owners = [
        { name: 'shared-kernel', modules: sharedModules },
        ...boundedContextNames(contextsFolder).map((name) => ({
            name,
            modules: findWiredModules(boundedContextPath(contextsFolder, name))
        }))
    ];
    const violations: Violation[] = [];

    const allModules = new Map(
        owners
            .flatMap(({ modules }) => modules)
            .map((module) => [module.wireFile, module])
    );
    const aliases = readAliases(projectRoot);

    for (const { name, modules } of owners) {
        const visible = new Map<string, WiredModule>(
            [...sharedModules, ...modules].map((x) => [x.wireName, x])
        );
        for (const consumer of modules) {
            const source = fs.readFileSync(consumer.wireFile, 'utf8');
            const imported = namedImportFiles(
                source,
                consumer.wireFile,
                (specifier, file) => resolveSpecifier(specifier, file, aliases)
            );
            for (const implementation of consumer.implementations) {
                let dependencies: string[];
                try {
                    dependencies = wiredDependencyNames(
                        source,
                        implementation.className
                    );
                } catch {
                    continue;
                }
                const listStart = source.search(
                    new RegExp(`wireClass\\(\\s*${implementation.className}\\b`)
                );
                for (const dependency of dependencies) {
                    const target = imported.get(dependency);
                    // Barrels and unresolved files fall back to the wire name.
                    const candidate =
                        (target ? allModules.get(target) : undefined) ??
                        visible.get(dependency);
                    if (
                        !candidate ||
                        canDependOn(consumer, candidate, rules, implementation)
                    ) {
                        continue;
                    }
                    const index = source.indexOf(dependency, listStart);
                    violations.push({
                        check: 'dependencies',
                        rule: `[${name}] wiring: a dependency the dependency rules don't allow:`,
                        file: consumer.wireFile,
                        line: lineAt(source, index),
                        text: `${implementation.className} (${moduleKindOf(consumer) ?? consumer.kind}) ← ${candidate.typeName} (${moduleKindOf(candidate) ?? candidate.kind})`
                    });
                }
            }
        }
    }
    return violations;
};

/**
 * Domain and application code reads what the environment provides (the
 * time, the configuration) through ports, never directly.
 */
const directReadChecks = [
    {
        check: 'clock',
        pattern: /\bnew\s+Date\s*\(\s*\)|\bDate\.now\s*\(/g,
        rule: 'domain or application reads the current time directly (use the clock port):'
    },
    {
        check: 'config',
        pattern:
            /\bprocess\s*\??\.\s*env\b|\bprocess\s*\[\s*(['"`])env\1\s*\]|\bimport\.meta\.env\b/g,
        rule: 'domain or application reads environment variables directly (use the config port):'
    }
] as const satisfies {
    check: LintCheck;
    pattern: RegExp;
    rule: string;
}[];

const directReadViolations = (projectRoot: string, rootFolder: string) => {
    const root = path.resolve(projectRoot, rootFolder);
    const folders = [
        path.join(root, 'shared-kernel'),
        ...boundedContextNames(path.join(root, 'bounded-contexts')).map(
            (name) =>
                boundedContextPath(path.join(root, 'bounded-contexts'), name)
        )
    ].flatMap((folder) => [
        path.join(folder, 'domain'),
        path.join(folder, 'application')
    ]);

    return folders
        .flatMap(sourceFiles)
        .filter((file) => !isSpec(file))
        .flatMap((file) => {
            const source = fs.readFileSync(file, 'utf8');
            return directReadChecks.flatMap(({ check, pattern, rule }) =>
                [...source.matchAll(pattern)].map(
                    (match): Violation => ({
                        check,
                        rule,
                        file,
                        line: lineAt(source, match.index),
                        text: match[0]
                    })
                )
            );
        });
};

/**
 * Modules lying outside a folder of their own. `df-scaffold` and
 * `df-refactor` stop in a project that has one.
 */
const moduleFolderViolations = (projectRoot: string, rootFolder: string) =>
    ownerPaths(path.resolve(projectRoot, rootFolder)).flatMap((owner) =>
        flatModules(owner).map(
            ({ kind, name }): Violation => ({
                check: 'module-folders',
                rule: 'a module outside its own folder (run npx df-upgrade to move it):',
                file: path.join(
                    owner,
                    path.dirname(moduleFolder(kind, name)),
                    `${name}${folderedKinds[kind].suffix}.ts`
                ),
                line: 1,
                text: `belongs in ${moduleFolder(kind, name)}/`
            })
        )
    );

export type LintOptions = {
    rules?: DependencyRules;
    /**
     * Checks turned off with `false`; the others run.
     */
    checks?: Partial<Record<LintCheck, boolean>>;
};

export const lintProject = (
    projectRoot: string,
    rootFolder: string,
    { rules = defaultDependencyRules, checks = {} }: LintOptions = {}
) =>
    [
        ...importViolations(projectRoot, rootFolder, rules),
        ...wiringViolations(projectRoot, rootFolder, rules),
        ...directReadViolations(projectRoot, rootFolder),
        ...moduleFolderViolations(projectRoot, rootFolder)
    ].filter((x) => checks[x.check] !== false);

/**
 * Violations grouped under their rules, with paths from the project root.
 */
export const formatViolations = (
    violations: Violation[],
    projectRoot: string
) => {
    const groups = new Map<string, string[]>();
    for (const { rule, file, line, text } of violations) {
        groups.set(rule, [
            ...(groups.get(rule) ?? []),
            `  ${path.relative(projectRoot, file)}:${line}: ${text}`
        ]);
    }
    return [...groups]
        .map(([rule, lines]) => [rule, ...lines].join('\n'))
        .join('\n\n');
};
