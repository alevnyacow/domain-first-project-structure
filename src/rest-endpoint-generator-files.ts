import path from 'node:path';
import { File } from './file-system';

export const restEndpointGeneratorName = 'rest-endpoint-generator';

/**
 * The generator's type and factory, or undefined in projects initialized
 * without it.
 */
export const findRestEndpointGenerator = (sharedFolderPath: string) => {
    const typeFile = path.join(
        sharedFolderPath,
        'presentation',
        'services',
        `${restEndpointGeneratorName}-presentation-service.ts`
    );

    if (!new File(typeFile).exists) {
        return undefined;
    }

    return {
        typeName: 'RestEndpointGeneratorPresentationService',
        typeFile,
        wireName: 'wireRestEndpointGeneratorPresentationService',
        wireFile: path.join(
            sharedFolderPath,
            'wiring',
            'presentation-services',
            `wire-${restEndpointGeneratorName}-presentation-service.ts`
        )
    };
};
