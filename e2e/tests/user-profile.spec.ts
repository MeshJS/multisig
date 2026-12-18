import { expect, test } from "@playwright/test";
import { base32nopad, bech32 } from "@scure/base";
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

test("edit, save, reload, revoke and clear an account profile", async ({
  page,
}, info) => {
  test.setTimeout(90000);
  page.setDefaultTimeout(10000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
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
