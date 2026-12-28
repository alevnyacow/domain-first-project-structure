import z from 'zod';
import { implementationLabelSchema } from './implementation-options-schema';
import { rootControllerFolder } from './rest-layout';
import { integrationIds } from './use-cases/add-integration';

const name = implementationLabelSchema;
const nestedName = z
    .string()
    .regex(
        /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\/[a-z][a-z0-9]*(?:-[a-z0-9]+)*)*$/
    );
/** A page name: segments may be path parameters, `orders/:orderId`. */
const pageName = z
    .string()
    .regex(
        /^(?:[a-z][a-z0-9]*(?:-[a-z0-9]+)*|:[a-zA-Z][a-zA-Z0-9]*)(?:\/(?:[a-z][a-z0-9]*(?:-[a-z0-9]+)*|:[a-zA-Z][a-zA-Z0-9]*))*$/
    )
    .describe(
        'Page name, nested by "/"; a ":param" segment is a path parameter (orders/:orderId), passed to the page as a string prop.'
    );
const endpointMethod = z.enum(['get', 'post', 'put', 'patch', 'delete']);
const endpointPath = z
    .string()
    .regex(/^(?:\/?(?:[a-zA-Z0-9_-]+|:[a-zA-Z][a-zA-Z0-9_]*))*\/?$/);
const id = z.string().min(1);
const implementation = z.strictObject({
    type: name,
    save: z
        .boolean()
        .optional()
        .describe(
            'Remember this ordinary type for future runs. Default: false.'
        )
});
const dependencies = z
    .record(z.string().regex(/^[A-Z][A-Za-z0-9]*$/), z.array(id))
    .describe(
        'Implementation/class name -> exact module IDs from --describe. Omitted entries keep suggested dependencies; [] selects none.'
    );
const common = {
    overwrite: z.boolean().optional(),
    dryRun: z.boolean().optional()
};
const owner = {
    context: nestedName.describe(
        'A bounded-context name (nested ones as paths, e.g. sales/orders), or shared-kernel.'
    )
};
const wired = { dependencies: dependencies.optional() };
const implementations = {
    implementation,
    testImplementation: implementation.optional(),
    ...wired
};
const named = { ...common, ...owner, name };
const operation = <T extends string, S extends z.ZodRawShape>(
    value: T,
    shape: S
) => z.strictObject({ operation: z.literal(value), ...shape });

/** Backend operations without a `context`. */
export const contextlessOperations = ['bounded-context', 'add-test-fixture'];

export const scaffoldRequestSchema = z.discriminatedUnion('operation', [
    operation('bounded-context', {
        ...common,
        name: nestedName
            .describe('Folders split by "/", e.g. sales/orders.')
            .refine(
                (value) => value !== 'shared-kernel',
                'shared-kernel is reserved for the Shared Kernel.'
            )
    }),
    operation('aggregate', {
        ...named,
        withRepository: z.boolean().optional(),
        implementation: implementation.optional(),
        testImplementation: implementation.optional(),
        ...wired
    }),
    operation('entity', { ...named, aggregate: name.optional() }),
    operation('value-object', { ...named, aggregate: name.optional() }),
    operation('error', { ...named, namespace: name.optional() }),
    operation('error-namespace', named),
    operation('domain-service', { ...named, ...wired }),
    operation('application-service', { ...named, ...wired }),
    operation('infrastructure-service', { ...named, ...wired }),
    operation('helper', {
        ...common,
        ...owner,
        name: nestedName.describe(
            'Kebab-case, folders split by "/": mappers/social-network-type.'
        ),
        implementationType: name.describe(
            'A saved or system implementation type: a helper belongs to one.'
        )
    }),
    operation('presentation-service', { ...named, ...wired }),
    operation('use-case', { ...named, ...wired }),
    operation('command', { ...named, ...implementations }),
    operation('query', { ...named, ...implementations }),
    operation('port', { ...named, ...implementations }),
    operation('implementation', {
        ...common,
        ...owner,
        contract: id.describe('Exact contract ID from --describe.'),
        implementation,
        environments: z
            .array(name)
            .min(1)
            .optional()
            .describe(
                'Required when the contract wire is envBranchedWire; omit it otherwise.'
            ),
        ...wired
    }),
    operation('endpoint', {
        ...common,
        ...owner,
        controller: name
            .optional()
            .describe(
                'Omit for the context-root controller (root): `/<context>/<path>`.'
            ),
        method: endpointMethod,
        path: endpointPath,
        handler: id
            .optional()
            .describe(
                'Exact handler module ID from --describe. Required when the context has wired queries, commands or use cases; omit it otherwise.'
            )
    })
]);
/** df-refactor operations on existing backend modules. */
const backendRefactorOperations = [
    operation('wire-dependency', {
        ...common,
        ...owner,
        module: id.describe(
            'Exact wiring target ID, including implementation class, from --describe.'
        ),
        dependencies
    }),
    operation('add-test', {
        ...common,
        ...owner,
        modules: z
            .array(id)
            .min(1)
            .describe(
                'Exact IDs from tests[] of --describe whose spec does not exist yet.'
            )
    }),
    operation('add-test-fixture', {
        ...common,
        name: name.describe(
            'Kebab-case: user-with-orders gives createUserWithOrders in specs/fixtures/user-with-orders.ts. A leading create- is dropped.'
        ),
        modules: z
            .array(id)
            .optional()
            .describe(
                'Exact IDs from modules[] of any context whose kind is repositories, commands or queries. Omitted: none.'
            )
    }),
    operation('add-fixture-to-test', {
        ...common,
        ...owner,
        module: id.describe(
            'Exact ID from tests[] of --describe whose spec exists; not of the domain model or an endpoint.'
        ),
        fixtures: z
            .array(id)
            .min(1)
            .describe('Exact IDs from fixtures[] of --describe: createUser.')
    }),
    // Writes nothing, so it has no overwrite and dryRun
    operation('test-coverage', {
        ...owner,
        module: id.describe(
            'Exact ID from tests[] of --describe whose spec exists. Runs that spec and returns the coverage of the module in coverage.'
        )
    }),
    operation('delete', {
        ...common,
        ...owner,
        module: id.describe(
            'Exact unit ID from --describe. Refused while other files use it.'
        )
    }),
    operation('move', {
        ...common,
        ...owner,
        module: id.describe(
            'Exact unit ID from --describe. An endpoint takes controller, method and path; other units take name, targetContext and aggregate.'
        ),
        targetContext: nestedName.optional(),
        name: name.optional(),
        aggregate: name.optional(),
        controller: z
            .union([name, z.literal(rootControllerFolder)])
            .optional()
            .describe(
                'Endpoints only: the new controller, or (root) for the context root. Omitted: stays.'
            ),
        method: endpointMethod
            .optional()
            .describe('Endpoints only: the new method. Omitted: stays.'),
        path: endpointPath
            .optional()
            .describe(
                'Endpoints only: the new path below the controller, "" for none. Omitted: stays.'
            )
    })
] as const;
/** Needs neither the backend nor the frontend section: only Playwright. */
export const e2eTestOperation = 'add-e2e-test';
const e2eRefactorOperation = operation(e2eTestOperation, {
    ...common,
    name: nestedName.describe(
        'Folders split by "/": checkout/pay gives specs/e2e/checkout/pay/checkout-pay.e2e.spec.ts.'
    ),
    fixtures: z
        .array(id)
        .optional()
        .describe('Exact IDs from fixtures[] of --describe. Omitted: none.')
});
export const backendRefactorOperationNames: readonly string[] =
    backendRefactorOperations.map((option) => option.shape.operation.value);
/** Requests of df-react and df-svelte: new frontend modules. */
const frontendRequestSchema = (shared: 'shared-hook' | 'shared-model') =>
    z.discriminatedUnion('operation', [
        operation('page', { ...common, name: pageName }),
        operation('widget', {
            ...common,
            name: nestedName,
            widgetType: z
                .enum(['monolithic', 'separated', 'headless'])
                .optional()
        }),
        operation('ui-kit-component', { ...common, name }),
        operation(shared, { ...common, name })
    ]);
/**
 * df-refactor operations on existing frontend modules; `router` names the
 * page router, `shared` the operation of shared hooks (models).
 */
const frontendRefactorOperations = (
    router: string,
    shared: 'shared-hook' | 'shared-model'
) =>
    [
        operation('move-page', {
            ...common,
            module: pageName,
            name: pageName,
            moveRoute: z
                .boolean()
                .optional()
                .describe(
                    `With ${router} and a route at the page path: move it too (default true). Omit it without such a route.`
                )
        }),
        operation('delete-page', {
            ...common,
            module: pageName,
            deleteRoute: z
                .boolean()
                .optional()
                .describe(
                    `With ${router} and the page's own route: delete it too (default true). Omit it without such a route.`
                )
        }),
        operation('delete-widget', { ...common, module: nestedName }),
        operation('move-ui-kit-component', { ...common, module: name, name }),
        operation(`move-${shared}`, { ...common, module: name, name }),
        operation('delete-ui-kit-component', { ...common, module: name }),
        operation(`delete-${shared}`, { ...common, module: name }),
        operation('move-widget', {
            ...common,
            module: nestedName,
            name: nestedName
        })
    ] as const;
export const reactRequestSchema = frontendRequestSchema('shared-hook');
export const svelteRequestSchema = frontendRequestSchema('shared-model');
/**
 * Requests of df-refactor: backend modules, and the modules of the
 * configured frontend (React when none is).
 */
export const refactorRequestSchema = (
    framework: 'react' | 'svelte' = 'react'
) =>
    z.discriminatedUnion('operation', [
        ...backendRefactorOperations,
        e2eRefactorOperation,
        ...(framework === 'svelte'
            ? frontendRefactorOperations('SvelteKit', 'shared-model')
            : frontendRefactorOperations('Next.js', 'shared-hook'))
    ]);
const relativePath = z
    .string()
    .regex(/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/)
    .refine(
        (value) =>
            !value.split('/').some((part) => part === '.' || part === '..'),
        'Use a project-relative path without . or .. segments.'
    );
export const integrationRequestSchema = operation('add', {
    ...common,
    integrations: z.array(z.enum(integrationIds)).min(1),
    nextAdapter: z.boolean().optional(),
    svelteAdapter: z.boolean().optional(),
    configureReact: z.boolean().optional(),
    replaceTestingLibrary: z.boolean().optional(),
    withService: z.boolean().optional(),
    routePrefix: z
        .string()
        .regex(/^\/?[a-zA-Z0-9_/-]*$/)
        .optional(),
    openapiPath: relativePath.optional(),
    withExtractor: z.boolean().optional(),
    swaggerPage: z.boolean().optional(),
    targets: z
        .array(z.enum(['hooks', 'client']))
        .min(1)
        .optional(),
    scriptConflicts: z
        .record(id, z.enum(['keep', 'replace', 'rename']))
        .optional(),
    scriptNames: z.record(id, z.string().regex(/^[a-zA-Z0-9:_-]+$/)).optional()
});
export type AgentCommand =
    | 'df-scaffold'
    | 'df-refactor'
    | 'df-react'
    | 'df-svelte'
    | 'df-integration';
export const requestSchemaFor = (
    command: AgentCommand,
    framework?: 'react' | 'svelte'
) =>
    ({
        'df-scaffold': scaffoldRequestSchema,
        'df-refactor': refactorRequestSchema(framework),
        'df-react': reactRequestSchema,
        'df-svelte': svelteRequestSchema,
        'df-integration': integrationRequestSchema
    })[command];
