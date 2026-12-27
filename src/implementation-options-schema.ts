import z from 'zod';

export const implementationKinds = [
    'repositories',
    'commands',
    'queries',
    'ports'
] as const;
export type ImplementationKind = (typeof implementationKinds)[number];
export type ImplementationPurpose = 'primary' | 'test';
export const implementationLabelSchema = z
    .string()
    .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/);
const implementationGroupSchema = z
    .object({
        primary: z.array(implementationLabelSchema).default([]),
        test: z.array(implementationLabelSchema).default([])
    })
    .strict();
export const implementationOptionsSchema = z
    .object(
        Object.fromEntries(
            implementationKinds.map((kind) => [
                kind,
                implementationGroupSchema.optional()
            ])
        ) as {
            [K in ImplementationKind]: z.ZodOptional<
                typeof implementationGroupSchema
            >;
        }
    )
    .strict();
