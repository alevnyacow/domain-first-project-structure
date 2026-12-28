import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, rstest, test } from '@rstest/core';
import { executeAgentRequest } from './agent-cli';
import { coverageDetails, measuredFiles } from './module-coverage';
import { findSpecTargets } from './module-specs';
import { coverageUnavailable, renderModuleCoverage } from './use-cases';

const project = fs.mkdtempSync(path.join(os.tmpdir(), 'df-coverage-'));
const context = path.join(project, 'src/bounded-contexts/planning');
const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    fs.writeFileSync(path.join(project, file), content);
};
const scaffold = (request: object) =>
    executeAgentRequest('df-scaffold', { context: 'planning', ...request });
const target = (id: string) =>
    findSpecTargets(context).find((target) => target.id === id)!;
const wireFile = () => target('repository:reminder').module!.wireFile;

beforeAll(async () => {
    rstest.spyOn(process, 'cwd').mockReturnValue(project);
    write('package.json', '{}');
    write(
        'domain-first.project-structure.config.json',
        JSON.stringify({
            project: { rootFolder: 'src' },
            backend: {
                domainFirstPackages: ['@domain-first/wire'],
                testingLibrary: 'vitest'
            }
        })
    );
    await executeAgentRequest('df-scaffold', {
        operation: 'bounded-context',
        name: 'planning'
    });
    await scaffold({
        operation: 'aggregate',
        name: 'reminder',
        withRepository: true,
        implementation: { type: 'pg' },
        testImplementation: { type: 'fake' }
    });
});
afterAll(() => {
    rstest.restoreAllMocks();
    fs.rmSync(project, { recursive: true, force: true });
});

const at = (line: number) => ({
    start: { line, column: 0 },
    end: { line, column: 9 }
});

test('lines count once, and conditions with an unreached outcome are found', () => {
    expect(
        coverageDetails({
            statementMap: { 0: at(1), 1: at(1), 2: at(2), 3: at(3) },
            s: { 0: 0, 1: 2, 2: 1, 3: 0 },
            fnMap: {},
            f: { 0: 1, 1: 0 },
            branchMap: {
                0: { loc: at(2), locations: [] },
                1: { loc: at(3), locations: [] }
            },
            b: { 0: [1, 0], 1: [0, 0] }
        })
    ).toEqual({
        lines: { covered: 2, total: 3 },
        branches: { covered: 1, total: 4 },
        functions: { covered: 1, total: 2 },
        uncoveredLines: [3],
        partialBranchLines: [2]
    });
});

test('each implementation is measured where its wire selects it', () => {
    const runs = () =>
        Object.fromEntries(
            measuredFiles(target('repository:reminder')).map((file) => [
                file.className,
                file.run ?? file.reason
            ])
        );
    expect(runs()).toEqual({
        PgReminderRepository: 'integration',
        FakeReminderRepository: 'test'
    });

    const wire = fs.readFileSync(wireFile(), 'utf8');
    fs.writeFileSync(
        wireFile(),
        wire.replace(
            'development: wirePgImplementation',
            'development: wireFakeImplementation'
        )
    );
    expect(runs()).toEqual({
        PgReminderRepository: "specs don't run in its environments: production",
        // Shared by both environments: real infrastructure, as for generated specs
        FakeReminderRepository: 'integration'
    });
    fs.writeFileSync(wireFile(), wire);

    // The domain model is measured itself, not the repository of its wire
    expect(measuredFiles(target('aggregate:reminder'))).toEqual([
        expect.objectContaining({ className: 'Reminder', run: 'test' })
    ]);
});

test('the report shows the code that is not covered, and why a file was not measured', () => {
    write('src/a.ts', 'const a = 1\nif (a) b()\nthrow new Error()\n');
    const text = renderModuleCoverage(target('repository:reminder'), {
        files: [
            {
                className: 'A',
                file: path.join(project, 'src/a.ts'),
                run: 'test',
                coverage: {
                    lines: { covered: 2, total: 3 },
                    branches: { covered: 1, total: 2 },
                    functions: { covered: 0, total: 0 },
                    uncoveredLines: [3],
                    partialBranchLines: [2, 3]
                }
            },
            {
                className: 'B',
                file: path.join(project, 'src/b.ts'),
                reason: 'no Docker'
            }
        ],
        failedTests: ['reminder repository saves']
    });
    expect(text).toBe(`
Coverage: reminder repository

A  src/a.ts
  lines 66%, branches 50%, functions – (unit run)
  Not covered:
    3 | throw new Error()
  Only some outcomes covered:
    2 | if (a) b()

B  src/b.ts
  not measured: no Docker

Failed tests, so coverage may be incomplete:
  reminder repository saves`);
});

test('coverage needs Vitest, its V8 provider and a spec', async () => {
    const request = () =>
        executeAgentRequest('df-refactor', {
            operation: 'test-coverage',
            context: 'planning',
            module: 'repository:reminder'
        });
    expect(coverageUnavailable('jest')).toBe('Coverage needs Vitest.');
    await expect(request()).rejects.toMatchObject({
        code: 'COVERAGE_NOT_CONFIGURED'
    });
    write(
        'package.json',
        JSON.stringify({ devDependencies: { '@vitest/coverage-v8': '5' } })
    );
    expect(coverageUnavailable('vitest')).toBeUndefined();
    await expect(request()).rejects.toMatchObject({ code: 'TARGET_NOT_FOUND' });
});
