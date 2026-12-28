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
import { discardPendingChanges, writePendingChanges } from './file-system';
import { testcontainersVitestConfig } from './integrations/testcontainers';
import { lintProject } from './project-lint';
import { planUpgrade } from './upgrade-steps';
import { envBranchedWireSource } from './wire-branches';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-rest-adapter-'));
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
            domainFirstPackages: [
                '@domain-first/wire',
                '@domain-first/handlers',
                '@domain-first/handlers-rest'
            ],
            testingLibrary: 'vitest',
            withInMemoryDb: false,
            ...backend
        },
        frontend: { react: { framework: 'next' } }
    });
    writePendingChanges();
    write(
        'src/shared-kernel/wiring/env-branched-wire.ts',
        envBranchedWireSource()
    );
};

const shared = 'src/shared-kernel';
const generatorFile = `${shared}/presentation/services/rest-endpoint-generator-presentation-service.ts`;
const wireFile = `${shared}/wiring/presentation-services/wire-rest-endpoint-generator-presentation-service.ts`;
const adapterFile = `${shared}/wiring/presentation-services/wire-rest-adapter.ts`;

/** The generator and its wire as 10.x wrote them. */
const legacy = ({
    adapterImport = "import { nextAdapter } from '@domain-first/handlers-next'",
    adapter = 'nextAdapter',
    members = '',
    parameters = '',
    dependencies = ''
} = {}) => {
    write(
        generatorFile,
        `import {
    type EndpointGenerator,
    createEndpoint,
    invalidRequest
} from '@domain-first/handlers-rest'
${adapterImport}

export class RestEndpointGeneratorPresentationService {
${parameters}    get withoutGuards(): EndpointGenerator {
        return createEndpoint({
            errors: [invalidRequest()]
        })(${adapter}) as EndpointGenerator
    }
${members}}
`
    );
    write(
        wireFile,
        `import { wireClass } from '@domain-first/wire'
import { RestEndpointGeneratorPresentationService } from '../../presentation/services/rest-endpoint-generator-presentation-service'

export const wireRestEndpointGeneratorPresentationService = wireClass(
    RestEndpointGeneratorPresentationService,
    [${dependencies}]
)
`
    );
};

const upgrade = async () => {
    const result = await planUpgrade(
        JSON.parse(read('domain-first.project-structure.config.json'))
    );
    writePendingChanges();
    return result.planned.map(({ step, changes }) => ({
        id: step.id,
        changes
    }));
};
const addGenerator = (nextAdapter = true) =>
    executeAgentRequest('df-integration', {
        operation: 'add',
        integrations: ['rest-endpoint-generator'],
        nextAdapter
    });
const payUseCase = () =>
    executeAgentRequest('df-scaffold', {
        operation: 'use-case',
        context: 'sales',
        name: 'pay'
    });
const payEndpoint = (handler?: string, options: object = {}) =>
    executeAgentRequest('df-scaffold', {
        operation: 'endpoint',
        context: 'sales',
        controller: 'orders',
        method: 'post',
        path: ':id/pay',
        ...(handler ? { handler } : {}),
        ...options
    });
const payId = 'endpoint:orders/:id/pay/post';
const paySpec =
    'src/bounded-contexts/sales/presentation/rest/orders/_id_/pay/POST.spec.ts';
const addTest = (...modules: string[]) =>
    executeAgentRequest('df-refactor', {
        operation: 'add-test',
        context: 'sales',
        modules
    });
const tests = () =>
    describeAgentCommand('df-refactor').project?.contexts.find(
        ({ name }) => name === 'sales'
    )?.tests;

beforeEach(() => {
    project = path.join(root, String(sequence++));
    fs.mkdirSync(path.join(project, 'src/bounded-contexts/sales'), {
        recursive: true
    });
    write('package.json', '{}');
    rstest.spyOn(process, 'cwd').mockReturnValue(project);
    configure();
});
afterEach(() => {
    discardPendingChanges();
    rstest.restoreAllMocks();
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

test('with wiring, the generator gets mockAdapter in the test environment', async () => {
    await addGenerator();
    expect(read(generatorFile)).toContain(
        'constructor(private readonly adapter: Adapter<any[], any>) {}'
    );
    expect(read(generatorFile)).toContain(
        '})(this.adapter) as EndpointGenerator'
    );
    expect(read(generatorFile)).not.toContain('nextAdapter');
    expect(read(wireFile)).toContain(
        "import { wireRestAdapter } from './wire-rest-adapter'"
    );
    expect(read(wireFile)).toContain('[wireRestAdapter]');
    expect(
        read(adapterFile)
    ).toBe(`import { mockAdapter } from '@domain-first/handlers-rest'
import { nextAdapter } from '@domain-first/handlers-next'
import { wireValue } from '@domain-first/wire'
import { envBranchedWire } from '../env-branched-wire'

export const wireRestAdapter = envBranchedWire({
    test: wireValue(mockAdapter),
    development: wireValue(nextAdapter),
    production: wireValue(nextAdapter)
})`);
    // Reapplying says nothing: the adapter is in place
    expect(
        (await addGenerator()).nextSteps.filter((step) =>
            step.includes('was kept')
        )
    ).toEqual([]);
    // A new project needs no upgrade
    expect(await upgrade()).toEqual([]);
    expect(lintProject(project, 'src')).toEqual([]);
});

test('without a framework, the placeholder is in the wire', async () => {
    await addGenerator(false);
    const wire = read(adapterFile);
    expect(wire).toContain(
        "import { type Adapter, mockAdapter } from '@domain-first/handlers-rest'"
    );
    expect(wire).toContain(
        'const adapter = undefined as unknown as Adapter<any[], any>'
    );
    expect(wire).toContain('production: wireValue(adapter)');
});

test('custom branches without a test one have no mockAdapter', async () => {
    configure({ envBranches: { names: ['staging', 'live'] } });
    await addGenerator();
    expect(read(adapterFile)).not.toContain('mockAdapter');
    expect(read(adapterFile)).toContain('staging: wireValue(nextAdapter)');
    await payUseCase();
    await payEndpoint('sales:PayUseCase');
    expect(tests()?.at(-1)?.unavailable).toContain('no test branch');
});

test('without wire nothing changes: the adapter stays in the generator', async () => {
    configure({
        domainFirstPackages: [
            '@domain-first/handlers',
            '@domain-first/handlers-rest'
        ]
    });
    await addGenerator();
    expect(exists(adapterFile)).toBe(false);
    expect(read(generatorFile)).toContain('})(nextAdapter)');
    expect(await upgrade()).toEqual([]);
    await payEndpoint();
    await expect(addTest(payId)).rejects.toMatchObject({
        code: 'TARGET_NOT_AVAILABLE',
        message: expect.stringContaining('@domain-first/wire')
    });
});

test('df-upgrade makes an unchanged generator equal to a new one', async () => {
    await addGenerator();
    const adapter = read(adapterFile);
    fs.rmSync(path.join(project, adapterFile));
    legacy();
    const [step, ...others] = await upgrade();
    expect(others).toEqual([]);
    expect(step.id).toBe('rest-adapter');
    expect(step.changes[0]).toBe(
        `${adapterFile}: mockAdapter in test, nextAdapter in other environments`
    );
    expect(read(adapterFile)).toBe(adapter);
    expect(read(generatorFile)).not.toContain('nextAdapter');
    expect(read(generatorFile)).toContain('})(this.adapter)');
    expect(read(generatorFile)).toContain(
        "import type { Adapter } from '@domain-first/handlers-rest'"
    );
    expect(read(wireFile)).toContain('[wireRestAdapter]');
    expect(await upgrade()).toEqual([]);
});

test('df-upgrade keeps guards, errors and dependencies of the user', async () => {
    legacy({
        parameters:
            '    constructor(private readonly session: SessionQuery) {}\n\n',
        dependencies: 'wireSessionQuery',
        members: `
    // Only nextAdapter knows the cookies
    get withAuth() {
        return createEndpoint<{ userId: string }>({
            context: async () => ({ userId: await this.session.read(')') }),
            errors: [invalidRequest()]
        })(nextAdapter)
    }

    withRole = (role: string) => {
        return createEndpoint({ context: async () => ({ role }) })( nextAdapter )
    }
`
    });
    write(
        'src/shared-kernel/check.ts',
        'new RestEndpointGeneratorPresentationService(session)'
    );
    const [{ changes }] = await upgrade();
    expect(changes.at(-1)).toContain(
        'src/shared-kernel/check.ts creates the generator itself'
    );
    const generator = read(generatorFile);
    expect(generator).toContain(`    constructor(
        private readonly session: SessionQuery,
        private readonly adapter: Adapter<any[], any>
    ) {}`);
    expect(generator.match(/\(this\.adapter\)/g)).toHaveLength(3);
    expect(generator).toContain('// Only nextAdapter knows the cookies');
    expect(generator).toContain("await this.session.read(')')");
    expect(read(wireFile)).toContain('[wireSessionQuery, wireRestAdapter]');
    expect(await upgrade()).toEqual([]);
});

test('df-upgrade moves the import of an own adapter to the wire', async () => {
    legacy({
        adapterImport:
            "import { expressAdapter as http, readToken } from '../../infrastructure/express'",
        adapter: 'http',
        members: '    token = () => { return readToken() }\n'
    });
    await upgrade();
    expect(read(adapterFile)).toContain(
        "import { expressAdapter as http } from '../../infrastructure/express'"
    );
    expect(read(adapterFile)).toContain('production: wireValue(http)');
    expect(read(generatorFile)).toContain(
        "import { readToken } from '../../infrastructure/express'"
    );
});

test('df-upgrade moves the placeholder', async () => {
    legacy({
        adapterImport: `import type { Adapter } from '@domain-first/handlers-rest'

/**
 * The adapter of your HTTP framework.
 */
const adapter = undefined as unknown as Adapter<any[], any>`,
        adapter: 'adapter'
    });
    await upgrade();
    expect(read(generatorFile)).not.toContain('undefined as unknown');
    expect(read(generatorFile)).not.toContain('The adapter of your HTTP');
    expect(read(generatorFile).match(/import type \{ Adapter/g)).toHaveLength(
        1
    );
    expect(read(adapterFile)).toContain('test: wireValue(mockAdapter)');
    expect(read(adapterFile)).toContain('const adapter = undefined');
});

const next = "import { nextAdapter } from '@domain-first/handlers-next'";
const manual: [string, () => void, string][] = [
    [
        'an adapter written in the file',
        () =>
            legacy({
                adapterImport: 'const own = { input: {}, output: {} }',
                adapter: 'own'
            }),
        'declares its own adapter'
    ],
    [
        'several adapters',
        () =>
            legacy({
                members:
                    '    get other() { return createEndpoint({})(otherAdapter) }\n'
            }),
        'different adapters'
    ],
    [
        'an adapter made in place',
        () => legacy({ adapter: 'withLogs(nextAdapter)' }),
        'written in another way'
    ],
    [
        'a field initializer, which runs before the constructor',
        () =>
            legacy({
                members: '    other = createEndpoint({})(nextAdapter)\n'
            }),
        'outside its getters'
    ],
    [
        'another use of the adapter',
        () => legacy({ members: '    log() { console.log(nextAdapter) }\n' }),
        'in other places too'
    ],
    [
        'a wire of another shape',
        () => {
            legacy();
            write(wireFile, 'export const wireX = memo(() => 1)\n');
        },
        'its wire is not wireClass'
    ],
    [
        'an unwired dependency',
        () => legacy({ parameters: '    constructor(private x: X) {}\n' }),
        'different dependencies'
    ],
    [
        'a wire file that is taken',
        () => {
            legacy();
            write(adapterFile, `${next}\n`);
        },
        'already exists'
    ]
];
for (const [title, setup, reason] of manual)
    test(`df-upgrade leaves the generator to the user: ${title}`, async () => {
        setup();
        const before = [read(generatorFile), read(wireFile)];
        const [step, ...others] = await upgrade();
        expect(others).toEqual([]);
        expect(step.id).toBe('rest-adapter-manual');
        expect(step.changes[0]).toContain(reason);
        expect([read(generatorFile), read(wireFile)]).toEqual(before);
    });

test('an old handlers-rest without mockAdapter is reported', async () => {
    legacy();
    write(
        'package.json',
        '{"dependencies":{"@domain-first/handlers-rest":"^6.3.0"}}'
    );
    expect((await upgrade()).map(({ id }) => id)).toEqual([
        'rest-adapter',
        'rest-adapter-package'
    ]);
    write(
        'package.json',
        '{"dependencies":{"@domain-first/handlers-rest":"^9.4.1"}}'
    );
    expect(await upgrade()).toEqual([]);
});

test('before df-upgrade only endpoints stop', async () => {
    await addGenerator();
    await payUseCase();
    await payEndpoint('sales:PayUseCase');
    legacy();
    fs.rmSync(path.join(project, adapterFile));
    await expect(payEndpoint('sales:PayUseCase')).rejects.toMatchObject({
        code: 'UPGRADE_REQUIRED'
    });
    await expect(addTest(payId)).rejects.toMatchObject({
        code: 'UPGRADE_REQUIRED'
    });
    await addTest('use-case:pay');
    // Reapplying the integration doesn't mix the two forms
    await addGenerator();
    expect(exists(adapterFile)).toBe(false);
    await upgrade();
    await addTest(payId);
    expect(exists(paySpec)).toBe(true);
});

test('the spec of an endpoint replaces only the logic of its handler', async () => {
    await addGenerator();
    await payUseCase();
    await payEndpoint('sales:PayUseCase');
    write(
        'specs/integration/vitest.config.ts',
        testcontainersVitestConfig('src', false)
    );
    expect(read('specs/integration/vitest.config.ts')).toContain(
        "'**/presentation/rest/**/*.spec.ts'"
    );
    expect(tests()?.find(({ id }) => id === payId)).toEqual({
        id: payId,
        file: paySpec,
        exists: false,
        unavailable: undefined,
        developmentOnly: false
    });
    const result = await addTest(payId);
    expect(result.messages).toEqual([]);
    const spec = read(paySpec);
    expect(spec).toContain(
        "import { beforeEach, describe, expect, test, vi } from 'vitest'"
    );
    expect(spec).toContain(
        "const acceptableRequest: MockRestAdapterInput = { pathParams: { id: '1' } }"
    );
    expect(spec).toContain("type Input = Parameters<PayUseCase['handle']>[0]");
    expect(spec).toContain(`let endpoint: Orders_id_PayPostEndpoint

beforeEach(() => {
    handle.mockReset()
    endpoint = wireEndpoint()
})`);
    expect(spec).toContain('expect(endpoint).toBeDefined()');
    expect(spec).toContain('test.each(inputs)');
    expect(spec).toContain('test.each(rejections)');
    expect(spec).toContain('test.each(responses)');
    expect(spec).toContain('Object.assign(wirePayUseCase(), {');
    expect(spec).toContain('inputSchema: PayUseCase.inputSchema');
    expect(spec).toContain(`wireClass(Orders_id_PayPostEndpoint, [
    wireRestEndpointGeneratorPresentationService,
    wireValue(handler)
])`);
    expect(spec).toContain("describe('POST /sales/orders/:id/pay'");
    for (const [, specifier] of spec.matchAll(/from '(\.[^']+)'/g)) {
        const target = path.join(path.dirname(paySpec), specifier);
        expect(exists(`${target}.ts`) || exists(`${target}/index.ts`)).toBe(
            true
        );
    }
    expect(lintProject(project, 'src')).toEqual([]);

    await executeAgentRequest('df-refactor', {
        operation: 'move',
        context: 'sales',
        module: payId,
        method: 'put',
        path: ':id/charge'
    });
    const moved = read(
        'src/bounded-contexts/sales/presentation/rest/orders/_id_/charge/PUT.spec.ts'
    );
    expect(moved).toContain("describe('PUT /sales/orders/:id/charge'");
    expect(moved).toContain("from './PUT'");
    expect(moved).toContain('let endpoint: Orders_id_ChargePutEndpoint\n');
    expect(exists(paySpec)).toBe(false);
});

test('an endpoint without a handler, or with one without schemas, has no spec', async () => {
    await addGenerator();
    await payEndpoint();
    await expect(addTest(payId)).rejects.toMatchObject({
        code: 'TARGET_NOT_AVAILABLE',
        message: expect.stringContaining('no query, command or use case')
    });
    await payUseCase();
    fs.rmSync(path.join(project, paySpec.replace('.spec', '')));
    await payEndpoint('sales:PayUseCase', { overwrite: true });
    const useCase =
        'src/bounded-contexts/sales/application/use-cases/pay/pay-use-case.ts';
    write(useCase, read(useCase).replace(/static/g, '// static'));
    expect(tests()?.find(({ id }) => id === payId)?.unavailable).toContain(
        'no static inputSchema'
    );
});

test('a Vitest config of before handlers-next gets a hint', async () => {
    await addGenerator();
    await payUseCase();
    await payEndpoint('sales:PayUseCase');
    write('vitest.config.ts', 'export default {}\n');
    expect((await addTest(payId)).messages.join()).toContain(
        'test.server.deps.inline'
    );
});

test('a library without known mocks gets no specs of endpoints', async () => {
    await addGenerator();
    await payUseCase();
    await payEndpoint('sales:PayUseCase');
    configure({ testingLibrary: 'node:test' });
    await expect(addTest(payId)).rejects.toMatchObject({
        code: 'TARGET_NOT_AVAILABLE',
        message: expect.stringContaining('support only vitest')
    });
});
