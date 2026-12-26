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
import { ConfigFile } from './config-file';
import { discardPendingChanges, writePendingChanges } from './file-system';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-endpoints-'));
let project: string;
let sequence = 0;
const file = (name: string) => path.join(project, name);
const read = (name: string) => fs.readFileSync(file(name), 'utf8');
const exists = (name: string) => fs.existsSync(file(name));
const write = (name: string, content: string) => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), content);
};
const rest = 'src/bounded-contexts/sales/presentation/rest';
const wiring = 'src/bounded-contexts/sales/wiring/presentation/rest';
const shared = 'src/presentation/rest/wires.ts';
const sharedLine = (group: string) =>
    `export * from '../../bounded-contexts/sales/wiring/presentation/rest/${group}'`;

const endpoint = (fields: Record<string, string>) =>
    executeAgentRequest('df-scaffold', {
        operation: 'endpoint',
        context: 'sales',
        method: 'get',
        path: '',
        handler: 'sales:OrdersQuery',
        ...fields
    });
const refactor = (operation: 'move' | 'delete', fields: object) =>
    executeAgentRequest('df-refactor', {
        operation,
        context: 'sales',
        ...fields
    });
const tree = () =>
    Object.fromEntries(
        (fs.readdirSync(project, { recursive: true }) as string[])
            .filter((name) => fs.statSync(file(name)).isFile())
            .sort()
            .map((name) => [name, read(name)])
    );

beforeEach(async () => {
    project = path.join(root, String(sequence++));
    fs.mkdirSync(path.join(project, 'src/bounded-contexts/sales'), {
        recursive: true
    });
    write('package.json', '{}');
    rstest.spyOn(process, 'cwd').mockReturnValue(project);
    ConfigFile.write({
        project: { rootFolder: 'src' },
        backend: {
            domainFirstPackages: [
                '@domain-first/wire',
                '@domain-first/handlers-rest'
            ],
            withInMemoryDb: false
        }
    });
    writePendingChanges();
    write(
        'src/shared-kernel/wiring/env-branched-wire.ts',
        "import { branchedWire } from '@domain-first/wire'\nexport const envBranchedWire = branchedWire(() => 'development' as 'test' | 'development' | 'production')"
    );
    await executeAgentRequest('df-integration', {
        operation: 'add',
        integrations: ['rest-endpoint-generator']
    });
    await executeAgentRequest('df-scaffold', {
        operation: 'query',
        context: 'sales',
        name: 'orders',
        implementation: { type: 'prisma' }
    });
});
afterEach(() => {
    discardPendingChanges();
    rstest.restoreAllMocks();
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

test('a moved endpoint equals one generated at the new place', async () => {
    await endpoint({ controller: 'neighbor' });
    await endpoint({ controller: 'reports', method: 'post', path: 'all/:id' });
    const expected = tree();
    await refactor('delete', { module: 'endpoint:reports/all/:id/post' });

    await endpoint({ controller: 'orders', path: 'recent' });
    const result = await refactor('move', {
        module: 'endpoint:orders/recent/get',
        controller: 'reports',
        method: 'post',
        path: 'all/:id'
    });
    const messages = result.messages.join('\n');
    expect(messages).toContain(
        'GET /sales/orders/recent → POST /sales/reports/all/:id'
    );
    expect(messages).toContain('The path parameters change (none → :id)');
    expect(messages).toContain('The method changes (get → post)');
    expect(tree()).toEqual(expected);
    expect(exists(`${rest}/orders`)).toBe(false);
    expect(exists(`${wiring}/orders`)).toBe(false);
});

test('a rename inside a controller keeps its neighbors and follows importers', async () => {
    await endpoint({ controller: 'orders', path: 'recent' });
    await endpoint({ controller: 'orders', path: ':id' });
    write(
        'src/check.ts',
        "import { wireOrdersRecentGetEndpoint } from './presentation/rest/wires'\nwireOrdersRecentGetEndpoint()"
    );
    const neighbor = read(`${rest}/orders/_id_/GET.ts`);
    const result = await refactor('move', {
        module: 'endpoint:orders/recent/get',
        path: 'latest'
    });
    expect(result.files.updated).toEqual([
        `${wiring}/orders/index.ts`,
        'src/check.ts'
    ]);
    expect(read(`${wiring}/orders/index.ts`)).toBe(
        "export * from './wire-orders-latest-get-endpoint'\nexport * from './wire-orders-_id_-get-endpoint'"
    );
    expect(read('src/check.ts')).toContain('wireOrdersLatestGetEndpoint()');
    expect(read(`${rest}/orders/_id_/GET.ts`)).toBe(neighbor);
    expect(read(`${rest}/orders/latest/GET.ts`)).toContain(
        "path: ['sales', 'orders', 'latest'] }"
    );
});

test('an endpoint moves to the context root, and a controller it alone made frees its route', async () => {
    await endpoint({ controller: 'orders', path: ':id' });
    await endpoint({ controller: 'summary' });
    await refactor('move', {
        module: 'endpoint:orders/:id/get',
        controller: '(root)'
    });
    const moved = read(`${rest}/(root)/_id_/GET.ts`);
    expect(moved).toContain('class Sales_id_GetEndpoint');
    expect(moved).toContain("path: ['sales', ':id'] }");
    expect(moved).toContain("tags: ['sales']");
    expect(read(`${wiring}/index.ts`)).toBe(
        "export * from './summary'\nexport * from './(root)'"
    );
    // The same route, now of the root
    await refactor('move', {
        module: 'endpoint:summary/get',
        controller: '(root)',
        path: 'summary'
    });
    expect(read(shared)).toBe(sharedLine('(root)'));
    await refactor('move', {
        module: 'endpoint:(root)/summary/get',
        controller: 'summary',
        path: ''
    });
    expect(exists(`${rest}/summary/GET.ts`)).toBe(true);
});

test('taken places, no change and foreign fields are refused without writing', async () => {
    await endpoint({ controller: 'orders', path: 'recent' });
    await endpoint({ controller: 'orders', path: 'latest' });
    const before = tree();
    const module = 'endpoint:orders/recent/get';
    await expect(refactor('move', { module, path: 'latest' })).rejects.toThrow(
        'already exists'
    );
    await expect(refactor('move', { module })).rejects.toThrow(
        'Nothing to change'
    );
    await expect(
        refactor('move', { module, controller: '(root)', path: 'orders' })
    ).rejects.toThrow('belongs to controller "orders"');
    await expect(
        refactor('move', { module, path: 'x', name: 'y' })
    ).rejects.toThrow('do not apply');
    await expect(
        refactor('move', {
            module: 'query:orders',
            name: 'all-orders',
            controller: 'orders'
        })
    ).rejects.toThrow('do not apply');
    expect(tree()).toEqual(before);
});

test('a formatted route is updated in its quotes; one written by hand is reported', async () => {
    await endpoint({ controller: 'orders', path: 'recent' });
    const recent = `${rest}/orders/recent/GET.ts`;
    write(
        recent,
        read(recent).replace(
            /route: .*\n.*tags.*/,
            'route: {\n                method: "get",\n                path: [\n                    "sales",\n                    "orders",\n                    "recent",\n                ],\n            },\n            tags: ["sales: orders", "public"],'
        )
    );
    await refactor('move', {
        module: 'endpoint:orders/recent/get',
        controller: 'reports',
        method: 'put'
    });
    const moved = `${rest}/reports/recent/PUT.ts`;
    expect(read(moved)).toContain('method: "put"');
    expect(read(moved)).toContain('path: ["sales", "reports", "recent"]');
    expect(read(moved)).toContain('tags: ["sales: reports", "public"]');

    write(moved, read(moved).replace('"reports", ', 'controller, '));
    const result = await refactor('move', {
        module: 'endpoint:reports/recent/put',
        path: 'latest'
    });
    expect(result.messages.join('\n')).toContain(
        'is not the generated one: update its method, path and tags yourself'
    );
    expect(read(`${rest}/reports/latest/PUT.ts`)).toContain('controller, ');
});

test('deleting endpoints cleans the barrels, and the last one leaves restHandlers an empty module', async () => {
    await endpoint({ controller: 'orders', path: 'recent' });
    await endpoint({ controller: 'orders', path: ':id' });
    const first = await refactor('delete', {
        module: 'endpoint:orders/recent/get'
    });
    expect(first.files).toEqual({
        created: [],
        updated: [`${wiring}/orders/index.ts`],
        deleted: [
            `${rest}/orders/recent/GET.ts`,
            `${wiring}/orders/wire-orders-recent-get-endpoint.ts`
        ]
    });
    expect(read(shared)).toBe(sharedLine('orders'));

    await refactor('delete', { module: 'endpoint:orders/:id/get' });
    expect(exists(rest)).toBe(false);
    expect(exists(wiring)).toBe(false);
    expect(read(shared)).toBe('export {}');
    expect(read('src/presentation/rest/index.ts')).toContain(
        'const restWires: (() => { handle: any })[] = Object.values(wires)'
    );
    // The handler is free to go once its endpoints did
    await refactor('delete', { module: 'query:orders' });
});

test('an endpoint used through a barrel is not deleted', async () => {
    await endpoint({ controller: 'orders' });
    write(
        'src/check.ts',
        "import { wireOrdersGetEndpoint } from './presentation/rest/wires'"
    );
    const before = tree();
    await expect(
        refactor('delete', { module: 'endpoint:orders/get' })
    ).rejects.toMatchObject({
        code: 'DELETE_NOT_ALLOWED',
        details: {
            usedBy: [
                [
                    'src/check.ts',
                    'src/presentation/rest/wires.ts (wireOrdersGetEndpoint)'
                ]
            ]
        }
    });
    expect(tree()).toEqual(before);
});

test('endpoints of nested contexts move and are described', async () => {
    fs.mkdirSync(file('src/bounded-contexts/commerce/carts'), {
        recursive: true
    });
    await executeAgentRequest('df-scaffold', {
        operation: 'endpoint',
        context: 'commerce/carts',
        method: 'get',
        path: ':id'
    });
    const described = () =>
        describeAgentCommand('df-refactor').project?.contexts.find(
            ({ name }) => name === 'commerce/carts'
        )?.endpoints;
    expect(described()).toEqual([
        {
            id: 'endpoint:(root)/:id/get',
            route: 'GET /commerce/carts/:id',
            file: 'src/bounded-contexts/commerce/carts/presentation/rest/(root)/_id_/GET.ts'
        }
    ]);
    await executeAgentRequest('df-refactor', {
        operation: 'move',
        context: 'commerce/carts',
        module: 'endpoint:(root)/:id/get',
        path: ''
    });
    expect(described()?.[0].id).toBe('endpoint:(root)/get');
    expect(
        read(
            'src/bounded-contexts/commerce/carts/presentation/rest/(root)/GET.ts'
        )
    ).toContain("path: ['commerce', 'carts'] }");
});
