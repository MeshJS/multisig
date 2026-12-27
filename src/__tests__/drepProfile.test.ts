import { describe, expect, it, jest } from "@jest/globals";
import { KoiosError } from "@/lib/koios/contracts";
import { fetchDrepProfile } from "@/lib/governance/drep-profile";

describe("fetchDrepProfile", () => {
  const record = { drep_id: "drep1abc", amount: "5000000", active: true };
  const meta = { drep_id: "drep1abc", json_metadata: { body: { givenName: "Ada" } } };

  it("starts both lookups before either settles and trims the identifier", async () => {
    const get = jest.fn(async (path: string) => path.endsWith("/metadata/") ? meta : record);
    const pending = fetchDrepProfile({ get }, " drep1abc ");
    expect(get.mock.calls).toEqual([
      ["/governance/dreps/drep1abc"],
      ["/governance/dreps/drep1abc/metadata/"],
    ]);
    await expect(pending).resolves.toEqual({ details: record, metadata: meta });
  });

  it.each([404, 502])("keeps details when metadata returns %i", async (status) => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const get = async (path: string) => {
        if (path.endsWith("/metadata/")) throw new KoiosError(status);
        return record;
      };
      await expect(fetchDrepProfile({ get }, "drep_script1qx9")).resolves.toEqual({
        details: record, metadata: null,
      });
      expect(warn).toHaveBeenCalledTimes(status === 404 ? 0 : 1);
    } finally {
      warn.mockRestore();
    }
  });

  it("distinguishes an unknown DRep from an unavailable provider", async () => {
    const get = async () => { throw new KoiosError(404); };
    await expect(fetchDrepProfile({ get }, "drep1unknown")).resolves.toEqual({
      details: null, metadata: null,
    });
    const unavailable = async () => { throw new KoiosError(429); };
    await expect(fetchDrepProfile({ get: unavailable }, "a1b2c3")).rejects.toMatchObject({ status: 429 });
  });

  it.each(["", "..", "drep1/metadata", "a?b", "a#b", "a".repeat(129)])(
    "rejects malformed IDs before dispatching (%s)",
    async (id) => {
      const get = jest.fn(async () => null);
      await expect(fetchDrepProfile({ get }, id)).resolves.toEqual({ details: null, metadata: null });
      expect(get).not.toHaveBeenCalled();
    },
  );
});
