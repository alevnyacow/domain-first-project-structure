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
import { executeAgentRequest } from './agent-cli';
import { ConfigFile } from './config-file';
import {
    discardPendingChanges,
    pendingChanges,
    writePendingChanges
} from './file-system';
import { lintProject } from './project-lint';
import { planUpgrade } from './upgrade-steps';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-upgrade-use-cases-'));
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
const sales = 'src/bounded-contexts/sales';
const folder = `${sales}/application/use-cases`;
const config = {
    project: { rootFolder: 'src' },
    backend: {
        domainFirstPackages: ['@domain-first/wire' as const],
        withInMemoryDb: false,
        testingLibrary: 'vitest' as const
    }
};
const upgrade = () => planUpgrade(config);

beforeEach(() => {
    project = path.join(root, String(sequence++));
    fs.mkdirSync(path.join(project, sales), { recursive: true });
    write('package.json', '{}');
    rstest.spyOn(process, 'cwd').mockReturnValue(project);
    ConfigFile.write(config);
    writePendingChanges();
});
afterEach(() => {
    discardPendingChanges();
    rstest.restoreAllMocks();
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

test('use cases of 9.x move to folders and every import follows', async () => {
    write(
        'tsconfig.json',
        '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }'
    );
    write(
        `${folder}/pay-use-case.ts`,
        "import type { Order } from '../../domain/aggregates/order'\nimport { helper } from './helper'\nexport class PayUseCase {}"
    );
    write(
        `${folder}/pay-use-case.spec.ts`,
        "import { type PayUseCase } from './pay-use-case'\nimport { wirePayUseCase } from '../../wiring/use-cases/wire-pay-use-case'"
    );
    write(`${folder}/helper.ts`, 'export const helper = 1');
    write(`${folder}/index.ts`, "export * from './pay-use-case'");
    write(
        `${sales}/wiring/use-cases/wire-pay-use-case.ts`,
        "import { PayUseCase } from '../../application/use-cases/pay-use-case'"
    );
    write(
        `${sales}/presentation/services/a-presentation-service.ts`,
        "import type { PayUseCase } from '@/bounded-contexts/sales/application/use-cases/pay-use-case'\nimport { PayUseCase as Js } from '../../application/use-cases/pay-use-case.js'"
    );
    // A nested context, and a neighbor's adapter using its use case
    write(
        'src/bounded-contexts/commerce/carts/application/use-cases/fill-use-case.ts',
        'export class FillUseCase {}'
    );
    const adapter = `${sales}/infrastructure/application-adapters/cross-context/cross-context-cart.ts`;
    write(
        adapter,
        "import type { FillUseCase } from '../../../../commerce/carts/application/use-cases/fill-use-case'"
    );

    const { planned, changed } = await upgrade();
    expect(changed).toBe(true);
    expect(planned.map(({ step }) => step.id)).toEqual(['use-case-folders']);
    expect(planned[0].changes).toContain(
        `${folder}/pay-use-case.ts → ${folder}/pay/pay-use-case.ts`
    );
    expect(exists(`${folder}/pay-use-case.ts`)).toBe(true);
    writePendingChanges();

    expect(exists(`${folder}/pay-use-case.ts`)).toBe(false);
    expect(exists(`${folder}/pay-use-case.spec.ts`)).toBe(false);
    expect(read(`${folder}/pay/index.ts`)).toBe(
        "export * from './pay-use-case'"
    );
    expect(read(`${folder}/pay/pay-use-case.ts`)).toBe(
        "import type { Order } from '../../../domain/aggregates/order'\nimport { helper } from '../helper'\nexport class PayUseCase {}"
    );
    expect(read(`${folder}/pay/pay-use-case.spec.ts`)).toBe(
        "import { type PayUseCase } from './pay-use-case'\nimport { wirePayUseCase } from '../../../wiring/use-cases/wire-pay-use-case'"
    );
    expect(read(`${folder}/index.ts`)).toBe(
        "export * from './pay/pay-use-case'"
    );
    expect(read(`${sales}/wiring/use-cases/wire-pay-use-case.ts`)).toContain(
        "'../../application/use-cases/pay/pay-use-case'"
    );
    expect(
        read(`${sales}/presentation/services/a-presentation-service.ts`)
    ).toBe(
        "import type { PayUseCase } from '@/bounded-contexts/sales/application/use-cases/pay/pay-use-case'\nimport { PayUseCase as Js } from '../../application/use-cases/pay/pay-use-case.js'"
    );
    expect(read(adapter)).toContain(
        "commerce/carts/application/use-cases/fill/fill-use-case'"
    );
    expect(
        lintProject(project, 'src').filter(({ rule }) =>
            rule.includes('another context')
        )
    ).toEqual([]);
    expect((await upgrade()).planned).toEqual([]);
});

test('together with the REST (root) step, an endpoint gets both changes', async () => {
    write(`${folder}/pay-use-case.ts`, 'export class PayUseCase {}');
    write(
        `${sales}/presentation/rest/POST.ts`,
        "import type { PayUseCase } from '../../application/use-cases/pay-use-case'"
    );
    await upgrade();
    expect(pendingChanges().deleted).toEqual([
        path.join(project, folder, 'pay-use-case.ts'),
        path.join(project, sales, 'presentation/rest/POST.ts')
    ]);
    writePendingChanges();
    expect(exists(`${sales}/presentation/rest/POST.ts`)).toBe(false);
    expect(read(`${sales}/presentation/rest/(root)/POST.ts`)).toBe(
        "import type { PayUseCase } from '../../../application/use-cases/pay/pay-use-case'"
    );
});

test('a taken target stops the upgrade; a folder without index.ts gets one', async () => {
    write(`${folder}/pay/pay-use-case.ts`, 'export class PayUseCase {}');
    await upgrade();
    writePendingChanges();
    expect(read(`${folder}/pay/index.ts`)).toBe(
        "export * from './pay-use-case'"
    );
    write(`${folder}/pay-use-case.ts`, 'export class PayUseCase {}');
    await expect(upgrade()).rejects.toThrow('already exists');
});

test('until the upgrade, use case generation and refactoring ask for it', async () => {
    write(`${folder}/pay-use-case.ts`, 'export class PayUseCase {}');
    const useCase = { context: 'sales', name: 'refund' };
    for (const [command, request] of [
        ['df-scaffold', { operation: 'use-case', ...useCase }],
        [
            'df-refactor',
            { operation: 'delete', context: 'sales', module: 'use-case:pay' }
        ]
    ] as const)
        await expect(
            executeAgentRequest(command, request)
        ).rejects.toMatchObject({ code: 'UPGRADE_REQUIRED' });
    await upgrade();
    writePendingChanges();
    await executeAgentRequest('df-scaffold', {
        operation: 'use-case',
        ...useCase
    });
    expect(exists(`${folder}/refund/refund-use-case.ts`)).toBe(true);
});

test('a generated use case is a folder that moves and is deleted whole', async () => {
    const result = await executeAgentRequest('df-scaffold', {
        operation: 'use-case',
        context: 'sales',
        name: 'pay'
    });
    expect(result.files.created).toEqual([
        `${folder}/pay/index.ts`,
        `${folder}/pay/pay-use-case.spec.ts`,
        `${folder}/pay/pay-use-case.ts`,
        `${sales}/wiring/use-cases/wire-pay-use-case.ts`
    ]);
    expect(read(`${folder}/pay/pay-use-case.spec.ts`)).toContain(
        "'../../../wiring/use-cases/wire-pay-use-case'"
    );
    // Its own files are one module for the dependency rules
    write(`${folder}/pay/steps.ts`, 'export const steps = []');
    write(
        `${folder}/pay/pay-use-case.ts`,
        `import { steps } from './steps'\n${read(`${folder}/pay/pay-use-case.ts`)}`
    );
    write(
        `${sales}/presentation/services/a-presentation-service.ts`,
        "import type { PayUseCase } from '../../application/use-cases/pay'"
    );
    expect(lintProject(project, 'src')).toEqual([]);

    await executeAgentRequest('df-refactor', {
        operation: 'move',
        context: 'sales',
        module: 'use-case:pay',
        name: 'charge'
    });
    expect(exists(`${folder}/pay`)).toBe(false);
    expect(exists(`${folder}/charge/steps.ts`)).toBe(true);
    expect(read(`${folder}/charge/index.ts`)).toBe(
        "export * from './charge-use-case'"
    );
    expect(
        read(`${sales}/presentation/services/a-presentation-service.ts`)
    ).toBe(
        "import type { ChargeUseCase } from '../../application/use-cases/charge'"
    );
    const remove = {
        operation: 'delete',
        context: 'sales',
        module: 'use-case:charge'
    };
    await expect(
        executeAgentRequest('df-refactor', remove)
    ).rejects.toMatchObject({ code: 'DELETE_NOT_ALLOWED' });
    fs.rmSync(
        path.join(
            project,
            `${sales}/presentation/services/a-presentation-service.ts`
        )
    );
    await executeAgentRequest('df-refactor', remove);
    expect(exists(folder)).toBe(false);
});
