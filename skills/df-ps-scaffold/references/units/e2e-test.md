# End-to-end test

When: a main user scenario through the whole app, in the browser. Few of them: rules belong to specs of the domain and use cases, queries to specs of repositories and queries, HTTP mapping to specs of endpoints.

## Generate (outside contexts)

`npx df-refactor` → `Tests` → `New e2e test` → `Name:` → `Fixtures:` (when there are any). Needs Playwright (`E2E_NOT_CONFIGURED`: suggest `df-integration` to the user).

JSON: `npx df-refactor --request` with `{ "operation": "add-e2e-test", "name": "checkout", "fixtures": ["createUser"] }`, without `context`. IDs: `project.fixtures[]`.

`specs/e2e/checkout/checkout.e2e.spec.ts`, which opens `/`, and `README.MD` for the user stories. Group scenarios of one area by folders: `checkout/pay-by-card` → `specs/e2e/checkout/pay-by-card/checkout-pay-by-card.e2e.spec.ts`. An existing spec is never replaced.

## Implement

```ts
test('the user sees their reminders', async ({ page }) => {
    const { userId } = await createUserWithReminders()

    await page.goto(`/users/${userId}/reminders`)

    await expect(page.getByRole('listitem')).toHaveCount(2)
})
```

- One user story of `README.MD` per test. Find elements by role, label or text, as a user does.
- Data comes from [fixtures](test-fixture.md), called inside the test: specs run in parallel in several browsers and share the database, so nothing is shared or counted across tests.
- Roles, currencies and other data that every spec only reads: `startDatabase()` in `specs/database.ts`, after the migrations.
- `npm run test:e2e` starts PostgreSQL in a container and a separate app on port 3100 (with Testcontainers). `npm run test:e2e:dev` uses the running app and the database of `.env`: fixtures write there, so run it only when the user asks. One spec: `npm run test:e2e -- checkout --project=chromium`.
