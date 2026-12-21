// The user an E2B sandbox runs every command as, unless a command names another. It is E2B's, not the
// image's: on the node image it is `user` (uid 1001), because uid 1000 is already `node`. A template gives
// /work to this user, or the engine cannot write the theme there.
export const E2B_SANDBOX_USER = 'user';
