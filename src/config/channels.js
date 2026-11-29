// Start with one Hindi channel. Keep publishing disabled until official
// YouTube OAuth is connected and each finished video is approved by the owner.
export const channels = Object.freeze([
  {
    id: "hindi-lab",
    displayName: "Hindi Channel (working title)",
    language: "hi",
    market: "IN",
    timezone: "Asia/Kolkata",
    enabled: false,
    requiresHumanApproval: true
  }
]);
