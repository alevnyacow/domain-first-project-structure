import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { integrationSpecsFolder } from './backend-module-move';
import { File } from './file-system';
import { implementationWireName } from './implementations';
import {
    developmentOnlyReason,
    integrationRun,
    isUnitOnly,
    readWiringContext,
    type SpecTarget
} from './module-specs';
import { ProjectRoot } from './project-root';
import { envBranches } from './wire-branches';
import { implementationType, wireBranches } from './wiring';

/** `test` as `npm test` runs specs, `integration` as `test:integration` does. */
export type CoverageRun = 'test' | 'integration';

type Position = { line: number; column: number | null };
type Range = { start: Position; end: Position };
/** A file of `coverage-final.json`, in the format of Istanbul. */
export type FileCoverage = {
    statementMap: Record<string, Range>;
    fnMap: Record<string, { name: string; loc: Range }>;
    branchMap: Record<string, { loc: Range; locations: Partial<Range>[] }>;
    s: Record<string, number>;
    f: Record<string, number>;
    b: Record<string, number[]>;
};

type Ratio = { covered: number; total: number };
export type CoverageDetails = {
    lines: Ratio;
    branches: Ratio;
    functions: Ratio;
    uncoveredLines: number[];
    /** Lines of conditions with an outcome no test reaches. */
    partialBranchLines: number[];
};

/** A class with the logic of the module, and how the spec reaches it. */
export type MeasuredFile = {
    className: string;
    file: string;
    /** Undefined when no run of the spec uses it. */
    run?: CoverageRun;
    /** Why it was not measured. */
    reason?: string;
    coverage?: CoverageDetails;
};

export type ModuleCoverage = {
    files: MeasuredFile[];
    /** Failed tests: what they were to reach may count as not covered. */
    failedTests: string[];
};

const uniqueSorted = (lines: number[]) =>
    [...new Set(lines)].sort((a, b) => a - b);

/** A line counts once, by the most executed statement that starts there. */
export const coverageDetails = (file: FileCoverage): CoverageDetails => {
    const lines = new Map<number, number>();
    for (const [id, { start }] of Object.entries(file.statementMap))
        lines.set(
            start.line,
            Math.max(lines.get(start.line) ?? 0, file.s[id] ?? 0)
        );
    const ratio = (hits: number[]) => ({
        covered: hits.filter((count) => count > 0).length,
        total: hits.length
    });
    return {
        lines: ratio([...lines.values()]),
        branches: ratio(Object.values(file.b).flat()),
        functions: ratio(Object.values(file.f)),
        uncoveredLines: uniqueSorted(
            [...lines].filter(([, hits]) => !hits).map(([line]) => line)
        ),
        partialBranchLines: uniqueSorted(
            Object.entries(file.branchMap)
                .filter(
                    ([id]) =>
                        file.b[id].some((hits) => !hits) &&
                        file.b[id].some((hits) => hits)
                )
                .map(([, { loc }]) => loc.start.line)
        )
    };
};

/**
 * The implementations of a contract, or the class itself. Each is measured
 * where the wire selects it: an in-memory one never runs next to the real one.
 */
export const measuredFiles = (target: SpecTarget): MeasuredFile[] => {
    const { module } = target;
    const developmentOnly =
        !isUnitOnly(target) &&
        !!developmentOnlyReason(target, readWiringContext());
    const ownRun = developmentOnly ? 'integration' : 'test';
    if (!module)
        return [
            {
                className: target.className,
                file: target.classFile,
                run: ownRun
            }
        ];

    let branches: Map<string, string> | undefined;
    if (module.branched)
        try {
            branches = wireBranches(
                new File(module.wireFile).data,
                module.wireName
            );
        } catch {
            // Written by hand in another shape
        }
    const { test } = envBranches();
    return module.implementations.map((implementation) => {
        const { className, file } = implementation;
        if (!module.branched) return { className, file, run: ownRun };
        if (!branches)
            return {
                className,
                file,
                reason: `can't tell from ${path.basename(module.wireFile)} which environment uses it`
            };
        const label = implementationType(module, implementation);
        const wire = label && implementationWireName(label);
        const environments = [...branches]
            .filter(([, value]) => value.trim() === wire)
            .map(([name]) => name);
        if (test && environments.includes(test) && !developmentOnly)
            return { className, file, run: 'test' };
        if (environments.includes('development'))
            return { className, file, run: 'integration' };
        return {
            className,
            file,
            reason: environments.length
                ? `specs don't run in its environments: ${environments.join(', ')}`
                : 'the wire does not use it'
        };
    });
};

/** Characters with a meaning in globs, e.g. of the `(root)` controller. */
const asPattern = (file: string) => file.replace(/[()[\]{}!*+@|\\]/g, '?');

const vitestCli = (root: string) => {
    const manifest = createRequire(path.join(root, 'package.json')).resolve(
        'vitest/package.json'
    );
    return path.join(path.dirname(manifest), 'vitest.mjs');
};

type VitestReport = {
    numTotalTests: number;
    testResults: {
        message?: string;
        assertionResults: { status: string; fullName: string }[];
    }[];
};

const readJson = <T>(file: string): T | undefined => {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return undefined;
    }
};

/** The reason in the output of a run that didn't get to the tests. */
const failureIn = (output: string) => {
    const lines = stripVTControlCharacters(output)
        .split('\n')
        .map((line) => line.trim());
    return (
        lines.find((line) => /^(?:[A-Z]\w*)?Error: /.test(line)) ??
        lines.filter(Boolean).at(-1) ??
        'Vitest failed'
    );
};

/** Its own report folder: `coverage/` keeps the report of the project. */
const runSpec = async (
    specFile: string,
    files: string[],
    run: CoverageRun
): Promise<{
    coverage: Map<string, CoverageDetails>;
    failedTests: string[];
    error?: string;
}> => {
    const root = new ProjectRoot().path;
    const relative = (file: string) =>
        path.relative(root, file).split(path.sep).join('/');
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'df-coverage-'));
    const resultsFile = path.join(folder, 'results.json');
    try {
        const output = await new Promise<string>((resolve, reject) => {
            const chunks: string[] = [];
            const child = spawn(
                process.execPath,
                [
                    vitestCli(root),
                    'run',
                    relative(specFile),
                    ...(run === 'integration'
                        ? [
                              '--config',
                              `${integrationSpecsFolder}/vitest.config.ts`
                          ]
                        : []),
                    '--reporter=default',
                    '--reporter=json',
                    `--outputFile.json=${resultsFile}`,
                    '--coverage.enabled',
                    '--coverage.provider=v8',
                    '--coverage.reporter=json',
                    '--coverage.reportOnFailure',
                    `--coverage.reportsDirectory=${path.join(folder, 'report')}`,
                    ...files.map(
                        (file) =>
                            `--coverage.include=${asPattern(relative(file))}`
                    ),
                    // Replaces the exclusions of the config, infrastructure among them
                    '--coverage.exclude=**/*.spec.ts'
                ],
                { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }
            );
            for (const stream of [child.stdout, child.stderr])
                stream.on('data', (chunk) => chunks.push(String(chunk)));
            child.on('error', reject);
            child.on('close', () => resolve(chunks.join('')));
        });
        const results = readJson<VitestReport>(resultsFile);
        const report = readJson<Record<string, FileCoverage>>(
            path.join(folder, 'report', 'coverage-final.json')
        );
        if (!results?.numTotalTests || !report)
            return {
                coverage: new Map(),
                failedTests: [],
                error: failureIn(
                    results?.testResults.find(({ message }) => message)
                        ?.message ?? output
                )
            };
        return {
            coverage: new Map(
                Object.entries(report).map(([file, coverage]) => [
                    // The project may be opened through a symlink
                    fs.realpathSync(file),
                    coverageDetails(coverage)
                ])
            ),
            failedTests: results.testResults.flatMap(({ assertionResults }) =>
                assertionResults
                    .filter(({ status }) => status === 'failed')
                    .map(({ fullName }) => fullName)
            )
        };
    } finally {
        fs.rmSync(folder, { recursive: true, force: true });
    }
};

const integrationUnavailable = {
    missing:
        'it needs the development environment: add Testcontainers with df-integration',
    outdated:
        'specs/integration/vitest.config.ts does not run specs next to modules: run df-upgrade'
};

/** Runs only the spec of the module, in every environment it needs. */
export const measureModule = async (
    target: SpecTarget
): Promise<ModuleCoverage> => {
    const measured = measuredFiles(target);
    const failedTests: string[] = [];
    const integration = integrationRun();
    await Promise.all(
        (['test', 'integration'] as const).map(async (run) => {
            const files = measured.filter((file) => file.run === run);
            if (!files.length) return;
            if (run === 'integration' && integration !== 'ready') {
                for (const file of files)
                    file.reason = integrationUnavailable[integration];
                return;
            }
            const result = await runSpec(
                target.specFile,
                files.map(({ file }) => file),
                run
            );
            failedTests.push(...result.failedTests);
            for (const file of files) {
                file.coverage = result.coverage.get(fs.realpathSync(file.file));
                if (!file.coverage)
                    file.reason = result.error ?? 'it has no code to run';
            }
        })
    );
    return { files: measured, failedTests: [...new Set(failedTests)] };
};
