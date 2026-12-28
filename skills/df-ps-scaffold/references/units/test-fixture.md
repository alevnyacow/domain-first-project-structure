# Test fixture

When: specs need related data that isn't their subject, e.g. a reminder needs an existing user. The in-memory DB doesn't check foreign keys, the real one does: such a spec passes with `npm test` and fails with `npm run test:integration`. One fixture per kind of data, reused by all specs; check `specs/fixtures/` before planning a new one.

## Generate (outside contexts)

`npx df-refactor` → `Tests` → `New fixture` → `Name without "create" (e.g. user):` → `Repositories, commands and queries to use:` (checkbox over all contexts and the Shared Kernel, with `wire`).

JSON: `npx df-refactor --request` with `{ "operation": "add-test-fixture", "name": "user", "modules": ["identity:UserRepository"] }`, without `context`. IDs: `modules[]` of any context whose `kind` is `repositories`, `commands` or `queries`. Without `modules`, nothing is wired.

Name what is created, without the verb: a leading `create-` is dropped. `specs/fixtures/user.ts` with `createUser`, which wires the chosen modules (`const userRepository = wireUserRepository()`) and returns `{}`. Modules of the same name from different contexts get the context in theirs: `identityRemindersQuery`. An existing fixture is never replaced.

## Add to a spec

`npx df-refactor` → `Tests` → `Add fixture to test` → context → `Test:` → `Fixtures:`. JSON: `{ "operation": "add-fixture-to-test", "context": "planning", "module": "repository:reminder", "fixtures": ["createUser"] }`; IDs in `tests[]` (with `exists: true`) and `project.fixtures[]`.

Works on written specs too: it adds the import, `let user` and a separate `beforeEach` with `user = await createUser()` above their code, and changes nothing else. Then use `user.userId` in the tests.

## Implement

```ts
export const createUser = async () => {
    const userRepository = wireUserRepository()

    const user = User.of({ id: randomUUID(), name: 'Test' })
    await userRepository.save(user)
    return { userId: user.id }
}
```

- New data with unique ids on every call: a shared user would make counts depend on other specs.
- Call it from `beforeEach` or the test, in end-to-end specs from the test; never at the top level of a file.
- Only through the wired modules: the same fixture then works in both environments. Data no module writes (e.g. users of an auth library): an `envBranchedWire` that inserts through the ORM service in `development` and does nothing in `test`.
- No expectations here, and no business scenarios: those are in specs.
