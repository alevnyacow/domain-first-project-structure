import fs from 'node:fs';
import path from 'node:path';
import { unitId } from './agent-identifiers';
import {
    type BackendUnit,
    findBackendUnits,
    integrationSpecsFolder,
    kindLayouts
} from './backend-module-move';
import { ConfigFile } from './config-file';
import { crossContextImplementation } from './context-dependencies';
import { File } from './file-system';
import { implementationWireName } from './implementations';
import { inMemoryImplementationType } from './in-memory-db';
import { ownerPaths } from './module-layout';
import { type Alias, readAliases, resolveSpecifier } from './project-lint';
import { ProjectRoot } from './project-root';
import {
    isRestAdapterOutdated,
    restAdapterWireFile
} from './rest-adapter-wire';
import {
    endpointId,
    endpointLayout,
    endpointTitle,
    findRestEndpoints
} from './rest-endpoints';
import { UnknownFormatNaming } from './unknown-format-naming';
import { envBranches } from './wire-branches';
import {
    codeOnly,
    findWiredModules,
    implementationType,
    namedImportFiles,
    readWiredModule,
    relativeImport,
    typeImportTarget,
    type WiredModule,
    wireBranches,
    wiredDependencyNames
} from './wiring';

/** A module that can have a spec next to it. */
export type SpecTarget = {
    /** The unit ID; `repository:order` for the repository of an aggregate. */
    id: string;
    /** Title of its group in menus. */
    group: string;
    /** `order-line (order)` for an entity of an aggregate. */
    label: string;
    /** What the spec describes: `orders query`. */
    subject: string;
    todo: string;
    className: string;
    classFile: string;
    specFile: string;
    module?: WiredModule;
    /** Works with real infrastructure whatever the environment is. */
    infrastructure: boolean;
    endpoint?: EndpointWiring;
    /** Why no spec can be generated for it. */
    unavailable?: string;
};

/** The endpoint's wire, with the handler its spec replaces. */
type EndpointWiring = {
    /** Wires in the order of the constructor. */
    dependencies: { wireName: string; importLine?: string }[];
    handlerWire: string;
    handler: WiredModule;
    /** Names of the path parameters: `id` of `:id`. */
    pathParameters: string[];
};

const todos: Partial<Record<BackendUnit['kind'], string>> = {
    aggregate: 'follows its business rules',
    entity: 'follows its business rules',
    'value-object': 'follows its business rules',
    'domain-service': 'follows its business rules',
    'use-case': 'handles its scenarios',
    'infrastructure-service': 'works against the infrastructure'
};

/** What follows the name in the title of a spec. */
const subjects: Partial<Record<BackendUnit['kind'], string>> = {
    command: ' command',
    query: ' query',
    'use-case': ' use case'
};

const inMemoryDbName = 'in-memory-db';

const specOf = (file: string) => file.replace(/\.ts$/, '.spec.ts');

/**
 * Everything in a context or the Shared Kernel a spec can be added to. The
 * contracts (repositories, commands, queries, ports) are abstract, so they
 * need their wire.
 */
export const findSpecTargets = (ownerPath: string): SpecTarget[] => [
    ...findUnitTargets(ownerPath),
    ...findEndpointTargets(ownerPath)
];

const findUnitTargets = (ownerPath: string): SpecTarget[] =>
    findBackendUnits(ownerPath).flatMap((unit): SpecTarget[] => {
        const layout = kindLayouts[unit.kind];
        const files = layout.files(unit, []);
        const naming = new UnknownFormatNaming(unit.name);
        const wire = files.find((file) => file.startsWith('wiring/'));
        const wireFile = wire && path.join(ownerPath, wire);
        const module =
            wireFile && fs.existsSync(wireFile)
                ? readWiredModule(wireFile, ownerPath)
                : undefined;
        const target = (
            file: string,
            overrides: Partial<SpecTarget> = {}
        ): SpecTarget => ({
            id: unitId(unit),
            group: layout.title,
            label: unit.aggregate
                ? `${unit.name} (${unit.aggregate})`
                : unit.name,
            subject: `${naming.withSpaces}${subjects[unit.kind] ?? ''}`,
            todo: todos[unit.kind] ?? 'keeps its contract',
            className: layout.core(naming.ClassName),
            classFile: path.join(ownerPath, file),
            specFile: path.join(ownerPath, specOf(file)),
            module,
            infrastructure: unit.kind === 'infrastructure-service',
            ...overrides
        });

        switch (unit.kind) {
            case 'aggregate': {
                const repository = `${layout.folder?.(unit.name)}/${unit.name}-repository.ts`;
                return [
                    target(files[0], {
                        className: naming.ClassName,
                        module: undefined
                    }),
                    ...(module &&
                    fs.existsSync(path.join(ownerPath, repository))
                        ? [
                              target(repository, {
                                  id: `repository:${unit.name}`,
                                  group: 'Repositories',
                                  subject: `${naming.withSpaces} repository`,
                                  todo: 'keeps its contract'
                              })
                          ]
                        : [])
                ];
            }
            case 'command':
            case 'query':
            case 'port':
                return module ? [target(files[0])] : [];
            case 'infrastructure-service':
                return unit.name === inMemoryDbName ? [] : [target(files[0])];
            default:
                return [target(files[0])];
        }
    });

const handlerKinds = ['queries', 'commands', 'use-cases'];

/** Why no endpoint of the project can have a spec, if none can. */
const endpointsUnavailable = () => {
    const { domainFirstPackages, testingLibrary } = ConfigFile.backend;
    if (testingLibrary && !mockFunctions[testingLibrary])
        return `specs of endpoints support only ${Object.keys(mockFunctions).join(', ')}`;
    if (!domainFirstPackages.includes('@domain-first/wire'))
        return 'specs of endpoints need @domain-first/wire';
    if (!domainFirstPackages.includes('@domain-first/handlers'))
        return 'specs of endpoints need @domain-first/handlers';
    if (!envBranches().test)
        return 'envBranches has no test branch to use mockAdapter in';
    if (isRestAdapterOutdated())
        return 'the endpoint generator does not get its adapter through its wire: run df-upgrade';
    return undefined;
};

const readEndpointWiring = (
    { className, wireFile }: { className: string; wireFile: string },
    specFile: string,
    { modules, aliases }: WiringContext
): Omit<EndpointWiring, 'pathParameters'> | string => {
    const file = new File(wireFile);
    if (!file.exists) return 'it has no wire';
    const imported = namedImportFiles(file.data, wireFile, (specifier, from) =>
        resolveSpecifier(specifier, from, aliases)
    );
    let names: string[];
    try {
        names = wiredDependencyNames(file.data, className);
    } catch {
        return `its wire is not wireClass(${className}, [...])`;
    }
    if (names.some((name) => !imported.has(name)))
        return 'its wire has dependencies that are not imported by name';
    const handlerWire = names.find((name) =>
        handlerKinds.includes(modules.get(imported.get(name)!)?.kind ?? '')
    );
    const handler = handlerWire && modules.get(imported.get(handlerWire)!);
    if (!handler) return 'it has no query, command or use case in its wire yet';
    if (
        !['inputSchema', 'outputSchema'].every((schema) =>
            new RegExp(`\\bstatic\\s+(?:readonly\\s+)?${schema}\\b`).test(
                codeOnly(new File(handler.typeFile).data)
            )
        )
    )
        return `${handler.typeName} has no static inputSchema and outputSchema`;
    const importedName = (name: string) =>
        [...file.data.matchAll(/import\s*\{([^}]*)\}\s*from/g)]
            .flatMap(([, list]) => list.split(','))
            .map((item) => item.trim())
            .find((item) => item.split(/\s+as\s+/).at(-1) === name) ?? name;
    return {
        handler,
        handlerWire,
        dependencies: names.map((wireName) => ({
            wireName,
            importLine: `import { ${importedName(wireName)} } from '${relativeImport(specFile, imported.get(wireName)!)}'`
        }))
    };
};

const findEndpointTargets = (ownerPath: string): SpecTarget[] => {
    const endpoints = findRestEndpoints(ownerPath);
    if (!endpoints.length) return [];
    const unavailable = endpointsUnavailable();
    const context = unavailable ? undefined : readWiringContext();
    return endpoints.map((endpoint) => {
        const layout = endpointLayout(ownerPath, endpoint);
        const title = endpointTitle(ownerPath, endpoint);
        const specFile = specOf(layout.endpointFile);
        const wiring = context
            ? readEndpointWiring(layout, specFile, context)
            : unavailable!;
        return {
            id: endpointId(endpoint),
            group: 'REST endpoints',
            label: title,
            subject: title,
            todo: '',
            className: layout.className,
            classFile: layout.endpointFile,
            specFile,
            infrastructure: false,
            ...(typeof wiring === 'string'
                ? { unavailable: wiring }
                : {
                      endpoint: {
                          ...wiring,
                          pathParameters: layout.routePath
                              .filter((segment) => segment.startsWith(':'))
                              .map((segment) => segment.slice(1))
                      }
                  })
        };
    });
};

type WiringContext = {
    modules: Map<string, WiredModule>;
    aliases: Alias[];
};

const rootFolderPath = () =>
    path.join(
        new ProjectRoot().path,
        ConfigFile.Instance.data.project.rootFolder
    );

/** Wired modules of the whole project: a dependency can be anywhere. */
export const readWiringContext = (): WiringContext => ({
    modules: new Map(
        ownerPaths(rootFolderPath())
            .flatMap(findWiredModules)
            .map((module) => [module.wireFile, module])
    ),
    aliases: readAliases(new ProjectRoot().path)
});

/** Labels whose behavior in the test environment is known by the CLI. */
const systemLabels = [inMemoryImplementationType, crossContextImplementation];

const branchesOf = (module: WiredModule) => {
    try {
        return wireBranches(new File(module.wireFile).data, module.wireName);
    } catch {
        return undefined;
    }
};

const implementationIn = (module: WiredModule, wire: string | undefined) =>
    module.implementations.find((implementation) => {
        const label = implementationType(module, implementation);
        return label !== undefined && implementationWireName(label) === wire;
    });

/**
 * The contract that gets its primary implementation in the test
 * environment, the module itself or anything it is wired with. Its spec
 * would reach real infrastructure there. Undefined when there is none.
 */
export const contractWithoutTestImplementation = (
    module: WiredModule,
    context: WiringContext,
    seen = new Set<string>()
): WiredModule | undefined => {
    if (seen.has(module.wireFile)) return undefined;
    seen.add(module.wireFile);

    let implementation = module.implementations[0];
    if (module.branched) {
        const branches = branchesOf(module);
        // Written by hand in another shape: nothing to tell
        if (!branches) return undefined;
        const { test } = envBranches();
        const testWire = test && branches.get(test);
        const chosen = implementationIn(module, testWire);
        const label = chosen && implementationType(module, chosen);
        const primaryWires = [...branches]
            .filter(([branch]) => branch !== test)
            .map(([, wire]) => wire);
        if (
            !testWire ||
            (primaryWires.includes(testWire) &&
                !(label && systemLabels.includes(label)))
        )
            return module;
        if (!chosen) return undefined;
        implementation = chosen;
    }

    const source = new File(module.wireFile).data;
    const imported = namedImportFiles(
        source,
        module.wireFile,
        (specifier, file) => resolveSpecifier(specifier, file, context.aliases)
    );
    let dependencies: string[];
    try {
        dependencies = wiredDependencyNames(source, implementation.className);
    } catch {
        return undefined;
    }
    for (const name of dependencies) {
        const dependency = context.modules.get(imported.get(name) ?? '');
        const found =
            dependency &&
            contractWithoutTestImplementation(dependency, context, seen);
        if (found) return found;
    }
    return undefined;
};

/** Why the spec can't run in the test environment, if it can't. */
export const developmentOnlyReason = (
    { module, infrastructure }: SpecTarget,
    context: WiringContext
) => {
    if (infrastructure) return 'it works with real infrastructure';
    const contract =
        module && contractWithoutTestImplementation(module, context);
    return contract && `${contract.typeName} has no test implementation`;
};

/** The contract keeps its data in memory in the development environment. */
export const isInMemoryInDevelopment = ({ module }: SpecTarget) => {
    if (!module?.branched || envBranches().custom) return false;
    const implementation = implementationIn(
        module,
        branchesOf(module)?.get('development')
    );
    return (
        !!implementation &&
        implementationType(module, implementation) ===
            inMemoryImplementationType
    );
};

const escaped = (value: string) => value.replace(/'/g, "\\'");

/**
 * `.of({})` and `new X()` work only while the class is as generated: later
 * the spec can't guess its data.
 */
const creation = ({ className, classFile, module }: SpecTarget) => {
    if (module)
        return {
            title: 'can be wired',
            imports: `import type { ${className} } from './${path.basename(classFile, '.ts')}'
import { ${module.wireName} } from '${relativeImport(specOf(classFile), module.wireFile)}'`,
            created: `${module.wireName}()`
        };
    const source = new File(classFile).data;
    const imports = `import { ${className} } from './${path.basename(classFile, '.ts')}'`;
    if (
        new RegExp(
            `class\\s+${className}\\s+extends\\s+domainType\\(\\s*\\)`
        ).test(source)
    )
        return {
            title: 'can be instantiated via of',
            imports,
            created: `${className}.of({})`
        };
    if (
        new RegExp(`class\\s+${className}\\s*\\{`).test(source) &&
        !/\bconstructor\s*\(\s*[^)\s]/.test(source)
    )
        return {
            title: 'can be created',
            imports,
            created: `new ${className}()`
        };
    return { title: 'is defined', imports };
};

/** Names a variable of a spec can't have: a `Package` or a `Test` entity. */
export const takenNames = new Set(
    'await break case catch class const continue debugger default delete do else enum export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield beforeEach describe expect test'.split(
        ' '
    )
);

/** `OrdersQuery` → `ordersQuery`. */
const variableOf = (className: string) => {
    const name =
        className.substring(0, 1).toLowerCase() + className.substring(1);
    return takenNames.has(name) ? `${name}Instance` : name;
};

/** Vitest skips by a condition itself; the ternary works everywhere. */
const describeOutsideTest = (testingLibrary: string) =>
    testingLibrary === 'vitest'
        ? "describe.runIf(process.env.NODE_ENV !== 'test')"
        : "(process.env.NODE_ENV === 'test' ? describe.skip : describe)";

/** How a mock function is made in the libraries specs of endpoints support. */
const mockFunctions: Record<string, { name: string; create: string }> = {
    vitest: { name: 'vi', create: 'vi.fn()' },
    '@rstest/core': { name: 'rstest', create: 'rstest.fn()' },
    '@jest/globals': {
        name: 'jest',
        create: 'jest.fn<(input: any) => Promise<any>>()'
    }
};

/**
 * The endpoint with its real generator and wire, and with the logic of its
 * handler replaced: the spec is about what reaches the handler and how its
 * result is answered.
 */
const renderEndpointSpec = (
    { className, classFile, specFile, subject }: SpecTarget,
    { dependencies, handler, handlerWire, pathParameters }: EndpointWiring,
    testingLibrary: string
) => {
    const mock = mockFunctions[testingLibrary];
    const { typeName } = handler;
    const pathParams = pathParameters.map((name) => `${name}: '1'`).join(', ');
    return `
import { defineHandler } from '@domain-first/handlers'
import type { MockRestAdapterInput, MockRestAdapterOutput } from '@domain-first/handlers-rest'
import { wireClass, wireValue } from '@domain-first/wire'
import { beforeEach, describe, expect, test, ${mock.name} } from '${testingLibrary}'
import { ${typeName} } from '${relativeImport(specFile, typeImportTarget(specFile, handler))}'
${dependencies.map(({ importLine }) => importLine).join('\n')}
import { ${className} } from './${path.basename(classFile, '.ts')}'

type Input = Parameters<${typeName}['handle']>[0]
type Output = Awaited<ReturnType<${typeName}['handle']>>

/** A request the endpoint accepts: { pathParams, queryParams, headers, cookies, body }. */
const acceptableRequest: MockRestAdapterInput = {${pathParams ? ` pathParams: { ${pathParams} } ` : ''}}

/** What the endpoint gets → what ${typeName} is called with. */
const inputs: [request: MockRestAdapterInput, input: Input][] = [
    // [acceptableRequest, { ... }]
]

/** Requests refused before ${typeName} is called, by validation or guards → what the endpoint answers. */
const rejections: [request: MockRestAdapterInput, response: Partial<MockRestAdapterOutput>][] = [
    // [{ ...acceptableRequest, body: {} }, { statusCode: 400 }]
]

/** What ${typeName} returns → what the endpoint answers to \`acceptableRequest\`. */
const responses: [output: Output, response: Partial<MockRestAdapterOutput>][] = [
    // [{ success: true, result: { ... } }, { statusCode: 200, body: { ... } }],
    // [{ success: false, error: new Error() }, { statusCode: 500 }]
]

// Stands in for the logic of ${typeName}
const handle = ${mock.create}

const handler = Object.assign(${handlerWire}(), {
    handle: defineHandler({
        inputSchema: ${typeName}.inputSchema,
        outputSchema: ${typeName}.outputSchema,
        handler: handle
    })
})

const wireEndpoint = wireClass(${className}, [
${dependencies.map(({ wireName }) => `    ${wireName === handlerWire ? 'wireValue(handler)' : wireName}`).join(',\n')}
])

let endpoint: ${className}

beforeEach(() => {
    handle.mockReset()
    endpoint = wireEndpoint()
})

describe('${escaped(subject)}', () => {
    test('can be wired', () => {
        expect(endpoint).toBeDefined()
    })

    test.each(inputs)('inputs %#', async (request, input) => {
        await endpoint.handle(request)

        expect(handle).toHaveBeenCalledWith(input)
    })

    test.each(rejections)('rejections %#', async (request, response) => {
        expect(await endpoint.handle(request)).toMatchObject(response)
        expect(handle).not.toHaveBeenCalled()
    })

    test.each(responses)('responses %#', async (output, response) => {
        handle.mockImplementation(async () => {
            if (output.success) return output.result
            throw output.error
        })

        expect(await endpoint.handle(acceptableRequest)).toMatchObject(response)
    })
})
`.trimStart();
};

export const renderSpec = (
    target: SpecTarget,
    testingLibrary: string,
    developmentOnly?: string
) => {
    if (target.endpoint)
        return renderEndpointSpec(target, target.endpoint, testingLibrary);
    const { title, imports, created } = creation(target);
    const variable = variableOf(target.className);
    const setup = created
        ? `let ${variable}: ${target.className}

beforeEach(() => {
    ${variable} = ${created}
})

`
        : '';
    return `
import { ${created ? 'beforeEach, ' : ''}describe, expect, test } from '${testingLibrary}'
${imports}

${setup}${
    developmentOnly
        ? `// Skipped in the test environment: ${developmentOnly}\n${describeOutsideTest(testingLibrary)}`
        : 'describe'
}('${escaped(target.subject)}', () => {
    test('${title}', () => {
        expect(${created ? variable : target.className}).toBeDefined()
    })

    test.todo('${target.todo}')
})
`.trimStart();
};

/** `handlers-next` imports `next/headers`, which only a bundler resolves. */
export const needsInlineHandlersNext = () => {
    const root = new ProjectRoot().path;
    const config = new File(path.join(root, 'vitest.config.ts'));
    const wire = new File(
        restAdapterWireFile(path.join(rootFolderPath(), 'shared-kernel'))
    );
    const handlersNext = '@domain-first/handlers-next';
    return (
        config.exists &&
        wire.exists &&
        wire.data.includes(handlersNext) &&
        !config.data.includes(handlersNext)
    );
};

const integrationConfigFile = () =>
    new File(
        path.join(
            new ProjectRoot().path,
            integrationSpecsFolder,
            'vitest.config.ts'
        )
    );

/** Specs next to modules, as the integration config names them. */
export const sourceSpecPatterns = (rootFolder: string) => {
    const folder = rootFolder
        .split(/[\\/]/)
        .filter((segment) => segment && segment !== '.')
        .join('/');
    return ['bounded-contexts', 'shared-kernel'].map((part) =>
        [folder, part, '**/*.spec.ts'].filter(Boolean).join('/')
    );
};

/**
 * Specs of the domain model: it is pure, so the development environment
 * would only repeat the result. Repositories lie in the domain too, but
 * their specs need the database.
 */
const domainSpecSuffixes = [
    '.aggregate-root.spec.ts',
    '.entity.spec.ts',
    '.value-object.spec.ts',
    '-domain-service.spec.ts'
];

/**
 * Specs `test:integration` leaves to `npm test`: those of the domain model
 * and of REST endpoints, whose handlers are replaced.
 */
export const unitOnlySpecPatterns = [
    ...domainSpecSuffixes.map((suffix) => `**/*${suffix}`),
    '**/presentation/rest/**/*.spec.ts'
];

export const isUnitOnly = ({ specFile, endpoint }: SpecTarget) =>
    !!endpoint ||
    domainSpecSuffixes.some((suffix) => specFile.endsWith(suffix));

/**
 * Whether `test:integration` runs the specs next to modules: `missing`
 * without the Testcontainers integration, `outdated` when its config is of
 * an earlier version.
 */
export const integrationRun = (): 'ready' | 'missing' | 'outdated' => {
    const config = integrationConfigFile();
    if (!config.exists) return 'missing';
    return sourceSpecPatterns(
        ConfigFile.Instance.data.project.rootFolder
    ).every((pattern) => config.data.includes(pattern))
        ? 'ready'
        : 'outdated';
};
