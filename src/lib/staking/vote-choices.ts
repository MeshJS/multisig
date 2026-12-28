export const AUTO_ABSTAIN_DREP = "Always Abstain";
export const NO_CONFIDENCE_DREP = "Always No Confidence";

export const votePresets = [
  {
    choice: AUTO_ABSTAIN_DREP,
    label: "Auto-Abstain",
    koiosId: "drep_always_abstain",
    description:
      "This wallet’s stake will be excluded from active governance voting power.",
  },
  {
    choice: NO_CONFIDENCE_DREP,
    label: "No-Confidence",
    koiosId: "drep_always_no_confidence",
    description:
      "This wallet’s stake will count in favor of no-confidence motions and against all other governance actions.",
  },
] as const;

export function votePreset(id?: string | null) {
  if (!id) return undefined;
  const normalized = id.toLowerCase().replace(/[ -]/g, "_");
  return votePresets.find(
    (preset) =>
      preset.koiosId === normalized || preset.koiosId === `drep_${normalized}`,
  );
}
