import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import z from 'zod';
import { moduleId, unitId } from './agent-identifiers';
import {
    type AgentCommand,
    backendRefactorOperationNames,
    contextlessOperations,
    e2eTestOperation,
    requestSchemaFor
} from './agent-requests';
import { findBackendUnits } from './backend-module-move';
import { boundedContextNames } from './bounded-contexts';
import { ConfigFile } from './config-file';
import { hasNeighboringBoundedContext } from './context-dependencies';
import {
    discardPendingChanges,
    Folder,
    filesToOverwrite,
    pendingChanges
} from './file-system';
import { frontendOperations } from './frontend-modules';
import {
    implementationKinds,
    savedImplementations
} from './implementation-choices';
import { findContracts } from './implementations';
import {
    assertAnswersConsumed,
    RequestError,
    runWithAnswers
} from './interaction';
import { assertModuleFolders } from './module-layout';
import {
    developmentOnlyReason,
    findSpecTargets,
    readWiringContext
} from './module-specs';
import { frameworkTitles } from './page-router';
import { ProjectRoot } from './project-root';
import {
    type FrontendFramework,
    findReactModules,
    frontendKindTitles,
    type ReactModuleKind
} from './react-module-move';
import { findRestEndpointGenerator } from './rest-endpoint-generator-files';
import {
    endpointId,
    endpointLayout,
    endpointTitle,
    findRestEndpoints
} from './rest-endpoints';
import { restControllers, rootControllerFolder } from './rest-layout';
import { savePendingChanges } from './save-pending-changes';
import { systemImplementationChoices } from './system-implementations';
import { findFixtures } from './test-fixtures';
import {
    addE2eTestUseCase,
    addFixtureToTestUseCase,
    addIntegration,
    addTestFixtureUseCase,
    addTestsUseCase,
    deleteBackendUnitUseCase,
    helperImplementationTypes,
    moveBackendUnitUseCase,
    scaffoldNewAggregateUseCase,
    scaffoldNewApplicationPort,
    scaffoldNewApplicationService,
    scaffoldNewBoundedContextUseCase,
    scaffoldNewCommand,
    scaffoldNewDomainObject,
    scaffoldNewDomainService,
    scaffoldNewErrorUseCase,
    scaffoldNewHandlersRestEndpoint,
    scaffoldNewImplementation,
    scaffoldNewInfrastructureHelper,
    scaffoldNewInfrastructureService,
    scaffoldNewPresentationService,
    scaffoldNewQuery,
    scaffoldNewUseCase,
    testCoverageUseCase,
    wireDependency
} from './use-cases';
import { integrationDescriptions } from './use-cases/add-integration';
import { rootControllerChoice } from './use-cases/prompt-endpoint-place';
import { availableDependencies, findWiredModules } from './wiring';

/**
 * Version of the JSON protocol, raised when a change breaks its clients.
 * 2: fields of integration specs are gone, `integrationSpecs` of the
 * inventory is replaced by `tests`.
 */
const schemaVersion = 2;

export type AgentRequest = {
    operation: string;
    context?: string;
    name?: string;
    module?: string;
    aggregate?: string;
    namespace?: string;
    targetContext?: string;
    controller?: string;
    withRepository?: boolean;
    dryRun?: boolean;
    overwrite?: boolean;
    dependencies?: Record<string, string[]>;
    scriptConflicts?: Record<string, string>;
    scriptNames?: Record<string, string>;
    [key: string]: unknown;
};
const requireProject = () => {
    try {
        return new ProjectRoot().path;
    } catch {
        throw new RequestError(
            'PROJECT_NOT_FOUND',
            'Run inside a project with package.json.'
        );
    }
};
const ownerFolders = (root: string) => {
    const source = new Folder(root).subitem([
        ConfigFile.Instance.data.project.rootFolder
    ]);
    return [
        { name: 'shared-kernel', folder: source.subitem(['shared-kernel']) },
        ...boundedContextNames(source.subitem(['bounded-contexts']).path).map(
            (name) => ({
                name,
                folder: source.subitem(['bounded-contexts', ...name.split('/')])
            })
        )
    ];
};
const ownerFor = (context: string) => {
    const owner = ownerFolders(requireProject()).find(
        (owner) => owner.name === context
    );
    if (!owner)
        throw new RequestError(
            'CONTEXT_NOT_FOUND',
            `Unknown context: ${context}.`,
            { context }
        );
    return owner.folder;
};
const frontendFrameworkOf = (
    command: AgentCommand
): FrontendFramework | undefined =>
    command === 'df-react'
        ? 'react'
        : command === 'df-svelte'
          ? 'svelte'
          : undefined;
const frontendModules = (
    root: string,
    rootFolder: string,
    framework: FrontendFramework
) =>
    (['page', 'widget', 'ui-kit', 'hook'] as const).flatMap((kind) =>
        findReactModules(
            path.join(root, rootFolder, 'presentation', framework),
            kind,
            framework
        ).map((module) => ({
            // Svelte has shared models where React has shared hooks
            kind: framework === 'svelte' && kind === 'hook' ? 'model' : kind,
            name: module.name,
            file: path.relative(root, module.path).split(path.sep).join('/')
        }))
    );
/** The frontend of a usable config: a project has one at most. */
const configuredFrontend = (): FrontendFramework | undefined => {
    try {
        if (!ConfigFile.exists || ConfigFile.outdated) return undefined;
        const frontend = ConfigFile.Instance.data.frontend;
        return frontend?.svelte
            ? 'svelte'
            : frontend?.react
              ? 'react'
              : undefined;
    } catch {
        return undefined;
    }
};
/** df-refactor operations on backend modules; the rest are frontend ones. */
const isBackendRequest = (command: AgentCommand, request: AgentRequest) =>
    command === 'df-scaffold' ||
    (command === 'df-refactor' &&
        backendRefactorOperationNames.includes(request.operation));
/** The frontend framework a request works on, if it is a frontend one. */
const frontendOf = (
    command: AgentCommand,
    request: AgentRequest
): FrontendFramework | undefined =>
    command === 'df-refactor'
        ? isBackendRequest(command, request) ||
          request.operation === e2eTestOperation
            ? undefined
            : (configuredFrontend() ?? 'react')
        : frontendFrameworkOf(command);
const precondition = (command: AgentCommand, request: AgentRequest) => {
    requireProject();
    if (!ConfigFile.exists)
        throw new RequestError(
            'CONFIG_NOT_FOUND',
            'Ask the project owner to run df-init.'
        );
    if (ConfigFile.outdated)
        throw new RequestError(
            'CONFIG_OUTDATED',
            'The config has the format of an earlier major version: ask the project owner to run df-upgrade.'
        );
    if (isBackendRequest(command, request) && !ConfigFile.Instance.data.backend)
        throw new RequestError(
            'BACKEND_NOT_CONFIGURED',
            'Ask the project owner to run df-init --section backend.'
        );
    if (isBackendRequest(command, request))
        assertModuleFolders(
            path.join(
                requireProject(),
                ConfigFile.Instance.data.project.rootFolder
            )
        );
    const framework = frontendOf(command, request);
    if (framework && !ConfigFile.Instance.data.frontend?.[framework])
        throw new RequestError(
            'FRONTEND_NOT_CONFIGURED',
            'Ask the project owner to run df-init --section frontend.'
        );
};

/** Schema and selectable IDs use the same scanners and dependency rules as the menus. */
export const describeAgentCommand = (command: AgentCommand) => {
    let root: string | undefined;
    try {
        root = new ProjectRoot().path;
    } catch {
        /* Describing the protocol needs no initialized project. */
    }
    const configStatus =
        !root || !ConfigFile.exists
            ? 'missing'
            : ConfigFile.outdated
              ? 'outdated'
              : 'current';
    const configured = configStatus === 'current';
    const config = configured ? ConfigFile.Instance.data : undefined;
    const owners = configured ? ownerFolders(root!) : [];
    const modules = owners.flatMap((owner) =>
        findWiredModules(owner.folder.path)
    );
    const relative = (file: string) =>
        path.relative(root!, file).split(path.sep).join('/');
    const wiring = config?.backend ? readWiringContext() : undefined;
    return {
        schemaVersion,
        command,
        requestSchema: z.toJSONSchema(
            requestSchemaFor(command, configuredFrontend())
        ),
        project: root
            ? {
                  root,
                  configured,
                  configStatus,
                  config,
                  contexts: owners.map((owner) => ({
                      name: owner.name,
                      units: findBackendUnits(owner.folder.path).map(
                          (unit) => ({
                              id: unitId(unit),
                              kind: unit.kind,
                              name: unit.name,
                              aggregate: unit.aggregate,
                              implementations: unit.labels
                          })
                      ),
                      endpoints: findRestEndpoints(owner.folder.path).map(
                          (endpoint) => ({
                              id: endpointId(endpoint),
                              route: endpointTitle(owner.folder.path, endpoint),
                              file: relative(
                                  endpointLayout(owner.folder.path, endpoint)
                                      .endpointFile
                              )
                          })
                      ),
                      contracts: findContracts(owner.folder.path).map(
                          (unit) => ({
                              id: unitId(unit),
                              kind: unit.kind,
                              implementations: unit.labels
                          })
                      ),
                      tests: wiring
                          ? findSpecTargets(owner.folder.path).map(
                                (target) => ({
                                    id: target.id,
                                    file: relative(target.specFile),
                                    exists: fs.existsSync(target.specFile),
                                    unavailable: target.unavailable,
                                    developmentOnly: Boolean(
                                        developmentOnlyReason(target, wiring)
                                    )
                                })
                            )
                          : [],
                      modules: findWiredModules(owner.folder.path).map(
                          (module) => ({
                              id: moduleId(module),
                              kind: module.kind,
                              file: relative(module.typeFile),
                              implementations: module.implementations.map(
                                  (implementation) => ({
                                      className: implementation.className,
                                      target: `${moduleId(module)}:${implementation.className}`,
                                      dependencies: availableDependencies(
                                          module,
                                          implementation,
                                          owner.name === 'shared-kernel'
                                              ? modules.filter((module) =>
                                                    moduleId(module).startsWith(
                                                        'shared-kernel:'
                                                    )
                                                )
                                              : modules
                                      ).map(moduleId)
                                  })
                              )
                          })
                      ),
                      implementationTypes: config?.backend
                          ? Object.fromEntries(
                                implementationKinds.map((kind) => [
                                    kind,
                                    {
                                        primary: savedImplementations(
                                            kind,
                                            'primary'
                                        ),
                                        test: savedImplementations(
                                            kind,
                                            'test'
                                        ),
                                        system: systemImplementationChoices(
                                            kind,
                                            owner.name !== 'shared-kernel' &&
                                                hasNeighboringBoundedContext(
                                                    owner.folder.path
                                                )
                                        )
                                    }
                                ])
                            )
                          : undefined
                  })),
                  fixtures: configured
                      ? findFixtures().map(({ name, file }) => ({
                            id: name,
                            file: relative(file)
                        }))
                      : [],
                  integrations: integrationDescriptionsSafe(configured),
                  reactModules: config?.frontend?.react
                      ? frontendModules(
                            root,
                            config.project.rootFolder,
                            'react'
                        )
                      : [],
                  svelteModules: config?.frontend?.svelte
                      ? frontendModules(
                            root,
                            config.project.rootFolder,
                            'svelte'
                        )
                      : []
              }
            : null
    };
};
const integrationDescriptionsSafe = (configured: boolean) =>
    configured ? integrationDescriptions() : [];

const answersFor = (
    command: AgentCommand,
    request: AgentRequest,
    owner?: Folder
) => {
    const answers: Record<string, unknown> = {};
    const defaults: Record<string, unknown> = {
        overwrite: request.overwrite ?? false,
        apply: true,
        withRepository: false,
        widgetType: 'with separated ui'
    };
    const ignored = new Set([
        'operation',
        'context',
        'overwrite',
        'dryRun',
        'dependencies',
        'scriptConflicts',
        'scriptNames',
        'namespace'
    ]);
    for (const [key, value] of Object.entries(request))
        if (!ignored.has(key)) answers[key] = value;
    for (const [implementation, ids] of Object.entries(
        request.dependencies ?? {}
    ))
        answers[`dependencies.${implementation}`] = ids;
    for (const [script, action] of Object.entries(
        request.scriptConflicts ?? {}
    ))
        answers[`scriptConflicts.${script}`] = {
            keep: 'Keep existing',
            replace: 'Replace',
            rename: 'Use another name'
        }[action];
    for (const [script, name] of Object.entries(request.scriptNames ?? {}))
        answers[`scriptNames.${script}`] = name;
    defaults.withTestImplementation = Boolean(request.testImplementation);
    if (request.operation === 'entity' || request.operation === 'value-object')
        defaults.aggregate = 'No aggregate';
    if (request.widgetType === 'separated')
        answers.widgetType = 'with separated ui';
    const selectController = (controller: string) => {
        delete answers.controller;
        if (controller === rootControllerFolder) {
            answers.controllerSelection = rootControllerChoice;
            return;
        }
        const existing = restControllers(owner!.path).includes(controller);
        answers.controllerSelection = existing ? controller : 'New controller';
        if (!existing) answers.controllerName = controller;
    };
    if (command === 'df-scaffold') {
        if (
            request.operation === 'error' ||
            request.operation === 'error-namespace'
        )
            defaults.errorAction =
                request.operation === 'error-namespace'
                    ? 'New namespace'
                    : request.namespace
                      ? `New error in namespace ${request.namespace}`
                      : 'New error without namespace';
        if (request.operation === 'endpoint') {
            selectController(request.controller ?? rootControllerFolder);
        }
    }
    if (command === 'df-refactor' && request.operation === 'move') {
        defaults.targetContext = request.context;
        if (request.module?.startsWith('endpoint:') && request.controller)
            selectController(request.controller);
    }
    return { answers, defaults };
};

const executeScaffold = async (request: AgentRequest, owner: Folder) => {
    if (
        request.context === 'shared-kernel' &&
        ['aggregate', 'use-case', 'command', 'query', 'endpoint'].includes(
            request.operation
        )
    )
        throw new RequestError(
            'OPERATION_NOT_AVAILABLE',
            'This operation requires a bounded context.'
        );
    if (
        request.operation === 'aggregate' &&
        !request.withRepository &&
        (request.implementation ||
            request.testImplementation ||
            request.dependencies)
    )
        throw new RequestError(
            'INVALID_REQUEST',
            'Repository options require withRepository: true.'
        );
    if (
        request.operation === 'error' &&
        request.namespace &&
        !owner
            .subitem(['domain', 'errors'])
            .content.fileNames.includes(request.namespace)
    )
        throw new RequestError(
            'TARGET_NOT_FOUND',
            `Unknown namespace: ${request.namespace}.`
        );
    if (
        request.operation === 'implementation' &&
        !findContracts(owner.path).length
    )
        throw new RequestError(
            'TARGET_NOT_FOUND',
            'No contracts in this context.'
        );
    if (request.operation === 'helper' && !helperImplementationTypes().length)
        throw new RequestError(
            'TARGET_NOT_FOUND',
            'No implementation types yet: add an implementation first.'
        );
    if (request.operation === 'endpoint') {
        if (
            !ConfigFile.backend.domainFirstPackages.includes(
                '@domain-first/handlers-rest'
            ) ||
            !findRestEndpointGenerator(
                path.join(
                    requireProject(),
                    ConfigFile.Instance.data.project.rootFolder,
                    'shared-kernel'
                )
            )
        )
            throw new RequestError(
                'REST_NOT_CONFIGURED',
                'Add the REST endpoint generator integration first.'
            );
    }
    if (
        (request.operation === 'entity' ||
            request.operation === 'value-object') &&
        request.aggregate &&
        !owner
            .subitem(['domain', 'aggregates'])
            .content.subfolderNames.includes(request.aggregate)
    )
        throw new RequestError(
            'TARGET_NOT_FOUND',
            `Unknown aggregate: ${request.aggregate}.`
        );
    const actions: Record<string, () => Promise<unknown>> = {
        aggregate: () => scaffoldNewAggregateUseCase(owner),
        entity: () => scaffoldNewDomainObject(owner, 'entity'),
        'value-object': () => scaffoldNewDomainObject(owner, 'value-object'),
        error: () => scaffoldNewErrorUseCase(owner),
        'error-namespace': () => scaffoldNewErrorUseCase(owner),
        'domain-service': () => scaffoldNewDomainService(owner),
        'application-service': () => scaffoldNewApplicationService(owner),
        'infrastructure-service': () => scaffoldNewInfrastructureService(owner),
        helper: () => scaffoldNewInfrastructureHelper(owner),
        'presentation-service': () => scaffoldNewPresentationService(owner),
        'use-case': () => scaffoldNewUseCase(owner),
        command: () => scaffoldNewCommand(owner),
        query: () => scaffoldNewQuery(owner),
        port: () => scaffoldNewApplicationPort(owner),
        implementation: () => scaffoldNewImplementation(owner),
        endpoint: () => scaffoldNewHandlersRestEndpoint(owner)
    };
    return actions[request.operation]();
};
const executeRefactor = async (request: AgentRequest, owner: Folder) => {
    if (
        (request.operation === 'move' || request.operation === 'delete') &&
        !findBackendUnits(owner.path).length &&
        !findRestEndpoints(owner.path).length
    )
        throw new RequestError(
            'TARGET_NOT_FOUND',
            'No modules in this context.'
        );
    if (
        request.operation === 'wire-dependency' &&
        (!ConfigFile.backend.domainFirstPackages.includes(
            '@domain-first/wire'
        ) ||
            !findWiredModules(owner.path).length)
    )
        throw new RequestError(
            'TARGET_NOT_FOUND',
            'No wired modules in this context.'
        );
    const actions: Record<string, () => Promise<unknown>> = {
        'wire-dependency': () => wireDependency(owner),
        'add-test': () => addTestsUseCase(owner),
        'add-fixture-to-test': () => addFixtureToTestUseCase(owner),
        'test-coverage': () => testCoverageUseCase(owner),
        move: () => moveBackendUnitUseCase(owner),
        delete: () => deleteBackendUnitUseCase(owner)
    };
    return actions[request.operation]();
};
const executeFrontend = async (
    request: AgentRequest,
    framework: FrontendFramework
) => {
    const folder = new Folder(requireProject()).subitem([
        ConfigFile.Instance.data.project.rootFolder,
        'presentation',
        framework
    ]);
    const kindOf = (operation: string): ReactModuleKind | undefined =>
        operation.endsWith('-page')
            ? 'page'
            : operation.endsWith('-widget')
              ? 'widget'
              : operation.endsWith('-ui-kit-component')
                ? 'ui-kit'
                : /-shared-(hook|model)$/.test(operation)
                  ? 'hook'
                  : undefined;
    const kind = /^(move|delete)-/.test(request.operation)
        ? kindOf(request.operation)
        : undefined;
    if (kind && !findReactModules(folder.path, kind, framework).length)
        throw new RequestError(
            'TARGET_NOT_FOUND',
            `No ${frameworkTitles[framework].title} ${frontendKindTitles(framework)[kind][1]} here.`
        );
    return frontendOperations(folder, framework)[request.operation]();
};

export const executeAgentRequest = async (
    command: AgentCommand,
    value: unknown
) => {
    discardPendingChanges();
    try {
        const parsed = requestSchemaFor(
            command,
            configuredFrontend()
        ).safeParse(value);
        if (!parsed.success)
            throw new RequestError(
                'INVALID_REQUEST',
                'Request does not match the operation schema.',
                {
                    issues: parsed.error.issues.map((issue) => ({
                        field: issue.path.join('.'),
                        message: issue.message
                    }))
                }
            );
        const request = parsed.data as AgentRequest;
        precondition(command, request);
        const root = requireProject();
        const owner =
            isBackendRequest(command, request) &&
            !contextlessOperations.includes(request.operation)
                ? ownerFor(request.context!)
                : undefined;
        const { answers, defaults } = answersFor(command, request, owner);
        const execution = await runWithAnswers(answers, defaults, async () => {
            let nextSteps: string[] = [];
            let coverage: unknown;
            if (command === 'df-scaffold') {
                if (request.operation === 'bounded-context')
                    await scaffoldNewBoundedContextUseCase();
                else await executeScaffold(request, owner!);
            } else if (request.operation === e2eTestOperation)
                await addE2eTestUseCase();
            else if (request.operation === 'add-test-fixture')
                await addTestFixtureUseCase();
            else if (owner) {
                const result = await executeRefactor(request, owner);
                if (request.operation === 'test-coverage') coverage = result;
            } else if (frontendOf(command, request))
                await executeFrontend(
                    request,
                    frontendOf(command, request) as FrontendFramework
                );
            else nextSteps = await addIntegration({ save: false });
            assertAnswersConsumed();
            const relative = (file: string) =>
                path.relative(root, file).split(path.sep).join('/');
            const planned = pendingChanges();
            const files = {
                created: planned.created.map(relative),
                updated: planned.updated.map(relative),
                deleted: planned.deleted.map(relative)
            };
            const directories = planned.directories.map(relative);
            const overwriteRequired = filesToOverwrite({
                changedOnly: true
            }).map(relative);
            if (request.dryRun) discardPendingChanges();
            else if (!(await savePendingChanges()))
                throw new RequestError('CANCELLED', 'Nothing was written.');
            return {
                schemaVersion,
                ok: true,
                operation: request.operation,
                dryRun: request.dryRun ?? false,
                files,
                directories,
                overwriteRequired,
                nextSteps,
                ...(coverage ? { coverage } : {})
            };
        });
        return { ...execution.result, messages: execution.messages };
    } catch (error) {
        discardPendingChanges();
        throw error;
    }
};

export const agentError = (error: unknown) => ({
    schemaVersion,
    ok: false,
    error: {
        code:
            error instanceof RequestError
                ? error.code
                : error instanceof z.ZodError
                  ? 'INVALID_CONFIG'
                  : 'OPERATION_FAILED',
        message: error instanceof Error ? error.message : String(error),
        ...(error instanceof RequestError && error.details
            ? { details: error.details }
            : {})
    }
});
export const runCLI = async (
    command: AgentCommand,
    interactive: () => Promise<unknown>
) => {
    const args = process.argv.slice(2);
    const machine = args.some(
        (arg) =>
            arg === '--request' ||
            arg.startsWith('--request=') ||
            arg === '--describe' ||
            arg.startsWith('--describe=')
    );
    if (!machine) {
        if (
            (command === 'df-scaffold' || command === 'df-refactor') &&
            args.some((arg) => arg !== '--help' && arg !== '-h')
        )
            throw new RequestError(
                'INVALID_ARGUMENTS',
                'Use --request <json|->, --describe, or run without arguments.'
            );
        await interactive();
        return;
    }
    try {
        const { values } = parseArgs({
            args,
            options: {
                request: { type: 'string' },
                describe: { type: 'boolean' }
            }
        });
        if (values.describe && values.request !== undefined)
            throw new RequestError(
                'INVALID_ARGUMENTS',
                'Choose --describe or --request.'
            );
        if (values.describe)
            console.log(JSON.stringify(describeAgentCommand(command)));
        else {
            let value: unknown;
            try {
                value = JSON.parse(
                    values.request === '-'
                        ? fs.readFileSync(0, 'utf8')
                        : values.request!
                );
            } catch {
                throw new RequestError(
                    'INVALID_JSON',
                    'Provide valid JSON in --request, or use --request - with JSON on stdin.'
                );
            }
            console.log(
                JSON.stringify(await executeAgentRequest(command, value))
            );
        }
    } catch (error) {
        console.log(JSON.stringify(agentError(error)));
        process.exitCode = 1;
    }
};
