import { expect, test, type Page } from "@playwright/test";
import { base32nopad, bech32 } from "@scure/base";
import {
  DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST,
} from "@meshsdk/core";
import superjson from "superjson";
import { buildCip30MockScript } from "../helpers/cip30Mock";
import { buildTwoOfThreeScript } from "../helpers/apiHelpers";

// No signing, database writes or real IPFS uploads. Exercise the actual pages,
// wallet bridge and tRPC query cache with synthetic accounts and a local API.
const hex = (byte: string) => "00" + byte.repeat(56);
const encode = (raw: string, prefix = "addr_test") =>
  bech32.encode(prefix, bech32.toWords(Buffer.from(raw, "hex")), false);
const signers = ["11", "22", "33"].map((byte) => encode(hex(byte)));
const address = signers[0]!;
const reward = "e0" + "11".repeat(28);
const cid =
  "b" +
  base32nopad
    .encode(Uint8Array.from([1, 85, 18, 32, ...new Uint8Array(32)]))
    .toLowerCase();
const photo = {
  name: "private-filename.png",
  mimeType: "image/png",
  buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  ),
};
const empty = {
  displayName: null,
  avatarCid: null,
  bio: null,
  visibility: "PRIVATE",
};

test.use({
  baseURL: process.env.APP_URL ?? "http://localhost:3000",
  launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE },
});

// Playwright matches the newest route first. Register these after the app API
// mock because Blockfrost also includes /api/ in its URLs.
async function mockChainReads(page: Page) {
  await page.route("**/epochs/latest/parameters", (route) =>
    route.fulfill({
      json: {
        cost_models_raw: {
          PlutusV1: DEFAULT_V1_COST_MODEL_LIST,
          PlutusV2: DEFAULT_V2_COST_MODEL_LIST,
          PlutusV3: DEFAULT_V3_COST_MODEL_LIST,
        },
      },
    }),
  );
  await page.route("**/addresses/*/utxos*", (route) =>
    route.fulfill({ json: [] }),
  );
}

async function setupWallet(page: Page) {
  const wallet = {
    id: "profile-fixture",
    name: "Treasury",
    description: "",
    type: "atLeast",
    signersDescriptions: ["Treasurer", "Second signer", "Third signer"],
    signersAddresses: signers,
    signersStakeKeys: [],
    signersDRepKeys: [],
    verified: [address],
    ownerAddress: address,
    numRequiredSigners: 2,
    isArchived: false,
    scriptCbor: (await buildTwoOfThreeScript(signers)).scriptCbor,
  };
  const user = {
    id: "test-user",
    address,
    stakeAddress: encode(reward, "stake_test"),
    drepKeyHash: "",
    discordId: "",
    nostrKey: null,
  };
  await page.addInitScript({
    content: buildCip30MockScript({
      walletName: "meshci",
      changeAddress: hex("11"),
      usedAddresses: [hex("11")],
      rewardAddresses: [reward],
    }),
  });
  await page.addInitScript(() => {
    localStorage.setItem(
      "mesh-wallet-persist",
      JSON.stringify({ walletName: "meshci" }),
    );
    Object.assign(window, { __ci_getUtxos: async () => [] });
  });
  return { wallet, user };
}

test("edit, save, reload, revoke and clear an account profile", async ({
  page,
}, info) => {
  test.setTimeout(90000);
  page.setDefaultTimeout(10000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const { wallet, user } = await setupWallet(page);
  let saved: Record<string, unknown> = { ...empty };
  let uploads = 0;
  let failUpload = true;
  let failSave = true;
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/api/pinata-storage/image/put") {
      uploads++;
      expect(
        request.postDataBuffer()?.includes(Buffer.from(photo.name)),
      ).toBeFalsy();
      return route.fulfill(
        failUpload
          ? { status: 502, json: { error: "Upload failed" } }
          : { json: { cid } },
      );
    }
    if (!url.pathname.includes("/api/trpc/"))
      return route.fulfill({ json: {} });
    const paths = url.pathname.split("/api/trpc/")[1]!.split(",");
    const data = paths.map((path, index) => {
      if (path === "profile.saveMine") {
        const { activeAddress, ...fields } = request.postDataJSON()[index].json;
        expect(activeAddress).toBe(address);
        if (failSave)
          return {
            error: superjson.serialize({
              message: "Retry",
              code: -32603,
              data: { code: "INTERNAL_SERVER_ERROR" },
            }),
          };
        saved = { ...saved, ...fields };
      }
      const results: Record<string, unknown> = {
        "user.getUserByAddress": user,
        "user.createUser": user,
        "user.getUserDiscordId": null,
        "auth.getWalletSession": {
          authorized: true,
          wallets: [address],
          primaryWallet: address,
        },
        "wallet.getWallet": wallet,
        "wallet.getUserWallets": [wallet],
        "user.getDiscordIds": {},
        "migration.getMigrationByOriginalWallet": null,
        "notification.getWalletSignerSetting": null,
        "profile.getMine": saved,
        "profile.saveMine": saved,
        "profile.forWallet":
          saved.visibility === "ACCEPTED_WALLETS" ? { [address]: saved } : {},
      };
      return {
        result: {
          data: superjson.serialize(path in results ? results[path] : []),
        },
      };
    });
    return route.fulfill({ json: data });
  });
  await mockChainReads(page);
  let gatewayOffline = false;
  await page.route("**/ipfs/**", (route) => {
    expect(route.request().url().endsWith(`/ipfs/${cid}`)).toBe(true);
    return gatewayOffline
      ? route.abort()
      : route.fulfill({ contentType: "image/png", body: photo.buffer });
  });
  await page.goto("/user");
  const card = page.getByRole("region", { name: "My profile" });
  const edit = card.getByRole("button", { name: "Edit profile" });
  const submit = card.getByRole("button", { name: "Save changes" });
  const file = card.locator('input[type="file"]');
  const sharing = card.getByRole("switch");
  await expect(edit).toBeVisible({ timeout: 25000 });
  await edit.click();
  await expect(card.getByText(/public IPFS/)).toBeVisible();
  await expect(card.locator('input[type="url"]')).toHaveCount(0);
  await file.setInputFiles({ ...photo, buffer: Buffer.alloc(1048577) });
  await expect(card.getByRole("alert")).toContainText("1 MB");
  await file.setInputFiles(photo);
  await expect(
    card.getByRole("button", { name: "Remove photo" }),
  ).toBeVisible();
  await card.getByRole("button", { name: "Cancel" }).click();
  expect(uploads).toBe(0);
  await edit.click();
  await card.getByLabel("Display name").fill("  Alex Smith  ");
  await card.getByLabel("Bio", { exact: true }).fill("Treasury contributor");
  await sharing.click();
  await file.setInputFiles(photo);
  await expect(card.locator("img")).toBeVisible();
  for (const width of [375, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect
      .poll(() => card.evaluate((el) => el.scrollWidth <= el.clientWidth))
      .toBe(true);
    await expect
      .poll(() =>
        sharing.evaluate((el) => {
          const label = document.querySelector('label[for="profile-sharing"]')!;
          return (
            el.getBoundingClientRect().left >=
            label.getBoundingClientRect().right
          );
        }),
      )
      .toBe(true);
    await card.screenshot({ path: info.outputPath(`editor-${width}.png`) });
  }
  await submit.click();
  await expect(card.getByRole("alert")).toContainText("upload");
  failUpload = false;
  await submit.click();
  await expect(card.getByRole("alert")).toContainText("save");
  failSave = false;
  await submit.click();
  await expect(edit).toBeVisible();
  expect(uploads).toBe(2);
  expect(saved).toEqual({
    displayName: "Alex Smith",
    bio: "Treasury contributor",
    avatarCid: cid,
    visibility: "ACCEPTED_WALLETS",
  });
  await expect(card.locator("img")).toHaveAttribute("src", new RegExp(cid));
  await expect
    .poll(() =>
      card.locator("img").evaluate((el: HTMLImageElement) => el.naturalWidth),
    )
    .toBe(1);
  gatewayOffline = true;
  await page.reload();
  await expect(card.getByText("Alex Smith")).toBeVisible({ timeout: 15000 });
  await expect(card.getByText("AS", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Toggle user menu" }).click();
  await expect(page.getByRole("menu").getByText("Alex Smith")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.goto("/wallets/profile-fixture");
  await page
    .getByRole("button", { name: "View profile for Treasurer" })
    .click();
  await expect(page.getByRole("dialog")).toContainText("Treasury contributor");
  await expect(page.getByRole("dialog")).toContainText(address);
  await page.keyboard.press("Escape");
  await page.goto("/user");
  await page.setViewportSize({ width: 375, height: 812 });
  await page.getByRole("button", { name: "More actions" }).click();
  await expect(page.getByRole("menu").getByText("Alex Smith")).toBeVisible();
  await page.keyboard.press("Escape");
  await edit.click();
  // Another tab revoked sharing while this tab had a draft open.
  saved.visibility = "PRIVATE";
  await card.getByLabel("Display name").fill("Alex S.");
  await submit.click();
  await expect(card.getByText("Private", { exact: true })).toBeVisible();
  expect(saved.visibility).toBe("PRIVATE");
  await edit.click();
  await sharing.click();
  await submit.click();
  await expect(
    card.getByText("Accepted wallets", { exact: true }),
  ).toBeVisible();
  await edit.click();
  await sharing.click();
  await card.getByText("Remove photo").click();
  await submit.click();
  await expect(card.getByText("Private", { exact: true })).toBeVisible();
  expect(saved.avatarCid).toBeNull();
  const walletProfiles = page.waitForResponse((response) =>
    response.url().includes("profile.forWallet"),
  );
  await page.goto("/wallets/profile-fixture");
  await walletProfiles;
  await expect(page.getByRole("heading", { name: "Treasurer" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "View profile for Treasurer" }),
  ).toHaveCount(0);
  await page.goto("/user");
  await expect(card.getByText("Alex S.")).toBeVisible();
  await edit.click();
  await card.getByText("Clear profile").click();
  await submit.click();
  await expect(edit).toBeVisible();
  expect(saved).toEqual(empty);
  expect(errors).toEqual([]);
});

test("Overview and pending cards recognise signers without changing wallet membership", async ({
  page,
}, info) => {
  test.setTimeout(90000);
  const { wallet, user } = await setupWallet(page);
  const signer = signers[1]!;
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const shared = Array.from({ length: 4 }, (_, index) => ({
    id: "shared-" + index,
    name: "Contact " + index,
    address: encode(hex("4" + index)),
    description: "shared note",
  }));
  const personal: Array<{
    name: string;
    address: string;
    description: string | null;
    id: string;
  }> = [];
  const profile = {
    displayName: "Mina Doe",
    bio: "Project lead",
    avatarCid: null,
  };
  const pending = [1, 2].map((index) => ({
    id: "pending-" + index,
    walletId: wallet.id,
    state: 0,
    description: "Invoice " + index,
    createdAt: new Date(),
    signedAddresses: [signer],
    rejectedAddresses: [],
    txHash: "",
    txCbor:
      "84a30081825820" +
      "aa".repeat(32) +
      "000181825839" +
      hex("11") +
      "1a004c4b40021a0002a300a0f5f6",
    txJson: "{}",
  }));
  let profileReads = 0;
  const writes: string[] = [];
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (!url.pathname.includes("/api/trpc/"))
      return route.fulfill({ json: {} });
    const paths = url.pathname.split("/api/trpc/")[1]!.split(",");
    const data = paths.map((path, index) => {
      if (path === "profile.forWallet") profileReads++;
      if (
        req.method() === "POST" &&
        /^(wallet|contact|personalContact)\./.test(path)
      )
        writes.push(path);
      if (path === "personalContact.create" || path === "contact.create") {
        const { activeAddress, walletId, ...fields } =
          req.postDataJSON()[index].json;
        expect(activeAddress).toBe(address);
        if (path === "personalContact.create") {
          expect(walletId).toBeUndefined();
          personal.push({ id: "mine", ...fields });
        } else {
          expect(walletId).toBe(wallet.id);
          shared.push({ id: "added", ...fields });
        }
      }
      const results: Record<string, unknown> = {
        "user.getUserByAddress": user,
        "user.createUser": user,
        "user.getDiscordIds": {},
        "user.getUserDiscordId": null,
        "auth.getWalletSession": {
          authorized: true,
          wallets: [address],
          primaryWallet: address,
        },
        "wallet.getWallet": {
          ...wallet,
          verified: [address, signer],
          rawImportBodies: { lockedSigners: true },
        },
        "wallet.getUserWallets": [wallet],
        "migration.getMigrationByOriginalWallet": null,
        "notification.getWalletSignerSetting": null,
        "profile.getMine": empty,
        "profile.forWallet": {
          [signer]: profile,
          // Simulate a stale response after the third signer withdrew acceptance.
          [signers[2]!]: { ...profile, displayName: "Withdrawn" },
        },
        "personalContact.list": personal,
        "personalContact.create": personal[0],
        "contact.getAll": shared,
        "contact.create": shared.at(-1),
        "contact.listWallets": [{ name: wallet.name, id: wallet.id }],
        "transaction.getPendingTransactions": pending,
      };
      return {
        result: {
          data: superjson.serialize(path in results ? results[path] : []),
        },
      };
    });
    return route.fulfill({ json: data });
  });
  await mockChainReads(page);
  await page.goto("/wallets/" + wallet.id);
  const stack = page.getByTestId("overview-stack");
  const row = stack
    .locator("div")
    .filter({ has: page.getByRole("heading", { name: "Second signer" }) })
    .filter({ has: page.getByRole("button", { name: /My Contacts/ }) })
    .last();
  const dialog = page.getByRole("dialog");
  await expect(stack.getByText("Mina Doe", { exact: true })).toBeVisible({
    timeout: 20000,
  });
  await expect(stack.getByText("4 shared contacts")).toBeVisible();
  await expect(stack.getByText("Withdrawn")).toHaveCount(0);
  await expect(stack.getByText("Contact 2", { exact: true })).toBeVisible();
  await expect(stack.getByText("Contact 3", { exact: true })).toHaveCount(0);
  await expect(stack.getByText("shared note")).toHaveCount(0);
  await expect(
    stack.getByRole("heading", { name: "Third signer" }),
  ).toBeVisible();
  await expect(
    stack.getByRole("button", { name: "Save to My Contacts" }),
  ).toHaveCount(3);
  const signerCard = stack
    .locator(":scope > *")
    .filter({ has: page.getByRole("heading", { name: "Second signer" }) });
  const contactCard = stack
    .locator(":scope > *")
    .filter({ hasText: "View all contacts" });
  await expect(
    signerCard.getByRole("button", { name: "Toggle menu" }),
  ).toHaveCount(0);
  for (const width of [375, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect
      .poll(() => stack.evaluate((el) => el.scrollWidth <= el.clientWidth))
      .toBe(true);
    await signerCard.screenshot({
      path: info.outputPath("signers-" + width + ".png"),
    });
    await contactCard.screenshot({
      path: info.outputPath("summary-" + width + ".png"),
    });
  }
  await page.setViewportSize({ width: 375, height: 812 });
  await stack
    .getByRole("button", { name: "Save to My Contacts" })
    .last()
    .click();
  await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue(
    "Third signer",
  );
  await expect(dialog.getByLabel("Payment address")).toHaveValue(signers[2]!);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(personal).toHaveLength(0);
  await row.getByRole("button", { name: "Save to My Contacts" }).click();
  await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue(
    "Mina Doe",
  );
  await expect(dialog.getByLabel("Payment address")).toHaveValue(signer);
  await expect(dialog.getByLabel("Payment address")).not.toBeEditable();
  await dialog.getByLabel("Name", { exact: true }).fill("Private label");
  await dialog.getByRole("button", { name: "Save contact" }).click();
  await expect(
    row.getByRole("button", { name: "View in My Contacts" }),
  ).toBeVisible();
  expect(personal).toMatchObject([{ name: "Private label", address: signer }]);
  await row.getByRole("button", { name: "View in My Contacts" }).click();
  await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue(
    "Private label",
  );
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(writes).toEqual(["personalContact.create"]);
  await stack.getByRole("button", { name: "Add contact" }).click();
  await expect(dialog).toContainText("Treasury");
  await dialog.getByLabel("Name", { exact: true }).fill("New member");
  await dialog.getByLabel("Payment address").fill(encode(hex("55")));
  await dialog.getByRole("button", { name: "Add contact" }).click();
  await expect(stack.getByText("5 shared contacts")).toBeVisible();
  await stack.getByRole("link", { name: "View all contacts" }).click();
  await expect(page).toHaveURL(/contacts\?tab=wallet&walletId=profile-fixture/);
  await expect(
    page.getByRole("button", { name: "Edit New member" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Delete New member" }),
  ).toBeVisible();
  expect(writes).toEqual(["personalContact.create", "contact.create"]);

  profileReads = 0;
  await page.goto("/wallets/" + wallet.id + "/transactions");
  const lists = page.getByRole("button", { name: "Signers (3)", exact: true });
  await expect(lists).toHaveCount(2, { timeout: 15000 });
  await lists.first().click();
  await lists.last().click();
  await expect(page.getByText("Mina Doe", { exact: true })).toHaveCount(2);
  await expect(page.getByText("Second signer", { exact: true })).toHaveCount(2);
  await expect(page.getByText("Private label", { exact: true })).toHaveCount(0);
  expect(profileReads).toBe(1);
  await page
    .getByRole("button", { name: "View profile for Second signer" })
    .first()
    .click();
  await expect(dialog).toContainText(signer);
  await expect(dialog).toContainText("Project lead");
  expect(errors).toEqual([]);
});
