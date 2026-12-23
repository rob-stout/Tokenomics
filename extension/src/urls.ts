/**
 * Shared external URLs used across extension surfaces (popup, options).
 *
 * The extension always links to the marketing site for the Mac app — never a
 * raw DMG download. Linking directly to a binary reads as pointing users to
 * an "alternative distribution channel," which risks App Store review
 * guideline 2.3.10 once the Safari companion app ships. The site is also
 * where install instructions and Homebrew/Sparkle notes live.
 */
export const TRYTOKENOMICS_URL = 'https://trytokenomics.com';

/** The help center. The Mac app's "How It Works" sends people to the same site. */
export const HELP_URL = 'https://trytokenomics.com/help';

/** Help page covering removal of the Mac app and the browser extension. */
export const UNINSTALL_HELP_URL = 'https://trytokenomics.com/help/uninstall';

/** Same repo the Mac app's About links to. */
export const SOURCE_CODE_URL = 'https://github.com/rob-stout/Tokenomics';

/** "Get the Mac app": the site's install section (never the DMG itself, see above). */
export const MAC_APP_URL = 'https://trytokenomics.com/#install';

/** "Get Cursor": Grok Bot is read with Cursor's sign-in, so Cursor must be installed. */
export const CURSOR_DOWNLOAD_URL = 'https://cursor.com/download';
