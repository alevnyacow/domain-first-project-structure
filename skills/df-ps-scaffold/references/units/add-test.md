# Spec of an existing module

When: a module has rules or scenarios worth checking, and the approved plan has a `test` row for it. Offer tests where there are business rules; a module that only passes data through needs none of its own.

## Generate (context and Shared Kernel)

`npx df-refactor` → `Tests` → `New test` → context → `Modules to test:` (checkbox of the modules without a spec).

JSON: `npx df-refactor --request` with `{ "operation": "add-test", "context": "sales", "modules": ["query:orders", "aggregate:order", "repository:order", "endpoint:orders/:id/pay/post"] }`. IDs: `tests[]` of the context in `--describe`. An aggregate root and its repository are separate. Endpoints with `unavailable` can't get a spec, for that reason. Helpers have no specs here.

- `<module>.spec.ts` next to the module or contract: `<C>/application/queries/n/n-query.spec.ts`, `<C>/domain/aggregates/n/n-repository.spec.ts`. It declares `let x: X`, wires it in `beforeEach` with `wireX()`, checks that it is defined and leaves a `test.todo`.
- Skipped in the test environment (`describe.runIf`): infrastructure services, contracts without a test implementation, modules wired with such a contract. Prefer adding the missing test implementation first ([implementation](implementation.md)).

The CLI never replaces an existing spec: extend that file.

## Implement

Replace `test.todo` with the plan's scenarios, one `test` each; use the variable from `beforeEach`. The spec runs twice: `npm test` with test implementations, `npm run test:integration` with development ones and a real database; `npm run test:full` does both. Specs of aggregate roots, entities, value objects, domain services and REST endpoints run only with `npm test`.

```ts
test('returns only open orders of the customer', async () => {
    const customer = randomUUID()
    const orders = wireOrderRepository()
    await orders.save(openOrder(customer))
    await orders.save(closedOrder(customer))

    const result = await ordersQuery.handle.unsafe({ customer })

    expect(result.items).toHaveLength(1)
})
```

- Arrange data through repositories and commands, not through the in-memory DB or SQL: those exist in one environment only.
- Related rows the database requires (a reminder needs its user): a [fixture](test-fixture.md), called in `beforeEach`. The in-memory DB passes without them, the real one doesn't.
- The database is shared by all specs: unique ids, and checks of this test's own data only.
- Expectations come from the requirements, not from what the implementation returns.
- Transactions, locks and database constraints: a separate `describe.runIf(process.env.NODE_ENV !== 'test')`.

## REST endpoint

The spec checks only the translation between HTTP and the handler. The generator, guards and error mappings are real; the logic of the use case, command or query is replaced. Fill the three generated tables, each row is a test; don't rewrite the tests below them:

```ts
/** A request the endpoint accepts: { pathParams, queryParams, headers, cookies, body }. */
const acceptableRequest: MockRestAdapterInput = { pathParams: { id: '42' }, body: { sum: '10' } }

/** What the endpoint gets → what PayUseCase is called with. */
const inputs: [request: MockRestAdapterInput, input: Input][] = [
    [acceptableRequest, { orderId: '42', amount: 10 }]
]

/** Requests refused before PayUseCase is called, by validation or guards → what the endpoint answers. */
const rejections: [request: MockRestAdapterInput, response: Partial<MockRestAdapterOutput>][] = [
    [{ ...acceptableRequest, body: {} }, { statusCode: 400 }]
]

/** What PayUseCase returns → what the endpoint answers to `acceptableRequest`. */
const responses: [output: Output, response: Partial<MockRestAdapterOutput>][] = [
    [{ success: true, result: { status: 'paid' } }, { statusCode: 200, body: { state: 'paid' } }],
    [{ success: false, error: new OrderNotFound() }, { statusCode: 404 }]
]
```

- `inputs`: one row per way the request is mapped (optional fields, defaults). `responses`: the successful result and every mapped error.
- `acceptableRequest` must be accepted by the endpoint, guards included: all `responses` are sent with it.
- `rejections`: an invalid request → `400`, and each guard that refuses. The generated test also checks that the handler isn't called; errors of the handler itself go to `responses`.
- No business rules here: they are in the handler's spec. No checks of the URL or the method either.
- Results fit the handler's `outputSchema`: anything else is a `500`.
- Pick the getter in `get handle()` first (`endpoint.md`, step 4).
