import { registerMockedChain, expectReads, mockRead } from "../helpers/koiosMocks";
import { expect, test, type Page } from "@playwright/test";
import { layoutWidths, checkControls } from "../helpers/profileLayout";
import superjson from "superjson";
import {
  setupWallet,
  mockChainReads,
  address,
  encode,
  hex,
} from "../helpers/recipientWallet";

registerMockedChain();
test.use({
  baseURL: process.env.APP_URL ?? "http://localhost:3000",
  launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE },
});
const recipient = encode(hex("49"));
const second = encode(hex("50"));
const contractor = {
  id: "mine",
  address: recipient,
  name: "Contractor",
  description: "secret note",
};
const historyHash = "aa".repeat(32);
const errors: string[] = [];
test.beforeEach(() => {
  errors.length = 0;
});
test.afterEach(() => expect(errors).toEqual([]));

async function setup(page: Page, withContact = true) {
  page.setDefaultTimeout(14000);
  page.on("pageerror", (err) => errors.push(err.message));
  const { wallet, user } = await setupWallet(page);
  const other = { ...wallet, id: "second", name: "Payroll" };
  // Older contact rows predate address validation.
  const personal: Array<{
    id: string;
    address: string;
    name: string;
    description: string | null;
  }> = withContact ? [{ ...contractor }] : [];
  const shared = [
    { ...contractor, address: second, id: "other", description: null },
  ];
  const pending = {
    id: "invoice",
    walletId: wallet.id,
    createdAt: new Date(),
    signedAddresses: [],
    rejectedAddresses: [],
    state: 0,
    txHash: "",
    description: "Invoice",
    txCbor:
      "84a30081825820" +
      "bb".repeat(32) +
      "000181825839" +
      hex("49") +
      "1a004c4b40021a0002a300a0f5f6",
    txJson: JSON.stringify({ outputs: [{ address: second, amount: [] }] }),
  };
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (/^\/api\/(koios|blockfrost)/.test(url.pathname)) return route.fallback();
    if (!url.pathname.includes("/api/trpc/"))
      return route.fulfill({ json: [] });
    const inputs =
      request.method() === "POST"
        ? request.postDataJSON()
        : JSON.parse(url.searchParams.get("input") ?? "{}");
    const json = url.pathname
      .split("/api/trpc/")[1]!
      .split(",")
      .map((path, index) => {
        const input = inputs[index]?.json;
        if (path === "personalContact.create") {
          const { activeAddress, ...fields } = input;
          expect(activeAddress).toBe(address);
          personal.push({ ...fields, id: "saved" });
        }
        if (request.method() === "POST" && path.startsWith("transaction."))
          errors.push(path);
        const results: Record<string, unknown> = {
          "user.getUserByAddress": user,
          "user.createUser": user,
          "user.getUserDiscordId": null,
          "user.getDiscordIds": {},
          "auth.getWalletSession": {
            authorized: true,
            wallets: [address],
            primaryWallet: address,
          },
          "wallet.getWallet": input?.walletId === other.id ? other : wallet,
          "wallet.getUserWallets": [wallet, other],
          "profile.getMine": {
            displayName: null,
            bio: null,
            avatarCid: null,
            visibility: "PRIVATE",
          },
          "profile.forWallet": {},
          "notification.getWalletSignerSetting": null,
          "migration.getMigrationByOriginalWallet": null,
          "contact.listWallets": [wallet, other].map(({ name, id }) => ({
            name,
            id,
          })),
          "contact.getAll": shared,
          "personalContact.list": personal,
          "personalContact.create": personal.at(-1),
          "transaction.getPendingTransactions":
            input?.walletId === wallet.id ? [pending] : [],
        };
        return {
          result: {
            data: superjson.serialize(path in results ? results[path] : []),
          },
        };
      });
    return route.fulfill({ json });
  });
  await mockChainReads(page);
  // The pending invoice references a synthetic previous output.
  await mockRead(page, "txOutputs", ({ hash }) =>
    hash === "bb".repeat(32) ? [] : undefined,
  );
  await mockRead(page, "history", ({ address: source }) => [
    {
      tx: {
        tx_hash: historyHash,
        tx_index: 0,
        block_height: 100,
        block_time: 1760000000,
      },
      utxos: {
        hash: historyHash,
        inputs: [
          {
            address: source,
            amount: [{ unit: "lovelace", quantity: "5200000" }],
          },
        ],
        outputs: [
          {
            address: recipient,
            amount: [{ unit: "lovelace", quantity: "5000000" }],
          },
        ],
      },
    },
  ]);
  return { wallet, other, personal };
}

test("history to personal contacts to both builders, including keyboard and mobile", async ({
  page,
}, info) => {
  test.setTimeout(110000);
  const { wallet, other, personal } = await setup(page, false);
  await page.setViewportSize({ width: 1280, height: 900 });
  expectReads(page, "history", "txOutputs");
  await page.goto("/wallets/" + wallet.id + "/transactions");
  const dialog = page.getByRole("dialog");
  await page
    .getByRole("row")
    .filter({ hasText: "Save contact" })
    .getByRole("button", { name: "Save contact" })
    .click();
  await expect(dialog.getByLabel("Payment address")).toHaveValue(recipient);
  await expect(dialog.getByLabel("Payment address")).not.toBeEditable();
  await dialog.getByLabel("Name", { exact: true }).fill("Contractor");
  await dialog.getByRole("button", { name: "Save contact" }).click();
  await expect(dialog).toBeHidden();
  await expect(
    page.getByText(/Contractor · My Contacts/).filter({ visible: true }),
  ).toHaveCount(2);
  expect(personal[0]!.address).toBe(recipient);
  for (const width of layoutWidths) {
    await page.setViewportSize({ width, height: 850 });
    await page.goto("/wallets/" + other.id + "/transactions/new");
    await page.getByRole("button", { name: "Contacts", exact: true }).click();
    const search = dialog.getByRole("searchbox");
    await expect(dialog.getByText("Signers", { exact: true })).toBeVisible();
    await search.fill("Contractor");
    await expect(
      dialog.getByRole("button", { name: /Contractor/ }),
    ).toHaveCount(2);
    await expect(dialog.getByText(recipient, { exact: true })).toBeVisible();
    await expect(dialog.getByText(second, { exact: true })).toBeVisible();
    await checkControls(
      dialog,
      dialog.getByRole("button", { name: /Contractor/ }),
    );
    await dialog.screenshot({
      path: info.outputPath("picker-" + width + ".png"),
    });
    await search.fill(recipient.slice(-16));
    await search.press("Tab");
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    await expect(
      page
        .getByPlaceholder("addr1... or $handle")
        .filter({ visible: true })
        .first(),
    ).toHaveValue(recipient);
    await page.goto("/wallets/" + other.id + "/build");
    if (width < 640) {
      await page.getByTestId("tx-builder-add-menu").click();
      await page.getByTestId("tx-builder-add-contact-mobile").click();
    } else await page.getByTestId("tx-builder-add-contact").click();
    await expect(dialog.getByText(recipient, { exact: true })).toBeVisible();
    await checkControls(
      dialog,
      dialog.getByRole("button", { name: /Contractor/ }),
    );
    await dialog
      .getByRole("region", { name: "My Contacts" })
      .getByRole("button", { name: /Contractor/ })
      .click();
    await expect(page.getByTestId("tx-builder-output-address")).toHaveValue(
      recipient,
    );
  }
});

test("legacy and wrong-network recipients cannot start payments", async ({
  page,
}) => {
  const { personal, wallet } = await setup(page, false);
  const incompatible = encode("01" + "55".repeat(56), "addr");
  personal.push(
    { ...contractor, name: "Legacy", address: "old address" },
    {
      ...contractor,
      id: "mainnet",
      name: "Wrong network",
      address: incompatible,
    },
  );
  await page.goto("/contacts");
  const dialog = page.getByRole("dialog");
  for (const [name, message] of [
    ["Legacy", "valid Cardano"],
    ["Wrong network", "selected network"],
  ] as const) {
    const row = page
      .getByRole("listitem")
      .filter({ has: page.getByText(name, { exact: true }) });
    await row.getByRole("button", { name: "Send", exact: true }).click();
    await expect(dialog.getByRole("alert")).toContainText(message);
    await expect(
      dialog.getByRole("button", { name: "Open builder" }),
    ).toBeDisabled();
    await dialog.getByRole("button", { name: "Cancel" }).click();
  }
  await page.goto("/wallets/" + wallet.id + "/build");
  await page.getByTestId("tx-builder-add-contact").click();
  await expect(dialog.getByRole("button", { name: /Legacy/ })).toBeDisabled();
  await expect(
    dialog.getByRole("button", { name: /Wrong network/ }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("tx-builder-output-address")).toHaveCount(0);
});

test("pending save uses the decoded address instead of metadata", async ({
  page,
}) => {
  const { wallet } = await setup(page, false);
  expectReads(page, "history", "txOutputs");
  await page.goto("/wallets/" + wallet.id + "/transactions");
  await page.getByRole("button", { name: "Save contact" }).first().click();
  await expect(
    page.getByRole("dialog").getByLabel("Payment address"),
  ).toHaveValue(recipient);
});

test("Send chooses a funding wallet, protects existing drafts and consumes once", async ({
  page,
}, info) => {
  test.setTimeout(90000);
  const { other, wallet, personal } = await setup(page);
  await page.goto("/contacts");
  const send = page.getByRole("button", { name: "Send", exact: true });
  const dialog = page.getByRole("dialog");
  await send.click();
  await dialog.getByRole("combobox").selectOption(other.id);
  await expect(dialog).toContainText("Preprod");
  await expect(dialog).toContainText(recipient);
  await dialog.getByRole("button", { name: "Open builder" }).click();
  const field = page.getByTestId("tx-builder-output-address");
  await expect(field).toHaveValue(recipient, { timeout: 20000 });
  await expect(page).toHaveURL(/second\/build$/);
  await expect(field).toBeEditable();
  expect(page.url()).not.toContain(recipient);
  const contacts = page.getByRole("link", { name: "Contacts", exact: true });
  personal[0]!.name = "Updated";
  personal[0]!.address = second;
  await contacts.click();
  await expect(page.getByText("Updated", { exact: true })).toBeVisible();
  await page.goBack();
  await expect(field).toHaveValue(recipient);
  await contacts.click();
  await send.click();
  await expect(dialog).toContainText(second);
  await dialog.getByRole("combobox").selectOption(other.id);
  await expect(
    dialog.getByRole("button", { name: "Add to draft" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("tab", { name: "Wallet Contacts" }).click();
  await page.getByRole("combobox", { name: "Wallet" }).selectOption(wallet.id);
  await send.click();
  await expect(dialog).toContainText(wallet.name);
  await expect(dialog.getByRole("combobox")).toHaveCount(0);
  await expect(
    dialog.getByRole("button", { name: "Discard and open builder" }),
  ).toBeVisible();
  await dialog.screenshot({ path: info.outputPath("send.png") });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("tab", { name: "My Contacts" }).click();
  await send.click();
  await dialog.getByRole("combobox").selectOption(other.id);
  await dialog.getByRole("button", { name: "Add to draft" }).click();
  await expect(field).toHaveValue(second);
  await page.reload();
  await expect(page.getByTestId("tx-builder-add-recipient")).toBeVisible();
  await expect(field).toHaveCount(0);
});
