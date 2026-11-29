// Channel identities are intentionally separate. Keep publishing disabled until
// each channel is connected through official OAuth and its owner approves content.
export const channels = Object.freeze([
  {
    id: "hindi-lab",
    displayName: "Hindi Channel (working title)",
    language: "hi",
    market: "IN",
    timezone: "Asia/Kolkata",
    enabled: false,
    requiresHumanApproval: true
  },
  {
    id: "english-lab",
    displayName: "English Channel (working title)",
    language: "en",
    market: "IN",
    timezone: "Asia/Kolkata",
    enabled: false,
    requiresHumanApproval: true
  }
]);
