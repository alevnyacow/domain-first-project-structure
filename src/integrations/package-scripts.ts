import type { File } from '../file-system';
import { input, select } from '../interaction';

export const updatePackageScripts = (
    file: File,
    scripts: Record<string, string>
) => {
    const original = file.data;
    const manifest = JSON.parse(original);
    if (JSON.stringify(manifest.scripts) === JSON.stringify(scripts)) return;
    manifest.scripts = scripts;
    const indent = original.match(/\n([\t ]+)"/)?.[1] ?? '  ';
    file.update(`${JSON.stringify(manifest, null, indent)}\n`);
};

export const addPackageScripts = async (
    file: File,
    additions: Record<string, string>
) => {
    const scripts: Record<string, string> = {
        ...JSON.parse(file.data).scripts
    };
    const selected: Record<string, string> = {};

    for (const [name, command] of Object.entries(additions)) {
        let target = name;
        if (Object.hasOwn(scripts, name) && scripts[name] !== command) {
            const action = await select({
                key: `scriptConflicts.${name}`,
                message: `Script "${name}" already exists: ${scripts[name]}`,
                choices: ['Keep existing', 'Replace', 'Use another name']
            });
            if (action === 'Keep existing') continue;
            if (action === 'Use another name') {
                target = await input({
                    key: `scriptNames.${name}`,
                    message: 'New script name:',
                    validate: (value) =>
                        /^[a-zA-Z0-9:_-]+$/.test(value) &&
                        !Object.hasOwn(scripts, value) &&
                        !Object.hasOwn(additions, value)
                            ? true
                            : 'Enter an unused script name (letters, numbers, :, _, -).'
                });
            }
        }
        scripts[target] = command;
        selected[name] = target;
    }

    if (Object.keys(selected).length) updatePackageScripts(file, scripts);
    return selected;
};

export const describeScripts = (
    selected: Record<string, string>,
    descriptions: Record<string, string>
) =>
    Object.entries(descriptions)
        .filter(([name]) => selected[name])
        .map(
            ([name, description]) =>
                `npm run ${selected[name]} — ${description}`
        );
