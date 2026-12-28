import path from 'node:path';
import { moduleId } from '../agent-identifiers';
import { kebabName } from '../backend-module-move';
import { contextClassName } from '../bounded-contexts';
import { ConfigFile } from '../config-file';
import { boundedContextLocation } from '../context-dependencies';
import { File, Folder } from '../file-system';
import { checkbox, input, Separator } from '../interaction';
import { ownerPaths } from '../module-layout';
import { ProjectRoot } from '../project-root';
import { fixturesFolder } from '../test-fixtures';
import { UnknownFormatNaming } from '../unknown-format-naming';
import { findWiredModules, relativeImport, type WiredModule } from '../wiring';

/** What reads and writes data, by the folder of its wire. */
const fixtureKinds = ['repositories', 'commands', 'queries'];

const contextOf = (module: WiredModule) =>
    boundedContextLocation(module.wireFile)?.name ?? 'shared-kernel';

/** Repositories, commands and queries of every context. */
const fixtureModules = () =>
    ConfigFile.backend.domainFirstPackages.includes('@domain-first/wire')
        ? ownerPaths(
              path.join(
                  new ProjectRoot().path,
                  ConfigFile.Instance.data.project.rootFolder
              )
          )
              .flatMap(findWiredModules)
              .filter(({ kind }) => fixtureKinds.includes(kind))
        : [];

const renderFixture = (
    naming: UnknownFormatNaming,
    fixtureFile: string,
    modules: WiredModule[]
) => {
    const wires = modules.map((module) => {
        // Contexts may have modules of the same name
        const prefix = modules.some(
            (other) => other !== module && other.typeName === module.typeName
        )
            ? contextClassName(contextOf(module))
            : '';
        const typeName = `${prefix}${module.typeName}`;
        return {
            imported: prefix
                ? `${module.wireName} as wire${typeName}`
                : module.wireName,
            from: relativeImport(fixtureFile, module.wireFile),
            variable: typeName[0].toLowerCase() + typeName.slice(1),
            wire: `wire${typeName}`
        };
    });
    const imports = wires
        .map(({ imported, from }) => `import { ${imported} } from '${from}'\n`)
        .join('');
    const constants = wires
        .map(({ variable, wire }) => `    const ${variable} = ${wire}()\n`)
        .join('');
    return `
${imports ? `${imports}\n` : ''}/** Creates new data on every call, with unique ids: tests share one database. */
export const create${naming.ClassName} = async () => {
${constants ? `${constants}\n` : ''}    // Create the data here and return what specs need, e.g. its ids
    return {}
}
`.trimStart();
};

/** `create` is added to the function anyway: `create-user` is `user`. */
const withoutCreate = (name: string) => name.replace(/^create-/, '');

/** Data for specs of any context, so it lies outside of them. */
export const addTestFixtureUseCase = async () => {
    const folder = new Folder(new ProjectRoot().path).subitem(
        fixturesFolder.split('/')
    );
    const fileOf = (name: string) => path.join(folder.path, `${name}.ts`);
    const entered = await input({
        key: 'name',
        message: 'Name without "create" (e.g. user): ',
        validate: (value) => {
            if (!kebabName.test(value))
                return 'Use lowercase kebab-case, e.g. user or user-with-orders.';
            const name = withoutCreate(value);
            return new File(fileOf(name)).exists
                ? `${fixturesFolder}/${name}.ts already exists.`
                : true;
        }
    });

    const name = withoutCreate(entered);

    const modules = fixtureModules();
    const contexts = [...new Set(modules.map(contextOf))];
    const chosen = modules.length
        ? await checkbox<WiredModule>({
              key: 'modules',
              id: moduleId,
              message: 'Repositories, commands and queries to use:',
              choices: contexts.flatMap((context) => [
                  new Separator(`── ${context}`),
                  ...modules
                      .filter((module) => contextOf(module) === context)
                      .map((value) => ({ name: value.typeName, value }))
              ]),
              pageSize: 20,
              loop: false
          })
        : [];

    folder.createFile(
        `${name}.ts`,
        renderFixture(new UnknownFormatNaming(name), fileOf(name), chosen)
    );
};
