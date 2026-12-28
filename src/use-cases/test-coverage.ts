import path from 'node:path';
import { ConfigFile } from '../config-file';
import { File, type Folder } from '../file-system';
import {
    isNonInteractive,
    RequestError,
    report,
    Separator,
    select
} from '../interaction';
import {
    type CoverageDetails,
    type ModuleCoverage,
    measureModule
} from '../module-coverage';
import { findSpecTargets, type SpecTarget } from '../module-specs';
import { ProjectRoot } from '../project-root';

/** Why coverage can't be measured in the project, if it can't. */
export const coverageUnavailable = (testingLibrary?: string) => {
    if (testingLibrary !== 'vitest') return 'Coverage needs Vitest.';
    const manifest = JSON.parse(
        new File(path.join(new ProjectRoot().path, 'package.json')).data
    );
    return { ...manifest.dependencies, ...manifest.devDependencies }[
        '@vitest/coverage-v8'
    ]
        ? undefined
        : 'Install @vitest/coverage-v8 first.';
};

const refuse = (code: string, message: string) => {
    if (isNonInteractive()) throw new RequestError(code, message);
    report(message);
};

const percent = ({ covered, total }: CoverageDetails['lines']) =>
    total ? `${Math.floor((covered / total) * 100)}%` : '–';

const runTitles = { test: 'unit', integration: 'integration' };

const relativeToRoot = (file: string) =>
    path.relative(new ProjectRoot().path, file).split(path.sep).join('/');

/** Percentages of each class, then the code its tests don't reach. */
export const renderModuleCoverage = (
    { subject }: SpecTarget,
    { files, failedTests }: ModuleCoverage
) => {
    const output = [`\nCoverage: ${subject}`];
    for (const { className, file, run, reason, coverage } of files) {
        output.push('', `${className}  ${relativeToRoot(file)}`);
        if (!coverage) {
            output.push(`  not measured: ${reason}`);
            continue;
        }
        output.push(
            `  lines ${percent(coverage.lines)}, branches ${percent(coverage.branches)}, functions ${percent(coverage.functions)} (${runTitles[run!]} run)`
        );
        const source = new File(file).data.split('\n');
        const code = (title: string, lines: number[]) => {
            if (!lines.length) return;
            const width = String(lines.at(-1)).length;
            output.push(
                `  ${title}:`,
                ...lines.map(
                    (line) =>
                        `    ${String(line).padStart(width)} | ${source[line - 1]?.trimEnd()}`
                )
            );
        };
        code('Not covered', coverage.uncoveredLines);
        code(
            'Only some outcomes covered',
            coverage.partialBranchLines.filter(
                (line) => !coverage.uncoveredLines.includes(line)
            )
        );
    }
    if (failedTests.length)
        output.push(
            '',
            'Failed tests, so coverage may be incomplete:',
            ...failedTests.map((name) => `  ${name}`)
        );
    return output.join('\n');
};

/**
 * How much of a module its own spec covers. Other files the spec happens to
 * run are left out; `test:coverage` shows the whole project.
 */
export const testCoverageUseCase = async (ownerFolder: Folder) => {
    const unavailable = coverageUnavailable(ConfigFile.backend.testingLibrary);
    if (unavailable) return refuse('COVERAGE_NOT_CONFIGURED', unavailable);

    const targets = findSpecTargets(ownerFolder.path).filter(
        ({ specFile }) => new File(specFile).exists
    );
    if (!targets.length)
        return refuse(
            'TARGET_NOT_FOUND',
            'No modules with tests here yet: add one with New test.'
        );
    const groups = [...new Set(targets.map(({ group }) => group))];
    const target = await select<SpecTarget>({
        key: 'module',
        id: ({ id }) => id,
        message: 'Module:',
        choices: groups.flatMap((group) => [
            new Separator(`── ${group}`),
            ...targets
                .filter((target) => target.group === group)
                .map((value) => ({ name: value.label, value }))
        ]),
        pageSize: 20,
        loop: false
    });

    if (!isNonInteractive()) report('Running its tests...');
    const coverage = await measureModule(target);
    if (!isNonInteractive()) report(renderModuleCoverage(target, coverage));
    return {
        ...coverage,
        files: coverage.files.map((file) => ({
            ...file,
            file: relativeToRoot(file.file)
        }))
    };
};
