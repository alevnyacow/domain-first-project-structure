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
import { moduleFoldersStep } from './upgrade-module-folders';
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

    const { planned, changed } = await planUpgrade(config, () => true, [
        moduleFoldersStep
    ]);
    expect(changed).toBe(true);
    expect(planned.map(({ step }) => step.id)).toEqual(['module-folders']);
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

    // The optional step: imports of the context's own use cases
    const barrels = await upgrade();
    expect(barrels.planned.map(({ step }) => step.id)).toEqual([
        'module-barrel-imports'
    ]);
    expect(barrels.planned[0].changes).toHaveLength(1);
    writePendingChanges();
    expect(
        read(`${sales}/presentation/services/a-presentation-service.ts`)
    ).toBe(
        "import type { PayUseCase } from '@/bounded-contexts/sales/application/use-cases/pay'\nimport { PayUseCase as Js } from '../../application/use-cases/pay/index.js'"
    );
    expect(read(adapter)).toContain("use-cases/fill/fill-use-case'");
    expect(read(`${sales}/wiring/use-cases/wire-pay-use-case.ts`)).toContain(
        "use-cases/pay/pay-use-case'"
    );
    expect((await upgrade()).planned).toEqual([]);
});

test('imports stay when index.ts does not re-export the whole use case, or the step is declined', async () => {
    const service = `${sales}/presentation/services/a-presentation-service.ts`;
    const content =
        "import { PayUseCase } from '../../application/use-cases/pay/pay-use-case'";
    write(`${folder}/pay/pay-use-case.ts`, 'export class PayUseCase {}');
    write(`${folder}/pay/index.ts`, "export { other } from './other'");
    write(service, content);
    expect((await upgrade()).planned).toEqual([]);
    write(`${folder}/pay/index.ts`, 'export * from "./pay-use-case";');
    expect((await planUpgrade(config, () => false)).changed).toBe(false);
    writePendingChanges();
    expect(read(service)).toBe(content);
});

test('generated consumers import a use case from its folder, once', async () => {
    const scaffold = (request: object) =>
        executeAgentRequest('df-scaffold', { context: 'sales', ...request });
    ConfigFile.update({
        backend: {
            ...ConfigFile.backend,
            domainFirstPackages: [
                '@domain-first/wire',
                '@domain-first/handlers-rest'
            ]
        }
    });
    writePendingChanges();
    await executeAgentRequest('df-integration', {
        operation: 'add',
        integrations: ['rest-endpoint-generator']
    });
    await scaffold({ operation: 'use-case', name: 'pay' });
    await scaffold({
        operation: 'endpoint',
        method: 'post',
        path: '',
        handler: 'sales:PayUseCase'
    });
    expect(read(`${sales}/presentation/rest/(root)/POST.ts`)).toContain(
        "import type { PayUseCase } from '../../../application/use-cases/pay'\n"
    );
    expect(read(`${sales}/wiring/use-cases/wire-pay-use-case.ts`)).toContain(
        "'../../application/use-cases/pay/pay-use-case'"
    );
    await scaffold({
        operation: 'presentation-service',
        name: 'view',
        dependencies: { ViewPresentationService: ['sales:PayUseCase'] }
    });
    const view = `${sales}/presentation/services/view-presentation-service.ts`;
    expect(read(view)).toContain(
        "import type { PayUseCase } from '../../application/use-cases/pay'\n"
    );
    // A class that already imports it, from the file or the folder
    for (const [name, from] of [
        ['by-file', 'pay/pay-use-case'],
        ['by-folder', 'pay']
    ]) {
        await scaffold({
            operation: 'presentation-service',
            name,
            dependencies: {}
        });
        const file = `${sales}/presentation/services/${name}-presentation-service.ts`;
        write(
            file,
            `import type { PayUseCase } from '../../application/use-cases/${from}'\n${read(file)}`
        );
        const className =
            name === 'by-file'
                ? 'ByFilePresentationService'
                : 'ByFolderPresentationService';
        await executeAgentRequest('df-refactor', {
            operation: 'wire-dependency',
            context: 'sales',
            module: `sales:${className}:${className}`,
            dependencies: { [className]: ['sales:PayUseCase'] }
        });
        expect(read(file).match(/import type \{ PayUseCase/g)).toHaveLength(1);
        expect(read(file)).toContain('payUseCase: PayUseCase');
    }
    expect(lintProject(project, 'src')).toEqual([]);
    // Of all of them, only the import written by hand is left to change
    expect((await upgrade()).planned.map(({ changes }) => changes)).toEqual([
        [expect.stringContaining('by-file-presentation-service.ts')]
    ]);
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
        "import type { PayUseCase } from '../../../application/use-cases/pay'"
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
        `${folder}/pay/pay-use-case.ts`,
        `${sales}/wiring/use-cases/wire-pay-use-case.ts`
    ]);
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

test('commands, queries, ports, application and domain services of 10.x move to folders, the Shared Kernel included', async () => {
    const application = `${sales}/application`;
    const shared = 'src/shared-kernel';
    write(
        `${application}/queries/orders-query.ts`,
        'export class OrdersQuery {}'
    );
    write(
        `${application}/queries/orders-query.spec.ts`,
        "import { wireOrdersQuery } from '../../wiring/queries/wire-orders-query'"
    );
    write(
        `${application}/commands/pay-command.ts`,
        'export class PayCommand {}'
    );
    write(
        `${application}/ports/payments.ts`,
        'export abstract class Payments {}'
    );
    write(
        `${sales}/domain/services/pricing-domain-service.ts`,
        "import { Order } from '../aggregates/order'\nexport class PricingDomainService {}"
    );
    write(
        `${sales}/domain/services/pricing-domain-service.spec.ts`,
        "import { PricingDomainService } from './pricing-domain-service'"
    );
    write(`${sales}/domain/aggregates/order/index.ts`, '');
    // Not a domain service: stays where it is
    write(`${sales}/domain/services/rounding.ts`, 'export const digits = 2');
    write(
        `${application}/use-cases/pay/pay-use-case.ts`,
        "import type { PricingDomainService } from '../../../domain/services/pricing-domain-service'\nexport class PayUseCase {}"
    );
    write(
        `${application}/use-cases/pay/index.ts`,
        "export * from './pay-use-case'"
    );
    // Not a port: stays where it is
    write(`${application}/ports/types.ts`, 'export type Money = number');
    write(`${shared}/application/ports/clock.ts`, 'export interface Clock {}');
    write(`${shared}/wiring/application-ports/wire-clock.ts`, '');
    const service = `${application}/services/checkout`;
    write(
        `${service}-application-service.ts`,
        "import type { OrdersQuery } from '../queries/orders-query'\nimport type { Clock } from '../../../../shared-kernel/application/ports/clock'\nexport class CheckoutApplicationService {}"
    );
    write(
        `${sales}/infrastructure/queries/prisma/prisma-orders-query.ts`,
        "import { OrdersQuery } from '../../../application/queries/orders-query'"
    );
    const entity = {
        operation: 'entity',
        context: 'sales',
        name: 'line'
    };
    await expect(
        executeAgentRequest('df-scaffold', entity)
    ).rejects.toMatchObject({ code: 'UPGRADE_REQUIRED' });

    expect((await upgrade()).planned.map(({ step }) => step.id)).toEqual([
        'module-folders',
        'module-barrel-imports'
    ]);
    writePendingChanges();
    expect(exists(`${application}/queries/orders-query.ts`)).toBe(false);
    expect(read(`${application}/queries/orders/index.ts`)).toBe(
        "export * from './orders-query'"
    );
    expect(read(`${application}/queries/orders/orders-query.spec.ts`)).toBe(
        "import { wireOrdersQuery } from '../../../wiring/queries/wire-orders-query'"
    );
    expect(read(`${application}/ports/payments/index.ts`)).toBe(
        "export * from './payments'"
    );
    expect(exists(`${application}/ports/types.ts`)).toBe(true);
    const pricing = `${sales}/domain/services/pricing`;
    expect(exists(`${sales}/domain/services/pricing-domain-service.ts`)).toBe(
        false
    );
    expect(read(`${pricing}/pricing-domain-service.ts`)).toContain(
        "from '../../aggregates/order'"
    );
    expect(read(`${pricing}/index.ts`)).toBe(
        "export * from './pricing-domain-service'"
    );
    expect(exists(`${pricing}/pricing-domain-service.spec.ts`)).toBe(true);
    expect(exists(`${sales}/domain/services/rounding.ts`)).toBe(true);
    expect(read(`${application}/use-cases/pay/pay-use-case.ts`)).toContain(
        "from '../../../domain/services/pricing'"
    );
    expect(exists(`${shared}/application/ports/clock/clock.ts`)).toBe(true);
    expect(
        read(`${service}/checkout-application-service.ts`)
            .split('\n')
            .slice(0, 2)
    ).toEqual([
        "import type { OrdersQuery } from '../../queries/orders'",
        "import type { Clock } from '../../../../../shared-kernel/application/ports/clock'"
    ]);
    expect(
        read(`${sales}/infrastructure/queries/prisma/prisma-orders-query.ts`)
    ).toBe("import { OrdersQuery } from '../../../application/queries/orders'");
    expect(lintProject(project, 'src')).toEqual([]);
    expect((await upgrade()).planned).toEqual([]);
    await executeAgentRequest('df-scaffold', entity);
});
