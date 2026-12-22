import { ConfigFile } from '../config-file';
import { boundedContextName } from '../context-dependencies';
import { type File, Folder } from '../file-system';
import { input, select } from '../interaction';
import { NestedName } from '../nested-name';
import { ProjectRoot } from '../project-root';
import { UnknownFormatNaming } from '../unknown-format-naming';

/**
 * Inside a context its name is implied, so names get no suffix. In the
 * Shared Kernel they end with `SharedKernel`, and errors with `SharedKernelError`.
 */
const errorNames = (boundedContextFolder: Folder) => {
    const isShared =
        boundedContextFolder.path ===
        new Folder(new ProjectRoot().path).subitem([
            ConfigFile.Instance.data.project.rootFolder,
            'shared-kernel'
        ]).path;

    return {
        namespace: (namespaceName: string) =>
            `${namespaceName}${isShared ? 'SharedKernel' : ''}Errors`,
        error: (errorName: string) =>
            `${errorName}${isShared ? 'SharedKernelError' : ''}`
    };
};

const namespacePattern = /export\s+const\s+(\w+)\s*=\s*errorNamespace\b/;

/**
 * The namespace the file exports, so files of older naming keep working.
 */
const exportedNamespace = (file: File, fallback: string) =>
    namespacePattern.exec(file.data)?.[1] ?? fallback;

/**
 * Contexts and the Shared Kernel start without errors: the root namespace
 * is added to `index.ts` with the first error outside a namespace, above
 * the re-exports of namespaces created before it.
 */
const rootNamespace = (indexFile: File, namespace: string, code: string) => {
    const content = indexFile.exists ? indexFile.data.trim() : '';
    const existing = namespacePattern.exec(content)?.[1];
    if (existing) return existing;
    indexFile.update(
        [
            `import { errorNamespace } from '@domain-first/errors'`,
            `export const ${namespace} = errorNamespace('${code}')`,
            content
        ]
            .filter((x) => !!x)
            .join('\n\n')
    );
    return namespace;
};

/**
 * `details<{}>()` marks where the details type goes: callers fill it in,
 * e.g. `details<{ productId: string }>()`.
 */
const errorClass = (className: string, namespace: string, code: string) =>
    `export class ${className} extends ${namespace}.error('${code}', details<{}>()) {}`;

const packageImport =
    /import\s*\{([^}]*)\}\s*from\s*(['"])@domain-first\/errors\2/;

/**
 * Errors use `details` from the package: it joins the file's import of
 * `@domain-first/errors`, or a new one when the file has none.
 */
const importDetails = (file: File) => {
    const content = file.data;
    const existing = packageImport.exec(content);
    if (!existing) {
        file.update(
            `import { details } from '@domain-first/errors'\n\n${content.trim()}`
        );
        return;
    }
    const names = existing[1]
        .split(',')
        .map((name) => name.trim())
        .filter((name) => !!name);
    if (names.includes('details')) return;
    file.update(
        content.replace(
            existing[0],
            `import { ${['details', ...names].join(', ')} } from '@domain-first/errors'`
        )
    );
};

export const scaffoldNewErrorUseCase = async (boundedContextFolder: Folder) => {
    const currentErrorFolder = boundedContextFolder.subitem([
        'domain',
        'errors'
    ]);
    const names = errorNames(boundedContextFolder);
    /**
     * A nested context is named by its whole path: `sales/orders` →
     * `SalesOrdersErrors`, codes `sales/orders.<error>`, so they never
     * match those of a context `sales-orders`.
     */
    const contextName =
        boundedContextName(boundedContextFolder.path) ??
        boundedContextFolder.name;
    const contextNaming = new NestedName(contextName);

    const currentErrorNamespaces = currentErrorFolder.content.fileNames.filter(
        (x) => x !== 'index'
    );

    const variants = [
        'New error without namespace',
        ...currentErrorNamespaces.map((x) => `New error in namespace ${x}`),
        'New namespace' as const
    ];

    const selectedVariant = await select({
        choices: variants,
        key: 'errorAction',
        message: 'Action:'
    });

    if (selectedVariant === 'New error without namespace') {
        const errorName = await input({ key: 'name', message: 'Error name:' });
        const naming = new UnknownFormatNaming(errorName);
        const indexFile = currentErrorFolder.file('index.ts');
        indexFile.addLineIfMissing(
            errorClass(
                names.error(naming.ClassName),
                rootNamespace(
                    indexFile,
                    `${contextNaming.ClassName}Errors`,
                    contextName
                ),
                naming.fileName
            ),
            '\n\n'
        );
        importDetails(indexFile);
        return;
    }

    if (selectedVariant === 'New namespace') {
        const namespaceName = await input({
            key: 'name',
            message: 'Namespace name:'
        });
        const { ClassName, fileName } = new UnknownFormatNaming(namespaceName);

        /**
         * An existing namespace file holds its errors: never overwrite it.
         */
        if (!currentErrorFolder.file(`${fileName}.ts`).exists) {
            currentErrorFolder.createFile(
                `${fileName}.ts`,
                `
import { errorNamespace } from '@domain-first/errors'

export const ${names.namespace(ClassName)} = errorNamespace('${contextName}').subnamespace('${fileName}')
`.trim()
            );
        }

        currentErrorFolder
            .file('index.ts')
            .addLineIfMissing(`export * from './${fileName}'`, '\n\n');

        return;
    }

    const namespace = selectedVariant.substring(
        'New error in namespace '.length
    );

    const namespaceNaming = new UnknownFormatNaming(namespace);

    const errorName = await input({ key: 'name', message: 'Error name:' });

    const { ClassName, fileName } = new UnknownFormatNaming(errorName);
    const namespaceFile = currentErrorFolder.file(`${namespace}.ts`);

    /**
     * The namespace goes first: `PaymentDeclined`, not `DeclinedPayment`.
     */
    namespaceFile.addLineIfMissing(
        errorClass(
            names.error(`${namespaceNaming.ClassName}${ClassName}`),
            exportedNamespace(
                namespaceFile,
                names.namespace(namespaceNaming.ClassName)
            ),
            fileName
        ),
        '\n\n'
    );
    importDetails(namespaceFile);
};
