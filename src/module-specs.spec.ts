import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    afterAll,
    afterEach,
    beforeEach,
    expect,
    rstest,
    test
} from '@rstest/core';
import { describeAgentCommand, executeAgentRequest } from './agent-cli';
import { type BackendConfig, ConfigFile } from './config-file';
import {
    discardPendingChanges,
    Folder,
    writePendingChanges
} from './file-system';
import { scaffoldInMemoryDb } from './in-memory-db';
import { testcontainersVitestConfig } from './integrations/testcontainers';
import { lintProject } from './project-lint';

rstest.mock('@inquirer/prompts', () => ({
    input: rstest.fn(() => {
        throw new Error('Unexpected interactive input');
    }),
    confirm: rstest.fn(() => {
        throw new Error('Unexpected interactive confirm');
    }),
    select: rstest.fn(() => {
        throw new Error('Unexpected interactive select');
    }),
    checkbox: rstest.fn(() => {
        throw new Error('Unexpected interactive checkbox');
    }),
    search: rstest.fn(() => {
        throw new Error('Unexpected interactive search');
    }),
    Separator: class {
        constructor(readonly separator: string) {}
    }
}));

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-module-specs-'));
let project: string;
let sequence = 0;
const read = (file: string) =>
    fs.readFileSync(path.join(project, file), 'utf8');
const exists = (file: string) => fs.existsSync(path.join(project, file));
const write = (file: string, content: string) => {
    const target = path.join(project, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
};
const configure = (backend: Partial<BackendConfig> = {}) => {
    ConfigFile.write({
        project: { rootFolder: 'src' },
        backend: {
            domainFirstPackages: ['@domain-first/wire'],
            testingLibrary: 'vitest',
            withInMemoryDb: true,
            ...backend
        }
    });
    writePendingChanges();
};
const withIntegration = () =>
    write(
        'specs/integration/vitest.config.ts',
        testcontainersVitestConfig('src', false)
    );

const scaffold = (request: Record<string, unknown>) =>
    executeAgentRequest('df-scaffold', { context: 'sales', ...request });
const refactor = (request: Record<string, unknown>) =>
    executeAgentRequest('df-refactor', { context: 'sales', ...request });

/** Every relative import of a generated spec points to an existing file. */
const importsResolve = (file: string) => {
    for (const [, specifier] of read(file).matchAll(/from '(\.[^']+)'/g))
        expect(exists(path.join(path.dirname(file), `${specifier}.ts`))).toBe(
            true
        );
};

beforeEach(() => {
    project = path.join(root, String(sequence++));
    for (const context of ['sales', 'billing'])
        fs.mkdirSync(path.join(project, 'src/bounded-contexts', context), {
            recursive: true
        });
    write('package.json', '{}');
    write(
        'src/shared-kernel/wiring/env-branched-wire.ts',
        "import { branchedWire } from '@domain-first/wire'\nexport const envBranchedWire = branchedWire(() => 'development' as 'test' | 'development' | 'production')"
    );
    rstest.spyOn(process, 'cwd').mockReturnValue(project);
    configure();
    scaffoldInMemoryDb(new Folder(path.join(project, 'src/shared-kernel')));
    writePendingChanges();
    withIntegration();
});
afterEach(() => {
    discardPendingChanges();
    rstest.restoreAllMocks();
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const sales = 'src/bounded-contexts/sales';
const inMemoryDb = 'shared-kernel:InMemoryDbInfrastructureService';
const addTest = (...modules: string[]) =>
    refactor({ operation: 'add-test', modules });
const ordersQuery = {
    operation: 'query',
    name: 'orders',
    implementation: { type: 'prisma' },
    testImplementation: { type: 'in-memory' },
    dependencies: { InMemoryOrdersQuery: [inMemoryDb] }
};
const ordersSpec = `${sales}/application/queries/orders/orders-query.spec.ts`;

test('a contract with a test implementation gets one spec for both environments', async () => {
    await scaffold(ordersQuery);
    const result = await addTest('query:orders');
    expect(result.files).toEqual({
        created: [ordersSpec],
        updated: [],
        deleted: []
    });
    expect(result.messages).toEqual([]);
    expect(
        read(ordersSpec)
    ).toBe(`import { beforeEach, describe, expect, test } from 'vitest'
import type { OrdersQuery } from './orders-query'
import { wireOrdersQuery } from '../../../wiring/queries/wire-orders-query'

let ordersQuery: OrdersQuery

beforeEach(() => {
    ordersQuery = wireOrdersQuery()
})

describe('orders query', () => {
    test('can be wired', () => {
        expect(ordersQuery).toBeDefined()
    })

    test.todo('keeps its contract')
})
`);
    importsResolve(ordersSpec);
    expect(lintProject(project, 'src')).toEqual([]);

    // It has a spec now: neither offered nor replaced
    await expect(addTest('query:orders')).rejects.toMatchObject({
        code: 'TARGET_NOT_FOUND'
    });
});

test('without a test implementation a spec is skipped in the test environment, users of the contract included', async () => {
    await scaffold({
        operation: 'query',
        name: 'totals',
        implementation: { type: 'prisma' }
    });
    await scaffold(ordersQuery);
    for (const [name, query] of [
        ['report', 'Totals'],
        ['list', 'Orders']
    ])
        await scaffold({
            operation: 'use-case',
            name,
            dependencies: {
                [name === 'report' ? 'ReportUseCase' : 'ListUseCase']: [
                    `sales:${query}Query`
                ]
            }
        });
    await scaffold({ operation: 'infrastructure-service', name: 'mailer' });
    const { messages } = await addTest(
        'query:totals',
        'use-case:report',
        'use-case:list',
        'infrastructure-service:mailer'
    );
    expect(messages).toEqual([
        'The spec of TotalsQuery is skipped in the test environment: TotalsQuery has no test implementation.',
        'The spec of ReportUseCase is skipped in the test environment: TotalsQuery has no test implementation.',
        'The spec of MailerInfrastructureService is skipped in the test environment: it works with real infrastructure.'
    ]);
    const skipped = "describe.runIf(process.env.NODE_ENV !== 'test')('";
    expect(
        read(`${sales}/application/queries/totals/totals-query.spec.ts`)
    ).toContain(`${skipped}totals query'`);
    expect(
        read(`${sales}/application/use-cases/report/report-use-case.spec.ts`)
    ).toContain(
        `// Skipped in the test environment: TotalsQuery has no test implementation\n${skipped}report use case'`
    );
    expect(
        read(`${sales}/application/use-cases/list/list-use-case.spec.ts`)
    ).toContain("\ndescribe('list use case'");
    expect(
        read(
            `${sales}/infrastructure/services/mailer-infrastructure-service.spec.ts`
        )
    ).toContain(skipped);
});

test('an aggregate and its repository are tested separately; a filled model is not created by guess', async () => {
    configure({
        domainFirstPackages: ['@domain-first/wire', '@domain-first/types']
    });
    await scaffold({
        operation: 'aggregate',
        name: 'order',
        withRepository: true,
        implementation: { type: 'prisma' },
        testImplementation: { type: 'in-memory' }
    });
    await scaffold({ operation: 'entity', name: 'line', aggregate: 'order' });
    const order = `${sales}/domain/aggregates/order`;
    write(
        `${order}/entities/line.entity.ts`,
        "import { domainType } from '@domain-first/types'\n\nexport class Line extends domainType(z.object({ id: z.string() })) {}"
    );
    await addTest('aggregate:order', 'repository:order', 'entity:order/line');
    expect(read(`${order}/order.aggregate-root.spec.ts`)).toContain(
        'let order: Order\n\nbeforeEach(() => {\n    order = Order.of({})\n})'
    );
    expect(read(`${order}/order-repository.spec.ts`)).toContain(
        "let orderRepository: OrderRepository\n\nbeforeEach(() => {\n    orderRepository = wireOrderRepository()\n})\n\ndescribe('order repository', () => {\n    test('can be wired', () => {\n        expect(orderRepository).toBeDefined()"
    );
    expect(read(`${order}/entities/line.entity.spec.ts`)).toContain(
        "test('is defined', () => {\n        expect(Line).toBeDefined()"
    );
    expect(read(`${order}/entities/line.entity.spec.ts`)).not.toContain(
        'beforeEach'
    );
    for (const file of [
        'order.aggregate-root',
        'order-repository',
        'entities/line.entity'
    ])
        importsResolve(`${order}/${file}.spec.ts`);
});

test('the variable of a spec is never a reserved word', async () => {
    await scaffold({ operation: 'entity', name: 'package' });
    await addTest('entity:package');
    expect(read(`${sales}/domain/entities/package.entity.spec.ts`)).toContain(
        'let packageInstance: Package\n'
    );
});

test('without wiring only classes can be tested', async () => {
    configure({ domainFirstPackages: [], testingLibrary: 'jest' });
    await scaffold({
        operation: 'query',
        name: 'orders',
        implementation: { type: 'prisma' }
    });
    await scaffold({ operation: 'application-service', name: 'checkout' });
    await scaffold({ operation: 'infrastructure-service', name: 'mailer' });
    await expect(addTest('query:orders')).rejects.toMatchObject({
        code: 'INVALID_CHOICE',
        details: {
            choices: [
                'application-service:checkout',
                'infrastructure-service:mailer'
            ]
        }
    });
    await addTest(
        'application-service:checkout',
        'infrastructure-service:mailer'
    );
    expect(
        read(
            `${sales}/application/services/checkout/checkout-application-service.spec.ts`
        )
    ).toContain(
        'checkoutApplicationService = new CheckoutApplicationService()'
    );
    // Not every library has describe.runIf
    expect(
        read(
            `${sales}/infrastructure/services/mailer-infrastructure-service.spec.ts`
        )
    ).toContain(
        "(process.env.NODE_ENV === 'test' ? describe.skip : describe)("
    );
});

test('it tells when a spec has nothing to run it or never reaches the database', async () => {
    await scaffold({
        operation: 'query',
        name: 'cached',
        implementation: { type: 'in-memory' }
    });
    expect((await addTest('query:cached')).messages).toEqual([
        'CachedQuery is in-memory in development too: its spec never reaches the database.'
    ]);
    fs.rmSync(path.join(project, 'specs'), { recursive: true });
    await scaffold({ operation: 'infrastructure-service', name: 'mailer' });
    expect(
        (await addTest('infrastructure-service:mailer')).messages.at(-1)
    ).toContain('add Testcontainers with df-integration');
    write('specs/integration/vitest.config.ts', 'export default {}\n');
    await scaffold({ operation: 'domain-service', name: 'pricing' });
    // test:integration never runs specs of the domain model
    expect((await addTest('domain-service:pricing')).messages).toEqual([]);
    await scaffold({ operation: 'use-case', name: 'pay' });
    expect((await addTest('use-case:pay')).messages).toEqual([
        'test:integration does not run specs next to modules yet: run df-upgrade.'
    ]);
    configure({ testingLibrary: undefined });
    await expect(addTest('query:cached')).rejects.toMatchObject({
        code: 'TESTING_LIBRARY_NOT_CONFIGURED'
    });
});

test('describe lists what can be tested', async () => {
    await scaffold(ordersQuery);
    await scaffold({ operation: 'infrastructure-service', name: 'mailer' });
    await addTest('query:orders');
    const { contexts = [] } = describeAgentCommand('df-refactor').project ?? {};
    const tests = (name: string) =>
        contexts.find((context) => context.name === name)?.tests;
    expect(tests('sales')).toEqual([
        {
            id: 'query:orders',
            file: ordersSpec,
            exists: true,
            developmentOnly: false
        },
        {
            id: 'infrastructure-service:mailer',
            file: `${sales}/infrastructure/services/mailer-infrastructure-service.spec.ts`,
            exists: false,
            developmentOnly: true
        }
    ]);
    // The in-memory DB is a test tool itself
    expect(tests('shared-kernel')).toEqual([]);
});

test('specs, those of 10.x included, move, rename and are deleted with their module', async () => {
    await scaffold(ordersQuery);
    await addTest('query:orders');
    const old =
        'specs/integration/sales/queries/prisma/prisma-orders-query.spec.ts';
    write(
        old,
        `import { PrismaOrdersQuery } from '../../../../../${sales}/infrastructure/queries/prisma/prisma-orders-query'\nimport { wirePrismaImplementation as wirePrismaOrdersQuery } from '../../../../../${sales}/wiring/queries/wire-orders-query'\n\ndescribe('orders query (prisma)', () => {})\n`
    );
    await refactor({
        operation: 'move',
        module: 'query:orders',
        name: 'invoices',
        targetContext: 'billing'
    });
    const billing = 'src/bounded-contexts/billing';
    const spec = `${billing}/application/queries/invoices/invoices-query.spec.ts`;
    const oldMoved =
        'specs/integration/billing/queries/prisma/prisma-invoices-query.spec.ts';
    expect(exists(`${sales}/application`)).toBe(false);
    expect(read(spec)).toContain("describe('invoices query'");
    expect(read(spec)).toContain(
        'let invoicesQuery: InvoicesQuery\n\nbeforeEach(() => {\n    invoicesQuery = wireInvoicesQuery()\n})'
    );
    expect(read(spec)).toContain('expect(invoicesQuery).toBeDefined()');
    expect(read(oldMoved)).toContain('wirePrismaInvoicesQuery');
    importsResolve(spec);
    importsResolve(oldMoved);
    const { files } = await executeAgentRequest('df-refactor', {
        operation: 'delete',
        context: 'billing',
        module: 'query:invoices'
    });
    expect(files.deleted).toEqual(expect.arrayContaining([spec, oldMoved]));
    expect(exists('specs/integration/vitest.config.ts')).toBe(true);
});

test('interactively, the modules without a spec are listed by group', async () => {
    const { checkbox } = await import('@inquirer/prompts');
    await scaffold(ordersQuery);
    await scaffold({ operation: 'domain-service', name: 'pricing' });
    await addTest('domain-service:pricing');
    let listed: string[] = [];
    rstest.mocked(checkbox).mockImplementation((async ({ choices }: any) => {
        listed = choices.map((x: any) => x.separator ?? x.name);
        return choices.filter((x: any) => x.value).map((x: any) => x.value);
    }) as any);
    const { addTestsUseCase } = await import('./use-cases/add-tests');
    await addTestsUseCase(new Folder(path.join(project, sales)));
    writePendingChanges();
    expect(listed).toEqual(['── Queries', 'orders']);
    expect(exists(ordersSpec)).toBe(true);
});
