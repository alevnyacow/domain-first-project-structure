# Errors {errors}

When: a business failure callers must recognize (`../choosing-components.md`, step 1). Technical, ownerless ones (`unauthorized`) go to the Shared Kernel.

## Generate (context and Shared Kernel)

First prompt (select): `New error without namespace` | `New namespace` | `New error in namespace <ns>`, then a name.

- Without namespace: appends `export class N extends CtxErrors.error('n', details<{}>()) {}` to `<C>/domain/errors/index.ts`; the first one also puts `CtxErrors = errorNamespace('ctx')` (with its import) at the top of `index.ts`
- New namespace: `<C>/domain/errors/ns.ts` (`NsErrors = errorNamespace('ctx').subnamespace('ns')`) + `export * from './ns'` in `index.ts`
- In namespace: appends `export class NsN extends NsErrors.error('n', details<{}>()) {}` to `ns.ts` (namespace first), extending the namespace the file exports
- Shared Kernel: errors end with `SharedKernelError`, namespaces with `SharedKernelErrors`: `NSharedKernelError`, `NsSharedKernelErrors`, `NsNSharedKernelError`

`details` joins the file's `@domain-first/errors` import (`import { details, errorNamespace } …`). Needs `@domain-first/errors` 4.3+: with an older one, `.error` and `details` don't exist; ask the user to upgrade the package.

`Ctx` = PascalCase of the context folder (`SharedKernel` in Shared Kernel). Contexts start without errors: `index.ts` appears with the first error or namespace. Re-running is safe: an existing namespace file is kept, and a line already in the file isn't added again.

A namespace groups the errors of one area (`order`, `payment`); `New error in namespace` is listed only once the namespace exists, so plan `New namespace` first.

## Implement

- Details: replace `{}` in `details<{}>()` with the fields callers need, `details<{ orderId: string }>()`; leave `{}` for an error without details. Required fields make the constructor argument required.
- Metadata shared by every instance (HTTP status, retryability) goes in the third argument: `.error('declined', details<{ orderId: string }>(), { metadata: { status: 402 } })`. A custom `message: ({ details }) => …` goes there too.
- The code is a literal type (`'sales.not-found'`): a union of error instances narrows by `switch (error.code)`.
- Don't convert errors declared with `.define()` unless the task asks: they keep working.
- Throw `new XError({...})`; recognize with `XError.is(e)`, or `XError.matchesCode(data)` after serialization.
- Import a context's errors from its `domain/errors`. Only `shared-kernel/` may import another context's errors, e.g. to map them to HTTP statuses in the endpoint generator ([endpoint](endpoint.md)).
