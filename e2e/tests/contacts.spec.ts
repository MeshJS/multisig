import { expect, test, type Page } from "@playwright/test";
import { profileBrowser } from "../helpers/profileBrowser";
import { layoutWidths, checkControls } from "../helpers/profileLayout";
import { bech32 } from "@scure/base";
import superjson from "superjson";
import { buildCip30MockScript } from "../helpers/cip30Mock";

test.use(profileBrowser);

const raw = (byte: string) => "00" + byte.repeat(56);
const encode = (hex: string, prefix = "addr_test") =>
  bech32.encode(prefix, bech32.toWords(Buffer.from(hex, "hex")), false);
const address = encode(raw("11"));
const recipient = encode(raw("22"));
const replacement = encode(raw("33"));
const reward = "e0" + "11".repeat(28);
const wallets = [
  { id: "alpha", name: "Treasury" },
  { id: "beta", name: "Payroll" },
];
const note = "Only I should see this";
type Entry = {
  id: string;
  name: string;
  address: string;
  description: string | null;
};

async function setup(page: Page) {
  const user = {
    id: "fixture",
    address,
    stakeAddress: encode(reward, "stake_test"),
    discordId: "",
    nostrKey: "",
    drepKeyHash: "",
  };
  await page.addInitScript({
    content: buildCip30MockScript({
      walletName: "meshci",
      changeAddress: raw("11"),
      usedAddresses: [raw("11")],
      rewardAddresses: [reward],
    }),
  });
  await page.addInitScript(() => {
    localStorage.setItem(
      "mesh-wallet-persist",
      JSON.stringify({
        walletName: sessionStorage.getItem("fixture-wallet") ?? "meshci",
      }),
    );
    Object.assign(window, { __ci_getUtxos: async () => [] });
  });
  const books: Record<string, Entry[]> = {
    personal: [],
    alpha: [
      { id: "old", name: "Existing", address: recipient, description: null },
    ],
    beta: [],
  };
  const state = {
    wallets,
    books,
    profileName: null as string | null,
    authorized: true,
    failRead: false,
    denied: "",
    reads: [] as string[],
  };
  const result = (value: unknown) => ({
    result: { data: superjson.serialize(value) },
  });
  const failure = (code: string) => ({
    error: superjson.serialize({ message: code, code: -32603, data: { code } }),
  });
  let counter = 0;
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.includes("/api/trpc/"))
      return route.fulfill({ json: {} });
    const paths = url.pathname.split("/api/trpc/")[1]!.split(",");
    const inputs =
      request.method() === "POST"
        ? request.postDataJSON()
        : JSON.parse(url.searchParams.get("input") ?? "{}");
    const json = paths.map((path, index) => {
      const selected =
        inputs[index]?.json?.activeAddress ?? inputs[index]?.json?.address;
      const second = selected === replacement;
      const defaults: Record<string, unknown> = {
        "user.getUserByAddress": second
          ? { ...user, id: "second", address: replacement }
          : user,
        "user.createUser": second
          ? { ...user, id: "second", address: replacement }
          : user,
        "user.getUserDiscordId": null,
        "auth.getWalletSession": {
          authorized: state.authorized,
          wallets: second ? [replacement] : [address],
          primaryWallet: second ? replacement : address,
        },
        "profile.getMine": {
          displayName: second ? "Second profile" : state.profileName,
          avatarCid: null,
          bio: null,
          visibility: "PRIVATE",
        },
      };
      if (!path.startsWith("contact.") && !path.startsWith("personalContact."))
        return result(defaults[path] ?? []);
      const { activeAddress, walletId, id, ...fields } = inputs[index].json;
      if (activeAddress === replacement) {
        if (path === "contact.listWallets") return result([]);
        expect(path).toBe("personalContact.list");
        return result([
          {
            id: "second",
            address: recipient,
            name: "Second book",
            description: null,
          },
        ]);
      }
      expect(activeAddress).toBe(address);
      expect(state.authorized).toBe(true);
      if (path === "contact.listWallets") return result(state.wallets);
      const personal = path.startsWith("personalContact.");
      if (!personal) expect(JSON.stringify(fields)).not.toContain(note);
      const key = personal
        ? "personal"
        : (walletId ??
          Object.keys(books).find(
            (k) => k !== "personal" && books[k]!.some((row) => row.id === id),
          ));
      const rows = books[key]!;
      if (path.endsWith(".list") || path.endsWith(".getAll")) {
        state.reads.push(key);
        if (state.failRead) return failure("INTERNAL_SERVER_ERROR");
        if (state.denied === key) return failure("FORBIDDEN");
        return result(rows);
      }
      if (path.endsWith(".create")) {
        if (rows.some((row) => row.address === fields.address))
          return failure("CONFLICT");
        const row = { id: String(++counter), ...fields };
        rows.push(row);
        return result(row);
      }
      const i = rows.findIndex((row) => row.id === id);
      expect(i).toBeGreaterThanOrEqual(0);
      if (path.endsWith(".delete")) return result(rows.splice(i, 1)[0]);
      rows[i] = { ...rows[i]!, ...fields };
      return result(rows[i]);
    });
    return route.fulfill({ json });
  });
  return state;
}

test("public navigation links to Contacts without reading a book", async ({
  page,
}) => {
  const requests: string[] = [];
  page.on("request", (req) => {
    if (/(personalContact|contact)\./.test(req.url())) requests.push(req.url());
  });
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 810 });
    await page.goto("/getting-started");
    if (width < 768)
      await page.getByRole("button", { name: "Open navigation menu" }).click();
    const link = page
      .getByRole("link", { name: "Contacts", exact: true })
      .filter({ visible: true });
    await expect(link).toHaveAttribute("href", "/contacts");
    await link.click();
    await expect(page).toHaveURL(/\/contacts$/);
    await expect(page.getByRole("button", { name: "Add contact" })).toHaveCount(
      0,
    );
  }
  expect(requests).toEqual([]);
});

test("personal contacts work without wallets and recover from failed reads", async ({
  page,
}) => {
  const state = await setup(page);
  state.wallets = [];
  state.failRead = true;
  await page.goto("/contacts");
  await expect(page.getByText(/Could not load contacts/)).toBeVisible({
    timeout: 20000,
  });
  state.failRead = false;
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText("No contacts yet")).toBeVisible();
  const personalTab = page.getByRole("tab", { name: "My Contacts" });
  const sharedTab = page.getByRole("tab", { name: "Wallet Contacts" });
  await personalTab.press("ArrowRight");
  await expect(sharedTab).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText(/No shared wallets yet/)).toBeVisible();
  await sharedTab.press("ArrowLeft");
  await expect(personalTab).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "Add contact" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Friend");
  await dialog.getByLabel("Payment address").fill(recipient);
  await dialog.getByRole("button", { name: "Add contact" }).click();
  await expect(page.getByText("Friend", { exact: true })).toBeVisible();
  await expect(page.getByText("Copy to wallet")).toHaveCount(0);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "signer of an active multisig",
  );
  await expect(
    dialog.getByRole("button", { name: "Open builder" }),
  ).toBeDisabled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("tab", { name: "Wallet Contacts" }).click();
  await expect(page.getByText(/No shared wallets yet/)).toBeVisible();
  await page.getByRole("tab", { name: "My Contacts" }).click();
  await page.getByRole("button", { name: "Delete Friend" }).click();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Delete Friend" }).click();
  await dialog.getByRole("button", { name: "Delete contact" }).click();
  await expect(page.getByText("No contacts yet")).toBeVisible();
});

test("logout and connection of a second account clear the previous profile and book", async ({
  page,
}) => {
  const state = await setup(page);
  state.profileName = "First profile";
  state.books.personal!.push({
    id: "first",
    name: "First book",
    address: recipient,
    description: note,
  });
  await page.addInitScript({
    content: buildCip30MockScript({
      walletName: "otherci",
      usedAddresses: [raw("33")],
      changeAddress: raw("33"),
      rewardAddresses: ["e0" + "33".repeat(28)],
    }),
  });
  await page.goto("/contacts");
  await expect(page.getByText(note)).toBeVisible();
  const menu = page.getByRole("button", { name: "Toggle user menu" });
  await menu.click();
  await expect(page.getByRole("menu")).toContainText("First profile");
  // Logout ends in one full-page load of "/". Reconnect a different mock
  // provider on that load.
  await page.evaluate(() =>
    sessionStorage.setItem("fixture-wallet", "otherci"),
  );
  const reload = page.waitForEvent(
    "request",
    (req) => req.isNavigationRequest() && new URL(req.url()).pathname === "/",
  );
  await page.getByRole("menuitem", { name: "Logout" }).click();
  await reload;
  // Logout used to follow a client push with a reload on a 1 s timer, and that
  // reload could interrupt the `goto` below. Logout now loads "/" once, so
  // waiting for that load is enough.
  await page.waitForURL((url) => url.pathname === "/");
  await page.goto("/contacts");
  await expect(page.getByText("Second book", { exact: true })).toBeVisible();
  await expect(page.getByText(note)).toHaveCount(0);
  await expect(page.getByText("First book")).toHaveCount(0);
  await menu.click();
  await expect(page.getByRole("menu")).toContainText("Second profile");
  await expect(page.getByText("First profile")).toHaveCount(0);
});

test("a connected wallet still needs an authorised session", async ({
  page,
}) => {
  const state = await setup(page);
  state.authorized = false;
  await page.goto("/contacts?tab=wallet&walletId=alpha");
  await expect(
    page.getByText("Connect and authorise your wallet to manage contacts."),
  ).toBeVisible({ timeout: 15000 });
  expect(state.reads).toEqual([]);
});

test("changing books discards an open draft on a phone", async ({ page }) => {
  const state = await setup(page);
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/contacts?tab=wallet&walletId=alpha");
  const picker = page.getByRole("combobox", { name: "Wallet", exact: true });
  await expect(picker).toHaveValue("alpha", { timeout: 15000 });
  await picker.selectOption("beta");
  await page.getByRole("button", { name: "Add contact" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Payroll");
  await dialog.getByLabel("Name", { exact: true }).fill("Z".repeat(128));
  await dialog.getByLabel("Payment address").fill(replacement);
  await dialog.getByLabel(/Shared description/).fill("X".repeat(1000));
  await dialog.getByRole("button", { name: "Add contact" }).click();
  await expect(page.getByText("Z".repeat(128))).toBeVisible();
  await expect
    .poll(() =>
      page
        .getByRole("tabpanel")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    )
    .toBe(true);
  await page.getByRole("button", { name: /Edit Z/ }).click();
  await dialog.getByLabel("Name", { exact: true }).fill("Unsaved");
  await page.goBack();
  await expect(dialog).toBeHidden();
  await expect(picker).toHaveValue("alpha");
  await expect(page.getByText("Existing", { exact: true })).toBeVisible();
  expect(state.books.beta![0]!.name).toEqual("Z".repeat(128));
});

test("wallet selection, independent copies, address changes and stale links", async ({
  page,
  context,
}, info) => {
  test.setTimeout(90000);
  const state = await setup(page);
  state.books.personal!.push({
    id: "private",
    name: "Alice",
    address: recipient,
    description: note,
  });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/contacts");
  const main = page
    .getByRole("main")
    .filter({ has: page.getByRole("tab", { name: "My Contacts" }) })
    .last();
  const dialog = page.getByRole("dialog");
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  await expect(main.getByText(note)).toBeVisible({ timeout: 20000 });
  for (const width of layoutWidths) {
    await page.setViewportSize({ width, height: 850 });
    await checkControls(main, main.getByRole("button"));
    await page.screenshot({
      path: info.outputPath("contacts-" + width + ".png"),
    });
  }
  const search = page.getByRole("searchbox");
  await search.fill("not here");
  await expect(main.getByText(/No matching/)).toBeVisible();
  await search.fill(recipient.slice(-18));
  await click("Copy address for Alice");
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(recipient);
  await search.fill("ALICE");
  await click("Copy to wallet");
  await expect(dialog.getByLabel(/Shared description/)).toHaveValue("");
  await dialog.getByLabel("Destination wallet").selectOption("alpha");
  await click("Review changes");
  await expect(dialog).toContainText("Treasury");
  await expect(dialog).toContainText(recipient);
  await expect(dialog).not.toContainText(note);
  await click("Confirm copy");
  await expect(dialog.getByRole("alert")).toContainText("already saved");
  expect(state.books.alpha![0]!.name).toBe("Existing");
  await click("Back");
  await dialog.getByLabel("Destination wallet").selectOption("beta");
  await dialog.getByLabel("Shared name").fill("Supplier");
  await click("Review changes");
  await expect(dialog).toContainText("Payroll");
  await expect(dialog).toContainText("Supplier");
  await click("Confirm copy");
  await expect(dialog).toBeHidden();
  expect(state.books.beta).toMatchObject([
    { name: "Supplier", address: recipient, description: null },
  ]);
  await click("Edit Alice");
  await dialog.getByLabel("Payment address").fill(replacement);
  await click("Review changes");
  await expect(dialog).toContainText(recipient);
  await expect(dialog).toContainText(replacement);
  await click("Confirm address change");
  await expect(main.getByText(replacement)).toBeVisible();
  await page.getByRole("tab", { name: "Wallet Contacts" }).click();
  const picker = page.getByRole("combobox", { name: "Wallet", exact: true });
  await picker.selectOption("beta");
  await expect(main.getByText("Supplier", { exact: true })).toBeVisible();
  await expect(main.getByText(recipient)).toBeVisible();
  await expect(main.getByText(note)).toHaveCount(0);
  await page.reload();
  await expect(picker).toHaveValue("beta");
  await picker.selectOption("alpha");
  await expect(main.getByText("Existing", { exact: true })).toBeVisible();
  await expect(main.getByText("Supplier", { exact: true })).toHaveCount(0);
  await click("Edit Existing");
  await dialog.getByLabel("Name", { exact: true }).fill("Renamed");
  await click("Save changes");
  await expect(main.getByText("Renamed", { exact: true })).toBeVisible();
  await click("Delete Renamed");
  await click("Delete contact");
  await expect(main.getByText("No contacts yet")).toBeVisible();
  expect(state.books.beta).toHaveLength(1);
  await page.goto("/contacts?tab=wallet&walletId=lost");
  await expect(main.getByText(/no longer have access/)).toBeVisible();
  await expect(picker).toHaveValue("");
  expect(state.reads).not.toContain("lost");
  state.denied = "beta";
  await picker.selectOption("beta");
  await expect(main.getByRole("alert")).toContainText("no longer have access");
  await expect(main.getByText("Supplier", { exact: true })).toHaveCount(0);
});
